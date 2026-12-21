import json
import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

from flask import Flask, g, session

from logbook import world
import web


class WorldCacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old_data = web.DATA_DIR
        web.DATA_DIR = Path(self.tmp.name)
        world._sweep["at"] = time.time()  # no background sweep in tests
        self.app = Flask(__name__)
        self.via_key = False

        @self.app.before_request
        def user():
            g.via_key = self.via_key
        world.routes.register(self.app)
        self.client = self.app.test_client()

    def tearDown(self):
        web.DATA_DIR = self.old_data
        self.tmp.cleanup()

    def test_tile_fetched_once_then_served_from_disk(self):
        with patch.object(world, "_get", return_value=b"png") as get:
            for _ in range(2):
                r = self.client.get("/api/world/tile/map/16/33572/21581")
                self.assertEqual((r.status_code, r.data, r.mimetype), (200, b"png", "image/png"))
        get.assert_called_once_with("https://tile.openstreetmap.org/16/33572/21581.png")
        self.assertTrue((world.cache_dir() / "map/16/33572/21581.png").is_file())

    def test_browsers_keep_tiles_no_session_cookie(self):
        app = Flask(__name__)
        app.secret_key = "test"
        app.session_interface = web.SessionInterface()

        @app.before_request
        def user():
            g.via_key = False

        def sign_in():
            session.permanent = True
            session["uid"] = 1
            return "signed in"
        world.routes.register(app)
        app.add_url_rule("/login", "login", sign_in)
        app.add_url_rule("/page", "page", lambda: f"page {session.get('uid')}")
        client = app.test_client()
        self.assertIn("Set-Cookie", client.get("/login").headers)  # a changed session is always saved
        with patch.object(world, "_get", return_value=b"png"):
            r = client.get("/api/world/tile/map/16/33572/21581")
            self.assertNotIn("Set-Cookie", r.headers)
            self.assertNotIn("Cookie", r.headers.get("Vary", ""))
            self.assertEqual(r.headers["Cache-Control"], "private, max-age=31536000")
            again = client.get("/api/world/tile/map/16/33572/21581", headers={"If-None-Match": r.headers["ETag"]})
            self.assertEqual(again.status_code, 304)
        self.assertIn("Set-Cookie", client.get("/page").headers)

    def test_stale_copy_refetched_and_kept_when_the_service_fails(self):
        path = world.cache_dir() / "map/16/33572/21581.png"
        path.parent.mkdir(parents=True)
        path.write_bytes(b"old")
        old = time.time() - 200 * 86400
        os.utime(path, (old, old))
        with patch.object(world, "_get", side_effect=URLError("offline")):
            self.assertEqual(self.client.get("/api/world/tile/map/16/33572/21581").data, b"old")
        with patch.object(world, "_get", return_value=b"new"):
            self.assertEqual(self.client.get("/api/world/tile/map/16/33572/21581").data, b"new")
        self.assertEqual(path.read_bytes(), b"new")

    def test_invalid_tiles_aerial_outside_nl_and_keys_refused(self):
        with patch.object(world, "_get", return_value=b"x") as get:
            for url in ("/api/world/tile/other/1/0/0", "/api/world/tile/map/20/0/0", "/api/world/tile/map/2/4/0",
                        "/api/world/tile/aerial/16/0/0", "/api/world/buildings/0/99999"):
                self.assertEqual(self.client.get(url).status_code, 404, url)
            get.assert_not_called()
            self.via_key = True
            self.assertEqual(self.client.get("/api/world/tile/map/16/33572/21581").status_code, 403)

    def test_buildings_3dbag_in_nl_else_openstreetmap(self):
        bag = {"features": [{"properties": {"identificatie": "NL1", "b3_h_70p": 12.5, "b3_h_maaiveld": 0.5},
                             "geometry": {"type": "Polygon", "coordinates": [[[4.41, 52.17], [4.411, 52.17],
                                                                              [4.411, 52.171], [4.41, 52.17]]]}}]}
        osm = {"elements": [{"id": 7, "tags": {"building": "yes", "building:levels": "2"},
                             "geometry": [{"lat": 48.1, "lon": 11.5}, {"lat": 48.1, "lon": 11.501},
                                          {"lat": 48.101, "lon": 11.501}, {"lat": 48.1, "lon": 11.5}]}]}

        def get(url, **kwargs):
            return json.dumps(bag if "3dbag" in url else osm).encode()
        with patch.object(world, "_get", side_effect=get):
            nl = self.client.get("/api/world/buildings/16786/10798").get_json()
            de = self.client.get("/api/world/buildings/17432/11360").get_json()
        self.assertEqual(nl["source"], "3dbag")
        self.assertEqual(nl["buildings"][0], {"id": "bNL1.0", "h": 12.0, "ring": [[52.17, 4.41], [52.17, 4.411],
                                                                                  [52.171, 4.411], [52.17, 4.41]]})
        self.assertEqual((de["source"], de["buildings"][0]["h"]), ("osm", 7.0))

    def test_buildings_failure_remembered_for_a_day(self):
        with patch.object(world, "_get", side_effect=URLError("offline")) as get:
            for _ in range(2):  # the second view answers at once, without asking the services again
                r = self.client.get("/api/world/buildings/16786/10798")
                self.assertEqual((r.status_code, r.get_json()["buildings"]), (200, []))
        self.assertEqual(get.call_count, 2)  # 3D BAG, then OpenStreetMap, once
        tile = world.cache_dir() / "buildings/15/16786"
        self.assertFalse((tile / "10798.json").exists())
        old = time.time() - world.FAILED_WAIT - 1
        os.utime(tile / "10798.json.failed", (old, old))
        with patch.object(world, "_get", return_value=b'{"features": [], "elements": []}') as get:
            self.assertEqual(self.client.get("/api/world/buildings/16786/10798").get_json()["source"], "osm")
        self.assertTrue((tile / "10798.json").is_file())

    def test_one_fetch_per_file_at_a_time(self):
        calls, started = [], threading.Event()

        def fetch():
            calls.append(1)
            started.set()
            time.sleep(.2)
            return b"data"
        path = world.cache_dir() / "x.bin"
        results = []
        threads = [threading.Thread(target=lambda: results.append(world.cached(path, fetch))) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual((len(calls), results), (1, [b"data"] * 3))
        self.assertEqual(world._busy["paths"], {})

    def test_heights_and_sweep(self):
        self.assertEqual(world._height({"height": "21 m"}), 21)
        self.assertEqual(world._height({"building:levels": "3"}), 10)
        self.assertEqual(world._height({}), world.GUESS_HEIGHT_M)
        for i, at in enumerate((100, 300, 200)):
            path = world.cache_dir() / f"map/1/0/{i}.png"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"x" * 100)
            os.utime(path, (at, at))
        self.assertEqual(world.sweep(limit_bytes=220), 100)
        self.assertEqual(sorted(p.name for p in (world.cache_dir() / "map/1/0").iterdir()), ["1.png"])


if __name__ == "__main__":
    unittest.main()
