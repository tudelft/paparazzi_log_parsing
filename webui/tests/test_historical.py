import ast
import io
import json
import os
import re
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import web
from core import db
from logbook import historical


def sign_in(client, con, uid):
    """Give the test client the session accounts.start_session makes, keeping what else is in it."""
    con.execute("UPDATE users SET session_key='key of ' || id WHERE id=? AND session_key IS NULL", (uid,))
    con.commit()
    with client.session_transaction() as session:
        session.update(uid=uid, key=f"key of {uid}", since=int(time.time()))


class AppTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Load the actual app and its routes, without starting ingest/parse workers or touching stored logs.
        path = Path(__file__).resolve().parents[1] / "app.py"
        tree = ast.parse(path.read_text())
        stop = next(i for i, n in enumerate(tree.body)
                    if isinstance(n, ast.Expr) and isinstance(n.value, ast.Call)
                    and isinstance(n.value.func, ast.Name) and n.value.func.id == "start_workers")
        cls.ns = {"__name__": "historical_test_app", "__file__": str(path)}
        storage = tempfile.TemporaryDirectory()
        cls.addClassCleanup(storage.cleanup)
        with patch.dict(os.environ, LOGDB_SECRET_KEY="historical-tests", LOGDB_WEB_DATA=storage.name,
                        LOGDB_LOG_DIR=storage.name + "/logs"):
            exec(compile(ast.Module(body=tree.body[:stop], type_ignores=[]), str(path), "exec"), cls.ns)
        cls.app = cls.ns["app"]
        cls.app.config.update(TESTING=True, SECRET_KEY="historical-tests", SESSION_COOKIE_SECURE=False,
                              QUALIFICATION_QR_BACKGROUND=False)  # tests share one connection: no reader thread

    def setUp(self):
        settings = patch.dict(os.environ, LOGDB_HIDE_UNLINKED_AIRCRAFT="0")
        settings.start()
        self.addCleanup(settings.stop)
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.execute("PRAGMA foreign_keys=ON")
        self.con.executescript(db.SCHEMA)
        self.ns["MODULES"].migrate(self.con)  # the tables of loaded modules (the agenda's)
        self.ns["conn"] = lambda: self.con
        self.ns["current_version"] = lambda: "test"
        self.con.executemany("INSERT INTO users(id,username,display_name,is_admin,created_at) VALUES (?,?,?,?,?)",
                             [(1, "admin", "Admin", 1, "now"), (2, "pic", "Pilot", 0, "now"),
                              (3, "viewer", "Viewer", 0, "now"), (4, "outsider", "Outsider", 0, "now"),
                              (5, "uploader", "Uploader", 0, "now")])
        self.con.executemany("INSERT INTO projects(id,name,created_at) VALUES (?,?,?)",
                             [(1, "Research", "now"), (2, "Private", "now")])
        self.con.executemany("INSERT INTO project_members(project_id,user_id,role) VALUES (1,?,?)",
                             [(2, "full"), (3, "view"), (5, "add")])
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (1,'Drone','UID','now')")
        self.con.execute("UPDATE drones SET default_project_id=1")
        self.con.execute("INSERT INTO places(id,name,indoor,shape) VALUES (1,'Field',0,?)",
                         (json.dumps({"type": "circle", "center": [52, 4], "radius_m": 100}),))
        self.con.commit()
        self.client = self.app.test_client()
        self.sign_in(2)
        self.body = dict(drone_id=1, pic_user_id=2, project_id=1, date="2010-01-01", preflight=True,
                         duration_minutes="30.5", flight_count=5, kind="daily", place_id=1,
                         reference="Book 1 / page 2", goal="Old flight")

    def tearDown(self):
        for row in self.con.execute("SELECT path FROM attachments"):
            (self.ns["STORAGE_DIR"] / row["path"]).unlink(missing_ok=True)
        self.con.close()

    def sign_in(self, uid):
        sign_in(self.client, self.con, uid)

    def create(self, **changes):
        return self.client.post("/api/historical", json={**self.body, **changes})


class AgendaAppTests(AppTests):
    """AppTests with the agenda module loaded (LOGDB_MODULES=agenda)."""

    @classmethod
    def setUpClass(cls):
        with patch.dict(os.environ, LOGDB_MODULES="agenda"):
            super().setUpClass()


class HistoricalTests(AppTests):
    def test_overviews_show_recorded_place_for_both_paper_endpoints(self):
        self.assertEqual(self.create().status_code, 201)
        for url in ("/api/logbook", "/api/detail/projects/1", "/api/detail/aircraft/1"):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            entry = (response.json if url == "/api/logbook" else response.json["flights"])[0]
            self.assertEqual(entry["takeoff_place"], "Field")
            self.assertEqual(entry["landing_place"], "Field")
            self.assertEqual(entry["landing_place_id"], entry["takeoff_place_id"])
            self.assertIsNone(entry["landing_utc"])
            self.assertIsNone(entry.get("landing_lat"))
        self.assertEqual(self.create(date="2010-01-02", place_id=None).status_code, 201)
        missing = next(r for r in self.client.get("/api/logbook").json if r["takeoff_utc"] == "2010-01-02")
        self.assertIsNone(missing["takeoff_place"])
        self.assertIsNone(missing["landing_place"])

    def test_favicon_is_available_without_sign_in(self):
        with self.client.session_transaction() as session:
            session.clear()
        with self.client.get("/favicon.svg") as response:
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.mimetype, "image/svg+xml")
            self.assertIn(b'viewBox="0 0 64 64"', response.data)

    def test_footer_logos_are_served(self):
        for name in ("tudelft", "tudelft-white", "mavlab", "mavlab-white"):
            with self.client.get(f"/logos/{name}.svg") as response:
                self.assertEqual((response.status_code, response.mimetype), (200, "image/svg+xml"), name)
        self.assertEqual(self.client.get("/logos/missing.svg").status_code, 404)

    def test_site_branding_comes_from_settings(self):
        with self.client.session_transaction() as session:
            session.clear()
        settings = {"LOGDB_SITE_NAME": "MAVLab", "LOGDB_SITE_LOGO": "mavlab", "LOGDB_FOOTER_TEXT": "Lab footer",
                    "LOGDB_FOOTER_LOGOS": "tudelft=https://www.tudelft.nl, mavlab, missing, x=javascript:alert(1)"}
        with patch.dict(os.environ, settings):
            source = self.client.get("/theme.js").get_data(as_text=True)
        site = json.loads(source.partition("window.SITE = ")[2].partition(";\n")[0])
        self.assertEqual(site["name"], "MAVLab")
        self.assertEqual(site["logo"], {"name": "mavlab", "night": "mavlab-white", "href": None})
        self.assertEqual(site["footer_text"], "Lab footer")
        self.assertEqual([(l["name"], l["href"]) for l in site["footer_logos"]],
                         [("tudelft", "https://www.tudelft.nl"), ("mavlab", None)])
        with self.client.get("/logos/mavlab.svg") as response:  # also on the sign-in page
            self.assertEqual(response.status_code, 200)
        with patch.dict(os.environ, {}, clear=False):
            for name in ("LOGDB_SITE_NAME", "LOGDB_SITE_LOGO", "LOGDB_FOOTER_TEXT", "LOGDB_FOOTER_LOGOS"):
                os.environ.pop(name, None)
            source = self.client.get("/theme.js").get_data(as_text=True)
        site = json.loads(source.partition("window.SITE = ")[2].partition(";\n")[0])
        self.assertEqual((site["name"], site["logo"], site["footer_text"], site["footer_logos"]),
                         ("Lab portal", None, "Lab portal", []))

    def test_home_is_logbook_and_logs_has_own_route(self):
        for path in ("/", "/logbook"):
            with self.client.get(path) as response:
                self.assertEqual(response.status_code, 200)
                self.assertIn("<title>Logbook</title>", response.get_data(as_text=True))
        with self.client.get("/logs") as response:
            self.assertEqual(response.status_code, 200)
            self.assertIn('id="logs"', response.get_data(as_text=True))
        self.assertEqual(self.client.get("/uploads").status_code, 404)  # replaced by /logs
        with self.client.get("/upload.js") as response:
            self.assertIn("window.LogUpload", response.get_data(as_text=True))
        with self.client.get("/download.js") as response:
            self.assertIn("window.LogDownload", response.get_data(as_text=True))
        self.assertIn("can_upload", self.client.get("/api/me").json)

    def test_page_loads_every_logbook_script(self):
        loaded = re.findall(r'src="/(logbook-[\w-]+\.js)"', (web.PAGES_DIR / "logbook.html").read_text())
        on_disk = sorted(path.name for path in web.PAGES_DIR.glob("logbook-*.js"))
        self.assertEqual(sorted(loaded), on_disk)
        self.assertEqual((loaded[0], loaded[-1]), ("logbook-state.js", "logbook-page.js"))
        for name in loaded:
            with self.client.get("/" + name) as response:
                self.assertEqual(response.status_code, 200, name)
                self.assertEqual(response.headers["Cache-Control"], "no-cache", name)

    def test_page_loads_every_logs_script(self):
        loaded = re.findall(r'src="/(logs-[\w-]+\.js)"', (web.PAGES_DIR / "index.html").read_text())
        on_disk = sorted(path.name for path in web.PAGES_DIR.glob("logs-*.js"))
        self.assertEqual(sorted(loaded), on_disk)
        self.assertEqual((loaded[0], loaded[-1]), ("logs-state.js", "logs-page.js"))
        for name in loaded:
            with self.client.get("/" + name) as response:
                self.assertEqual(response.status_code, 200, name)
                self.assertEqual(response.headers["Cache-Control"], "no-cache", name)

    def test_page_loads_every_detail_script(self):
        loaded = re.findall(r'src="/(detail-[\w-]+\.js)"', (web.PAGES_DIR / "detail.html").read_text())
        on_disk = sorted(path.name for path in web.PAGES_DIR.glob("detail-*.js"))
        self.assertEqual(sorted(loaded), on_disk)
        self.assertEqual((loaded[0], loaded[-1]), ("detail-state.js", "detail-page.js"))
        for name in loaded:
            with self.client.get("/" + name) as response:
                self.assertEqual(response.status_code, 200, name)
                self.assertEqual(response.headers["Cache-Control"], "no-cache", name)

    def test_page_loads_every_fleet_script(self):
        loaded = re.findall(r'src="/(fleet-[\w-]+\.js)"', (web.PAGES_DIR / "aircraft.html").read_text())
        on_disk = sorted(path.name for path in web.PAGES_DIR.glob("fleet-*.js"))
        self.assertEqual(sorted(loaded), on_disk)
        self.assertEqual((loaded[0], loaded[-1]), ("fleet-state.js", "fleet-page.js"))
        for name in loaded:
            with self.client.get("/" + name) as response:
                self.assertEqual(response.status_code, 200, name)
                self.assertEqual(response.headers["Cache-Control"], "no-cache", name)

    def test_page_loads_every_home_script(self):
        loaded = re.findall(r'src="/(home-[\w-]+\.js)"', (web.PAGES_DIR / "home.html").read_text())
        on_disk = sorted(path.name for path in web.PAGES_DIR.glob("home-*.js"))
        self.assertEqual(sorted(loaded), on_disk)
        self.assertEqual((loaded[0], loaded[-1]), ("home-state.js", "home-page.js"))
        for name in loaded:
            with self.client.get("/" + name) as response:
                self.assertEqual(response.status_code, 200, name)
                self.assertEqual(response.headers["Cache-Control"], "no-cache", name)

    def test_create_read_update_delete_and_no_fake_logs(self):
        response = self.create()
        self.assertEqual(response.status_code, 201, response.json)
        rid = response.json["id"]
        row = self.client.get(f"/api/historical/{rid}").json
        self.assertEqual(row["record"]["duration_s"], 1830)
        self.assertEqual(row["record"]["source_type"], "paper")
        self.assertTrue(row["can_edit"])
        updated = self.client.put(f"/api/historical/{rid}", json={**self.body, "duration_minutes": 45})
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM logs").fetchone()[0], 0)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM flights").fetchone()[0], 0)
        self.assertEqual(self.client.delete(f"/api/historical/{rid}").status_code, 200)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM users").fetchone()[0], 5)

    def test_access_controls_for_every_route(self):
        rid = self.create().json["id"]
        for uid, get_status in ((3, 200), (4, 404), (5, 200)):
            self.sign_in(uid)
            self.assertEqual(self.client.get(f"/api/historical/{rid}").status_code, get_status)
            self.assertEqual(self.create(date="2011-01-01").status_code, 403)
            self.assertIn(self.client.put(f"/api/historical/{rid}", json=self.body).status_code, (403, 404))
            self.assertIn(self.client.delete(f"/api/historical/{rid}").status_code, (403, 404))
        self.sign_in(2)
        self.assertEqual(self.create(project_id=2).status_code, 403)
        self.assertEqual(self.client.put(f"/api/historical/{rid}", json={**self.body, "project_id": 2}).status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.create(project_id=2).status_code, 201)
        self.sign_in(4)
        self.assertEqual(self.client.get("/api/logbook").json, [])

    def test_validation_and_duplicates(self):
        for changes in ({"duration_minutes": "NaN"}, {"duration_minutes": -1}, {"duration_minutes": 1441},
                        {"duration_minutes": "1e9999999999"}, {"flight_count": "1" * 5000},
                        {"date": "2010-02-30"}, {"date": "2999-01-01"}, {"flight_count": 0},
                        {"kind": "flight"}, {"takeoff_time": "12:00Z"}, {"pic_user_id": 999},
                        {"kind": []}, {"takeoff_time": False}, {"goal": 0}):
            with self.subTest(changes=changes):
                self.assertEqual(self.create(**changes).status_code, 400)
        self.assertEqual(self.create().status_code, 201)
        self.assertEqual(self.create().status_code, 409)

    def csv(self, text):
        response = self.client.post("/api/historical/import", data={"file": (io.BytesIO(text.encode()), "paper.csv")})
        response.request.input_stream.close()
        return response

    def test_csv_atomic_validation_dedup_and_retry(self):
        self.sign_in(1)
        header = "aircraft,pic,project,date,duration_minutes,flight_count,reference\n"
        good = "Drone,Pilot,Research,2010-01-01,30,5,Paper\n"
        bad = "Drone,unknown,Research,2010-01-02,10,1,Paper\n"
        result = self.csv(header + good + bad)
        self.assertEqual(result.status_code, 400)
        self.assertIn("line 3", result.json["error"])
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM flight_records").fetchone()[0], 0)
        self.assertEqual(self.csv(header + good + good).status_code, 409)
        result = self.csv(header + good)
        self.assertEqual(result.status_code, 201, result.json)
        self.assertEqual(result.json["flights"], 5)
        again = self.csv(header + good)  # an identical re-import changes nothing
        self.assertEqual(again.status_code, 200, again.json)
        self.assertEqual((again.json["imported"], again.json["unchanged"]), (0, 1))
        self.assertEqual(self.csv("unexpected\nx\n").status_code, 400)

    def test_csv_crew_matches_logs_and_rejects_ambiguous_names(self):
        self.sign_in(1)
        header = "aircraft,pic,pac,gcs,project,date,duration_minutes,flight_count\n"
        row = "Drone,Pilot,Viewer,Uploader,Research,2010-01-01,10,1\n"
        self.con.execute("UPDATE users SET display_name='pilot' WHERE id=4")
        self.con.commit()
        response = self.csv(header + row)
        self.assertEqual(response.status_code, 400)
        self.assertIn("line 2", response.json["error"])
        self.assertIn("crew alias", response.json["error"])
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM flight_records").fetchone()[0], 0)
        self.con.execute("INSERT INTO user_aliases(user_id,alias) VALUES(2,'Pilot')")
        self.con.execute("UPDATE users SET username='viewer-login' WHERE id=3")
        self.con.execute("UPDATE users SET username='uploader-login' WHERE id=5")
        self.con.commit()
        for role, value in (("pic", "pic"), ("pac", "viewer-login"), ("gcs", "uploader-login")):
            fields = ["Drone", "Pilot", "Viewer", "Uploader", "Research", "2010-01-01", "10", "1"]
            fields[{"pic": 1, "pac": 2, "gcs": 3}[role]] = value
            self.assertEqual(self.csv(header + ",".join(fields) + "\n").status_code, 400)
        response = self.csv(header + row)
        self.assertEqual(response.status_code, 201, response.json)
        record = self.con.execute("SELECT pic_user_id,pac_user_id,gcs_user_id FROM flight_records").fetchone()
        self.assertEqual(tuple(record), (2, 3, 5))
        resolve = self.ns["person_resolver"](self.con)
        for role, name, uid in (("pic", "Pilot", 2), ("pac", "Viewer", 3), ("gcs", "Uploader", 5)):
            self.assertEqual(resolve(role, name, None)["id"], uid)

    def test_csv_source_attached_once_shared_and_retry_safe(self):
        self.sign_in(1)
        header = "aircraft,pic,project,date,duration_minutes,flight_count\n"
        text = header + "Drone,Pilot,Research,2010-01-01,10,1\nDrone,Pilot,Private,2010-01-02,20,1\n"
        response = self.csv(text)
        self.assertEqual(response.status_code, 201, response.json)
        aid = response.json["attachment_id"]
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM attachments").fetchone()[0], 1)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM attachment_links").fetchone()[0], 2)
        for identity in response.json["ids"]:
            files = self.client.get(f"/api/attachments?kind=paper&id={identity}").json["files"]
            self.assertEqual([f["id"] for f in files], [aid])
        self.assertEqual(self.csv(text).status_code, 200)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM attachments").fetchone()[0], 1)
        self.sign_in(3)
        download = self.client.get(f"/api/attachments/{aid}/download")
        self.assertEqual(download.data, text.encode())
        download.close()
        self.sign_in(4)
        self.assertEqual(self.client.get(f"/api/attachments/{aid}/download").status_code, 404)

    def records(self):
        return [dict(r) for r in self.con.execute("SELECT * FROM flight_records ORDER BY id")]

    def test_csv_reimport_updates_by_reference(self):
        self.sign_in(1)
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (2,'Other','UID2','now')")
        self.con.commit()
        header = "aircraft,pic,project,date,duration_minutes,flight_count,location,comment,reference\n"
        first = self.csv(header + "Drone,Pilot,Research,2010-01-01,10,1,,first,F00001\n"
                                  "Drone,Pilot,Research,2010-01-01,12,1,,second,F00002\n")
        self.assertEqual(first.status_code, 201, first.json)
        ids = first.json["ids"]
        corrected = header + ("Other,Pilot,Private,2010-01-01,10,1,Field,fixed,F00001\n"
                              "Drone,Pilot,Research,2010-01-01,12,1,,second,F00002\n"
                              "Drone,Pilot,Research,2010-01-01,15,1,,third,F00003\n")
        preview = self.client.post("/api/historical/import", data={
            "file": (io.BytesIO(corrected.encode()), "paper.csv"), "preview": "1"})
        preview.request.input_stream.close()
        self.assertEqual([(r["action"], r["record_id"]) for r in preview.json["rows"]],
                         [("update", ids[0]), ("unchanged", ids[1]), ("create", None)])
        self.assertEqual(preview.json["rows"][0]["changes"], ["aircraft", "project", "location", "comment"])
        self.assertEqual(len(self.records()), 2)  # the preview writes nothing
        result = self.csv(corrected)
        self.assertEqual(result.status_code, 201, result.json)
        self.assertEqual((result.json["imported"], result.json["updated"], result.json["unchanged"]), (1, 1, 1))
        self.assertEqual(result.json["updated_ids"], [ids[0]])
        rows = self.records()
        self.assertEqual(len(rows), 3)
        self.assertEqual((rows[0]["drone_id"], rows[0]["project_id"], rows[0]["place_id"], rows[0]["comment"]),
                         (2, 2, 1, "fixed"))
        # the CSV is linked to the records it created or changed, not to the unchanged one
        linked = {r[0] for r in self.con.execute(
            "SELECT record_id FROM attachment_links WHERE attachment_id=?", (result.json["attachment_id"],))}
        self.assertEqual(linked, {ids[0], rows[2]["id"]})

    def test_csv_reimport_matches_timed_flights_and_keeps_reference(self):
        self.sign_in(1)
        header = "aircraft,pic,project,date,duration_minutes,flight_count,takeoff_time,comment,reference\n"
        self.assertEqual(self.csv(header + "Drone,Pilot,Research,2010-01-01,10,1,09:30,a,F00001\n"
                                           "Drone,Pilot,Research,2010-01-01,10,1,11:00,b,\n").status_code, 201)
        header = "aircraft,pic,project,date,duration_minutes,flight_count,takeoff_time,comment\n"
        result = self.csv(header + "Drone,Pilot,Research,2010-01-01,10,1,09:30,changed\n"
                                   "Drone,Pilot,Research,2010-01-01,10,1,11:00,b\n")
        self.assertEqual(result.status_code, 200, result.json)
        self.assertEqual((result.json["updated"], result.json["unchanged"]), (1, 1))
        rows = self.records()
        self.assertEqual([(r["comment"], r["reference"]) for r in rows], [("changed", "F00001"), ("b", None)])
        # a different reference at the same takeoff is a different flight
        header = "aircraft,pic,project,date,duration_minutes,flight_count,takeoff_time,reference\n"
        result = self.csv(header + "Drone,Pilot,Research,2010-01-01,10,1,09:30,F00009\n")
        self.assertEqual(result.json["imported"], 1)

    def test_csv_untimed_flights_and_daily_summaries_need_a_reference(self):
        self.sign_in(1)
        header = "aircraft,pic,project,date,duration_minutes,flight_count,comment\n"
        self.assertEqual(self.csv(header + "Drone,Pilot,Research,2010-01-01,10,1,a\n"
                                           "Drone,Pilot,Research,2010-01-01,20,3,day\n").status_code, 201)
        result = self.csv(header + "Drone,Pilot,Research,2010-01-01,10,1,b\n"
                                   "Drone,Pilot,Research,2010-01-01,20,3,other day\n")
        self.assertEqual((result.json["imported"], result.json["updated"]), (2, 0))

    def test_csv_ambiguous_or_repeated_targets_reject_the_file(self):
        self.sign_in(1)
        header = "aircraft,pic,project,date,duration_minutes,flight_count,takeoff_time,comment,reference\n"
        self.assertEqual(self.csv(header + "Drone,Pilot,Research,2010-01-01,10,1,09:30,a,Book 1\n"
                                           "Drone,Pilot,Research,2010-01-01,10,1,09:30,b,Book 1\n").status_code, 201)
        result = self.csv(header + "Drone,Pilot,Research,2010-01-01,10,1,09:30,c,Book 1\n")
        self.assertEqual(result.status_code, 409)
        self.assertIn("Matches paper records", result.json["error"])
        # a shared reference only matches the record with the same date and takeoff time
        self.assertEqual(self.csv(header + "Drone,Pilot,Research,2010-01-02,10,1,09:30,d,Book 1\n").status_code, 201)
        result = self.csv(header + "Drone,Pilot,Research,2010-01-02,10,1,09:30,e,Book 1\n")
        self.assertEqual(result.json["updated"], 1)
        result = self.csv(header + "Drone,Pilot,Research,2010-01-02,10,1,09:30,f,Book 1\n"
                                   "Drone,Pilot,Research,2010-01-02,10,1,09:30,g,Book 1\n")
        self.assertEqual(result.status_code, 409)
        self.assertIn("line 2", result.json["error"])
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM flight_records").fetchone()[0], 3)

    def test_failed_csv_keeps_no_records_or_source_attachment(self):
        self.sign_in(1)
        text = ("aircraft,pic,project,date,duration_minutes,flight_count\n"
                "Drone,Pilot,Research,2010-01-01,10,1\n")
        self.assertEqual(self.csv(text + "Drone,Unknown,Research,2010-01-02,10,1\n").status_code, 400)
        with patch.object(self.ns["attachments"], "add_links", side_effect=OSError("test failure")):
            with self.assertLogs(self.app.logger, level="ERROR"):
                self.assertEqual(self.csv(text).status_code, 503)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM flight_records").fetchone()[0], 0)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM attachments").fetchone()[0], 0)
        root = self.ns["STORAGE_DIR"]
        self.assertEqual(list((root / "attachments").iterdir()), [])
        self.assertEqual(list((root / ".incoming-attachments").iterdir()), [])

    def test_logbook_stats_entity_overviews_and_date_precision(self):
        rid = self.create().json["id"]
        rows = self.client.get("/api/logbook").json
        self.assertEqual(len(rows), 1)
        r = rows[0]
        self.assertEqual(r["takeoff_utc"], "2010-01-01")
        self.assertIsNone(r["distance_m"])
        self.assertEqual(r["sources"], [])
        self.assertEqual(r["pic_user"]["id"], 2)
        self.assertEqual(r["takeoff_place_id"], 1)
        self.assertEqual(r["flight_count"], 5)
        stats = self.client.get("/api/stats").json["flights"]
        self.assertEqual(sum(f["flight_count"] for f in stats), 5)
        for url in ("/api/detail/people/2", "/api/detail/aircraft/1", "/api/detail/projects/1",
                    "/api/detail/locations/1"):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200, response.json)
            self.assertEqual(response.json["flights"][0]["manual_id"], rid)
            self.assertEqual(response.json["logs"], [])
        self.assertEqual(self.client.get("/api/logbook?project=2").json, [])

    def test_logbook_requests_at_once_share_one_build(self):
        import threading
        import time
        builds, sizes = [], []

        def build(*args):
            builds.append(1)
            time.sleep(0.2)  # long enough for the other requests to arrive during the build
            return [{"flight_id": 1}]

        def request():
            with self.app.test_request_context("/"):
                sizes.append(len(self.ns["logbook_rows"](copy=False)))

        self.addCleanup(self.ns["_LOGBOOK_CACHE"].clear)
        with patch.dict(self.ns, build_logbook_rows=build, logbook_key=lambda *a: ("v", "day", "admin")):
            threads = [threading.Thread(target=request) for _ in range(3)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        self.assertEqual((len(builds), sizes), (1, [1, 1, 1]))
        self.assertEqual(self.ns["_LOGBOOK_BUILDING"], {})  # no lock left behind

    def test_logbook_cache_follows_database_changes(self):
        # The cache watches the database file, so this test copies the fixture into one.
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = os.path.join(tmp.name, "logs.db")
        copy = sqlite3.connect(path)
        self.con.backup(copy)
        db.logbook_version_triggers(copy)  # created by db.init on a real database
        copy.commit()
        copy.close()
        watch, cache = self.ns["_LOGBOOK_WATCH"], self.ns["_LOGBOOK_CACHE"]
        self.addCleanup(lambda: (watch.pop(path).close() if path in watch else None, cache.clear()))
        with patch.dict(self.ns, conn=self.ns["_file_conn"], DB_PATH=path):
            def logbook(url="/api/logbook"):
                response = self.client.get(url)
                return len(response.json), response.headers["Server-Timing"].split('"')[1]

            self.create()
            self.assertEqual(logbook(), (1, "built"))
            self.assertEqual(logbook(), (1, "response cached"))
            self.assertEqual(logbook("/api/logbook?compact=1"), (1, "cached"))  # same rows, another response
            self.assertEqual(logbook("/api/logbook?project=2"), (0, "built"))  # request options are part of the key
            self.create(reference="Book 2", date="2011-02-03")
            self.assertEqual(logbook(), (2, "built"))  # a commit the logbook may show invalidates
            file_con = self.ns["_file_conn"]()
            file_con.execute("INSERT INTO api_keys (user_id, name, key_hash, prefix, created_at) VALUES (2,'k','h','p','n')")
            file_con.execute("UPDATE users SET last_login='now', saml_attributes='{}', password_hash='x'"
                             " WHERE id=2")  # a sign-in
            file_con.commit()
            file_con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by)"
                             " VALUES (900,'x.data','900','x','error','now',1)")
            file_con.commit()
            logbook()
            file_con.execute("UPDATE logs SET timing='{}' WHERE id=900")  # Find firmware commits
            file_con.commit()
            self.assertEqual(logbook(), (2, "response cached"))  # unrelated writes keep the cache
            file_con.execute("UPDATE users SET display_name='Pilot Two' WHERE id=2")
            file_con.commit()
            self.assertEqual(logbook(), (2, "built"))  # another column of the same table still counts
            file_con.execute("INSERT INTO qualification_types (id, name, requires_evidence) VALUES (901, 'T', 0)")
            file_con.commit()
            logbook()
            file_con.execute("INSERT INTO qualification_submissions (user_id, type_id, status, submitted_at)"
                             " VALUES (2, 901, 'approved', 'now')")
            file_con.commit()
            self.assertEqual(logbook(), (2, "built"))  # the PIC's qualifications give category_check
            sign_in(self.client, file_con, 1)
            self.assertEqual(logbook(), (2, "built"))  # per user
            self.sign_in(2)
            self.assertEqual(logbook(), (2, "response cached"))
            stats = self.client.get("/api/stats")  # the statistics response is kept the same way
            self.assertEqual(stats.headers["Server-Timing"].split('"')[1], "cached")
            cached = self.client.get("/api/stats")
            self.assertEqual(cached.headers["Server-Timing"].split('"')[1], "response cached")
            self.assertEqual(cached.json, stats.json)
            self.assertEqual(len(cached.json["flights"]), 2)
            detail = self.client.get("/api/detail/people/2")
            self.assertIn('logbook;desc="cached"', detail.headers["Server-Timing"])

    def test_recorded_time_and_deletion_guards(self):
        self.sign_in(1)
        self.assertEqual(self.create(kind="flight", flight_count=1, takeoff_time="09:12").status_code, 201)
        self.assertEqual(self.client.get("/api/logbook").json[0]["takeoff_utc"], "2010-01-01T09:12:00.000Z")
        self.assertEqual(self.client.delete("/api/admin/drones/1").status_code, 409)
        self.assertEqual(self.client.delete("/api/admin/projects/1").status_code, 409)
        self.assertEqual(self.client.delete("/api/admin/users/2").status_code, 409)
        self.assertEqual(self.client.delete("/api/admin/places/1").status_code, 409)

    def test_csv_bom_quoting_limits_encoding_and_api_keys(self):
        self.sign_in(1)
        header = "aircraft,pic,project,date,duration_minutes,flight_count,comment\n"
        row = 'Drone,Pilot,Research,2010-01-01,30,1,"Old, handwritten\nnotes"\n'
        result = self.csv("\ufeff" + header + row)
        self.assertEqual(result.status_code, 201, result.json)
        record = self.client.get(f"/api/historical/{result.json['ids'][0]}").json["record"]
        self.assertEqual(record["comment"], "Old, handwritten\nnotes")
        self.assertEqual(self.csv(header + '"unterminated\n').status_code, 400)
        self.assertEqual(self.csv(header).status_code, 400)
        self.assertEqual(self.csv("x" * 1_000_001).status_code, 400)
        many = "aircraft,pic,project,date,duration_minutes,flight_count,reference\n" + "".join(
            f"Drone,Pilot,Research,2010-02-01,10,1,{i}\n" for i in range(1001))
        result = self.csv(many)
        self.assertEqual(result.status_code, 400)
        self.assertIn("1000 records", result.json["error"])
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM flight_records").fetchone()[0], 1)
        result = self.client.post("/api/historical/import",
                                  data={"file": (io.BytesIO(b"\xff\xfe"), "paper.csv")})
        self.assertEqual(result.status_code, 400)

    def test_api_keys_add_records_but_cannot_change_them_or_manage_keys(self):
        original = self.ns["user_for_key"]
        self.addCleanup(self.ns.__setitem__, "user_for_key", original)
        key = {"Authorization": "Bearer test-only"}

        def as_key(uid):
            self.ns["user_for_key"] = lambda token: self.con.execute("SELECT *, 0 AS key_read_only FROM users WHERE id=?",
                                                                     (uid,)).fetchone()

        def key_csv(text):
            response = self.client.post("/api/historical/import", headers=key,
                                        data={"file": (io.BytesIO(text.encode()), "paper.csv")})
            response.request.input_stream.close()
            return response

        csv_text = "aircraft,pic,project,date,duration_minutes,flight_count\nDrone,Pilot,Research,2010-03-01,10,1\n"
        as_key(3)  # view-only member: same project rule as in the browser
        self.assertEqual(self.client.post("/api/historical", json=self.body, headers=key).status_code, 403)
        as_key(2)  # full project member, not admin
        result = self.client.post("/api/historical", json=self.body, headers=key)
        self.assertEqual(result.status_code, 201, result.json)
        rid = result.json["id"]
        self.assertEqual(self.client.get(f"/api/historical/{rid}", headers=key).status_code, 200)
        self.assertEqual(self.client.put(f"/api/historical/{rid}", json={**self.body, "duration_minutes": 45},
                                         headers=key).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/historical/{rid}", headers=key).status_code, 403)
        self.assertEqual(key_csv(csv_text).status_code, 403)  # CSV import stays admin-only
        self.assertEqual(self.client.get("/api/keys", headers=key).status_code, 403)
        self.assertEqual(self.client.post("/api/keys", json={"name": "x"}, headers=key).status_code, 403)
        as_key(1)  # admin key: scripted CSV import of old logbooks
        result = key_csv(csv_text)
        self.assertEqual(result.status_code, 201, result.json)
        self.assertEqual(self.client.post("/api/keys", json={"name": "x"}, headers=key).status_code, 403)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM flight_records").fetchone()[0], 2)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM api_keys").fetchone()[0], 0)
        self.sign_in(2)  # the browser session is unchanged
        self.assertEqual(self.client.delete(f"/api/historical/{rid}").status_code, 200)

    def test_csv_import_and_template_are_admin_only(self):
        for uid in (2, 3, 4, 5):
            self.sign_in(uid)
            self.assertEqual(self.csv("unused").status_code, 403)
            self.assertEqual(self.client.get("/api/historical/template").status_code, 403)
        self.sign_in(1)
        response = self.client.get("/api/historical/template")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.text.strip(), ",".join(historical.COLUMNS))

    def test_paper_and_telemetry_are_separate_and_preserve_counts(self):
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type)"
                         " VALUES(1,'Digital','test','test.data','done','now',2,1,'onboard_sd')")
        self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,pic) VALUES(1,1,1,'Drone','pic')")
        self.con.execute("INSERT INTO flights(id,aircraft_id,idx,duration_s,distance_m,takeoff_utc,landing_utc,verdict,"
                         "has_gps_position) VALUES(1,1,0,100,1000,'2010-01-01T12:00:00.000Z','2010-01-01T12:01:40.000Z','flight',0)")
        self.con.commit()
        self.assertEqual(self.create().status_code, 201)
        response = self.client.get("/api/logbook")
        self.assertEqual(response.status_code, 200, response.json)
        rows = response.json
        self.assertEqual(len(rows), 2)
        self.assertEqual({f["record_key"] for f in rows}, {"log:1", "paper:1"})
        self.assertEqual(sum(f["flight_count"] for f in rows), 6)
        self.assertEqual(sum(f["duration_s"] for f in rows), 1930)
        self.assertEqual(rows[0]["source_type"], "telemetry")
        self.assertEqual(rows[0]["sources"][0]["log_id"], 1)
        self.assertEqual(self.client.get("/api/places").json["places"][0]["flights"], 5)

    def test_logbook_borrows_decoded_landing_from_completed_source(self):
        landing = {"location": {"lat": 52.0, "lon": 4.0, "alt_m": 12}}
        for identity, kind, landed in ((1, "onboard_sd", 0), (2, "gcs", 1)):
            self.con.execute(
                "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type)"
                " VALUES(?,?,?,'test.data','done','now',2,1,?)",
                (identity, kind, kind, kind))
            self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id) VALUES(?,?,1,'Drone',7)",
                             (identity, identity))
            self.con.execute(
                "INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_utc,landing_utc,landed,"
                " landing_lat,landing_lon,landing_json,verdict)"
                " VALUES(?,?,0,?,'2010-01-01T12:00:00.000Z',?,?,?,?,?,'flight')",
                (identity, identity, 100 if landed else 60,
                 "2010-01-01T12:01:40.000Z" if landed else None, landed,
                 52.0 if landed else None, 4.0 if landed else None,
                 json.dumps(landing) if landed else None))
        self.con.commit()
        response = self.client.get("/api/logbook")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json), 1)
        row = response.json[0]
        self.assertEqual(row["flight_id"], 1)
        self.assertEqual(row["landing"], landing)
        self.assertEqual(row["landing_utc"], "2010-01-01T12:01:40.000Z")
        self.assertEqual((row["landing_lat"], row["landing_lon"]), (52.0, 4.0))
        self.assertEqual(row["duration_s"], 100)
        self.assertTrue(row["landed"])
        self.assertEqual(len(row["sources"]), 2)


class LogbookBulkTests(AppTests):
    def setUp(self):
        super().setUp()
        self.assertEqual(self.create().status_code, 201)
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type)"
            " VALUES(1,'Digital','test','test.data','done','now',2,1,'onboard_sd')")
        self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id) VALUES(1,1,1,'Drone',7)")
        self.con.executemany(
            "INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_utc,verdict,project_id,has_gps_position)"
            " VALUES(?,1,?,100,?,'flight',1,0)",
            [(1, 0, "2010-01-01T12:00:00.000Z"), (2, 1, "2010-01-01T13:00:00.000Z")])
        self.con.commit()
        self.sign_in(1)

    def update(self, **changes):
        return self.client.put("/api/logbook/records", json={
            "record_keys": ["log:1", "paper:1"], **changes})

    def test_mixed_edit_and_reversible_hide(self):
        response = self.update(project_id=2, pic_user_id=4, pac_user_id=3, gcs_user_id=5)
        self.assertEqual(response.status_code, 200, response.json)
        for table in ("flights", "flight_records"):
            row = self.con.execute(f"SELECT * FROM {table} WHERE id=1").fetchone()
            self.assertEqual(tuple(row[k] for k in ("project_id", "pic_user_id", "pac_user_id", "gcs_user_id")),
                             (2, 4, 3, 5))
        self.assertEqual(self.update(hidden=True).status_code, 200)
        self.assertEqual([r["record_key"] for r in self.client.get("/api/logbook").json], ["log:2"])
        self.assertEqual(len(self.client.get("/api/stats").json["flights"]), 1)
        hidden = self.client.get("/api/logbook?hidden=1")
        self.assertEqual({r["record_key"] for r in hidden.json}, {"log:1", "paper:1"})
        self.assertTrue(all(r["hidden"] for r in hidden.json))
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM logs").fetchone()[0], 1)
        self.assertEqual(self.update(hidden=False).status_code, 200)
        rows = self.client.get("/api/logbook").json
        self.assertEqual(len(rows), 3)
        self.assertEqual(sum(r["flight_count"] for r in rows), 7)
        self.assertEqual(sum(r["duration_s"] for r in rows), 2030)
        self.assertEqual(self.client.get("/api/logbook?hidden=1").json, [])
        self.assertEqual(self.update(pac_user_id=None, gcs_user_id=None).status_code, 200)
        self.assertIsNone(self.con.execute("SELECT pac_user_id FROM flight_records").fetchone()[0])

    def test_hiding_merged_sources_does_not_leave_a_duplicate(self):
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type)"
            " VALUES(2,'GCS','gcs','gcs.data','done','now',2,1,'gcs')")
        self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id) VALUES(2,2,1,'Drone',7)")
        self.con.execute(
            "INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_utc,verdict,project_id,has_gps_position)"
            " VALUES(3,2,0,100,'2010-01-01T12:00:00.000Z','flight',1,0)")
        self.con.commit()
        row = next(r for r in self.client.get("/api/logbook").json if r["record_key"] == "log:1")
        keys = [f"log:{s['flight_id']}" for s in row["sources"]]
        self.assertEqual(set(keys), {"log:1", "log:3"})
        self.assertEqual(self.update(record_keys=keys, hidden=True).status_code, 200)
        self.assertEqual({r["record_key"] for r in self.client.get("/api/logbook").json}, {"log:2", "paper:1"})
        hidden = self.client.get("/api/logbook?hidden=1").json
        self.assertEqual(len(hidden), 1)
        self.assertEqual(len(hidden[0]["sources"]), 2)
        self.assertEqual(self.update(record_keys=keys, hidden=False).status_code, 200)
        self.assertEqual(len(self.client.get("/api/logbook").json), 3)

    def test_validation_and_permissions_are_atomic(self):
        for change in ({"pic_user_id": None}, {"project_id": None}, {"pic_user_id": 999},
                       {"hidden": "true"}, {"record_keys": ["log:1", "paper:999"], "project_id": 2}):
            response = self.update(**change)
            self.assertIn(response.status_code, (400, 404), response.json)
            self.assertEqual(self.con.execute("SELECT project_id FROM flights WHERE id=1").fetchone()[0], 1)
            self.assertIsNone(self.con.execute("SELECT pic_user_id FROM flights WHERE id=1").fetchone()[0])
        self.sign_in(2)
        self.assertEqual(self.update(pic_user_id=3).status_code, 403)
        self.assertEqual(self.update(hidden=True).status_code, 403)
        self.assertEqual(self.client.get("/api/logbook?hidden=1").status_code, 403)
        response = self.update(record_keys=["log:1"], pac_user_id=3)
        self.assertEqual(response.status_code, 200, response.json)

    def test_paper_duplicate_rejection_rolls_back_telemetry(self):
        self.assertEqual(self.create(pic_user_id=3).status_code, 201)
        response = self.update(pic_user_id=3)
        self.assertEqual(response.status_code, 409, response.json)
        self.assertIsNone(self.con.execute("SELECT pic_user_id FROM flights WHERE id=1").fetchone()[0])
        self.assertEqual(self.con.execute("SELECT pic_user_id FROM flight_records WHERE id=1").fetchone()[0], 2)

    def test_reparse_keeps_flight_numbers(self):
        def parse(*takeoffs):
            db.store_parsed(self.con, 1, {"aircraft": [{"ac_id": 7, "name": "Drone", "flights": [
                {"flight": i, "duration_s": 100, "takeoff": {"time_s": t}} for i, t in enumerate(takeoffs)]}]}, None)
            return [r[0] for r in self.con.execute(
                "SELECT f.id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id=1 ORDER BY f.idx")]
        first = parse(100, 500)
        self.assertEqual(parse(130, 500, 900)[:2], first)  # moved 30 s: same number; a new flight gets a new one
        again = parse(130, 800)  # the second flight moved 300 s: another flight now, so a new number
        self.assertEqual(again[0], first[0])
        self.assertNotIn(again[1], first)

    def test_hidden_state_survives_reparse_and_schema_migration(self):
        self.assertEqual(self.update(hidden=True).status_code, 200)
        kept = self.ns["snapshot_flight_edits"](self.con, 1)
        doc = {"aircraft": [{"ac_id": 7, "name": "Drone", "flights": [
            {"flight": 0, "duration_s": 100, "takeoff": {"utc": "2010-01-01T12:00:00.000Z"}},
            {"flight": 1, "duration_s": 100, "takeoff": {"utc": "2010-01-01T13:00:00.000Z"}}]}]}
        db.store_parsed(self.con, 1, doc, "paths.gz")
        self.ns["assign_log_flights"](self.con, 1, kept)
        self.con.commit()
        self.assertEqual([r["hidden"] for r in self.con.execute("SELECT hidden FROM flights ORDER BY idx")], [1, 0])
        self.con.execute("ALTER TABLE flights DROP COLUMN hidden")
        self.con.execute("ALTER TABLE flight_records DROP COLUMN hidden")
        self.con.commit()
        with patch.object(db, "connect", return_value=self.con):
            db.init("unused")
            db.init("unused")
        for table in ("flights", "flight_records"):
            self.assertEqual(self.con.execute(f"SELECT SUM(hidden) FROM {table}").fetchone()[0], 0)

    def test_classification_set_by_hand_counts_and_survives_reparse(self):
        def verdicts():
            return {r["flight_id"]: (r["verdict"], r["verdict_auto"], r["verdict_override"])
                    for r in self.client.get("/api/logbook").json if r.get("flight_id")}
        self.con.execute("UPDATE flights SET verdict='uncertain' WHERE id=1")
        self.con.commit()
        put = lambda keys, value: self.client.put("/api/logbook/records", json={"record_keys": keys, "verdict": value})
        self.assertEqual(put(["log:1", "paper:1"], "flight").status_code, 400)  # paper records are always flights
        self.assertEqual(put(["log:1"], "maybe").status_code, 400)
        self.assertEqual(put(["log:1"], "flight").status_code, 200)
        self.assertEqual(put(["log:2"], "ground").status_code, 200)
        self.assertEqual(verdicts()[1], ("flight", "uncertain", "flight"))
        self.assertEqual(verdicts()[2], ("ground", "flight", "ground"))
        kept = self.ns["snapshot_flight_edits"](self.con, 1)
        db.store_parsed(self.con, 1, {"aircraft": [{"ac_id": 7, "name": "Drone", "flights": [
            {"flight": i, "duration_s": 100, "assessment": {"verdict": "uncertain"}} for i in (0, 1)]}]}, None)
        self.ns["assign_log_flights"](self.con, 1, kept)
        self.con.commit()
        self.assertEqual([r[0] for r in self.con.execute("SELECT verdict_override FROM flights ORDER BY idx")],
                         ["flight", "ground"])
        self.assertEqual(put(["log:1"], None).status_code, 200)  # back to automatic
        self.assertIsNone(self.con.execute("SELECT verdict_override FROM flights WHERE idx=0").fetchone()[0])


if __name__ == "__main__":
    unittest.main()


class PreflightTests(AppTests):
    """The pre-flight inspection of every entry (#315)."""

    def setUp(self):
        super().setUp()
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type)"
            " VALUES(1,'Digital','test','test.data','done','now',2,1,'onboard_sd')")
        self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id,preflight_checks) VALUES(1,1,1,'Drone',7,'[]')")
        self.con.executemany(
            "INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_utc,verdict,project_id,has_gps_position,"
            " takeoff_lat,takeoff_lon) VALUES(?,1,?,100,?,'flight',1,1,52.0,4.0)",
            [(1, 0, "2011-01-01T12:00:00.000Z"), (2, 1, "2011-01-01T13:00:00.000Z")])
        self.con.commit()

    def status(self):
        return {r["record_key"]: (r["preflight"], r["preflight_by"]) for r in self.client.get("/api/logbook?compact=1").json}

    def test_new_paper_record_needs_the_tick_unless_indoors(self):
        response = self.create(preflight=False)
        self.assertEqual(response.status_code, 400)
        self.assertIn("Pre-flight inspection", response.json["error"])
        self.con.execute("INSERT INTO places(id,name,indoor,shape) VALUES (2,'Hall',1,?)",
                         (json.dumps({"type": "circle", "center": [51, 4], "radius_m": 30}),))
        self.con.commit()
        indoor = self.create(preflight=None, place_id=2).json["id"]
        ticked = self.create(date="2010-01-02").json["id"]
        status = self.status()
        self.assertEqual(status[f"paper:{indoor}"], ("not_needed", None))
        self.assertEqual(status[f"paper:{ticked}"], ("paper", None))
        # an existing record may be saved without it (no claim is made for old records)
        response = self.client.put(f"/api/historical/{ticked}", json={**self.body, "date": "2010-01-02", "preflight": False})
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(self.status()[f"paper:{ticked}"], (None, None))

    def test_checklist_in_the_log_covers_its_flights(self):
        self.assertEqual(self.status()["log:1"], (None, None))
        self.con.execute("""UPDATE aircraft SET preflight_checks='[{"text": "battery: ok"}]'""")
        self.con.commit()
        self.assertEqual({k: v for k, v in self.status().items() if k.startswith("log:")},
                         {"log:1": ("log", None), "log:2": ("log", None)})
        # MAVLink pre-arm messages are the autopilot's own checks, not the inspection
        self.con.execute("UPDATE logs SET parser_name=?", (self.ns["mav_parse"].PARSER_NAME,))
        self.con.commit()
        self.assertEqual(self.status()["log:1"], (None, None))

    def test_confirm_by_hand_and_take_it_back(self):
        self.sign_in(3)  # view access only
        self.assertEqual(self.client.put("/api/flights/1/preflight", json={"completed": True}).status_code, 403)
        self.sign_in(2)
        self.assertEqual(self.client.put("/api/flights/1/preflight", json={"completed": "yes"}).status_code, 400)
        self.assertEqual(self.client.put("/api/flights/1/preflight", json={"completed": True}).status_code, 200)
        self.assertEqual(self.status()["log:1"], ("confirmed", "Pilot"))
        self.assertEqual(self.status()["log:2"], (None, None))
        kept = self.ns["snapshot_flight_edits"](self.con, 1)[(7, 0)]
        self.assertEqual(kept["preflight_by"], 2)  # restored after a re-parse
        self.assertEqual(self.client.put("/api/flights/1/preflight", json={"completed": False}).status_code, 200)
        self.assertEqual(self.status()["log:1"], (None, None))

    def test_special_conditions_from_the_checklist_the_confirmation_and_the_paper_record(self):
        special = lambda key: next(r for r in self.client.get("/api/logbook?compact=1").json  # noqa: E731
                                   if r["record_key"] == key)["preflight_special"]
        self.con.execute("""UPDATE aircraft SET preflight_checks='[{"text": "special: crane north"}, {"text": "special:"},
            {"text": "special: crane north, stay south of it"}]'""")
        self.con.commit()
        self.assertEqual(special("log:1"), "crane north, stay south of it")  # the last answer of the log
        self.con.execute("UPDATE aircraft SET preflight_checks='[]'")
        self.con.commit()
        self.sign_in(2)
        self.client.put("/api/flights/1/preflight", json={"completed": True, "special": " Kite surfers on the beach "})
        self.assertEqual(special("log:1"), "Kite surfers on the beach")
        self.assertEqual(self.client.put("/api/flights/1/preflight", json={"completed": True, "special": "x" * 1001}).status_code, 400)
        self.client.put("/api/flights/1/preflight", json={"completed": False})
        self.assertEqual(self.con.execute("SELECT preflight_special FROM flights WHERE id=1").fetchone()[0], None)
        record = self.create(preflight_special="Event next to the field").json["id"]
        self.assertEqual(special(f"paper:{record}"), "Event next to the field")
        self.sign_in(1)
        text = "aircraft,pic,project,date,duration_minutes,flight_count,preflight,lmra\nDrone,Pilot,Research,2009-05-02,10,1,yes,Gusts\n"
        self.client.post("/api/historical/import", data={"file": (io.BytesIO(text.encode()), "p.csv")})
        self.assertEqual(self.con.execute("SELECT preflight_special FROM flight_records WHERE date='2009-05-02'").fetchone()[0], "Gusts")

    def test_flights_from_before_were_done_by_the_pic(self):
        self.con.execute("UPDATE flights SET preflight_at='2026-11-27T00:00:00Z', pic_user_id=2 WHERE id=1")
        self.con.commit()
        self.assertEqual(self.status()["log:1"], ("confirmed", "Pilot"))
        self.assertIsNone(next(r for r in self.client.get("/api/logbook").json if r["flight_id"] == 1)["preflight_at"])
        self.client.put("/api/flights/1/preflight", json={"completed": True})  # already done: stays the PIC's
        self.assertEqual(self.con.execute("SELECT preflight_by FROM flights WHERE id=1").fetchone()[0], None)

    def test_bulk_change_and_csv_column(self):
        record = self.create().json["id"]
        self.client.put(f"/api/historical/{record}", json={**self.body, "preflight": False})
        self.sign_in(1)
        response = self.client.put("/api/logbook/records", json={"record_keys": ["log:2", f"paper:{record}"], "preflight": True})
        self.assertEqual(response.status_code, 200, response.json)
        status = self.status()
        self.assertEqual((status["log:2"], status[f"paper:{record}"]), (("confirmed", "Admin"), ("paper", None)))
        text = "aircraft,pic,project,date,duration_minutes,flight_count,preflight\nDrone,Pilot,Research,2009-05-01,10,1,yes\n"
        response = self.client.post("/api/historical/import", data={"file": (io.BytesIO(text.encode()), "p.csv")})
        self.assertEqual(response.status_code, 201, response.json)
        self.assertEqual(self.con.execute("SELECT preflight FROM flight_records WHERE date='2009-05-01'").fetchone()[0], 1)


class PreflightMigrationTests(unittest.TestCase):
    def test_records_from_before_are_marked_done_once(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "logs.db")
            db.init(path)
            con = sqlite3.connect(path)
            con.execute("DELETE FROM data_migrations WHERE name LIKE 'preflight%'")  # as on a database from before
            con.execute("INSERT INTO users(id,username,created_at) VALUES (1,'pic','now')")
            con.execute("INSERT INTO projects(id,name,created_at) VALUES (1,'P','now')")
            con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (1,'D','U','now')")
            con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES (1,'l','s','d','done','now')")
            con.execute("INSERT INTO aircraft(id,log_id,name,ac_id) VALUES (1,1,'D',1)")
            insert_flight = "INSERT INTO flights(aircraft_id,idx,duration_s) VALUES (1,?,10)"
            insert_record = ("INSERT INTO flight_records(drone_id,pic_user_id,project_id,date,kind,flight_count,duration_s,"
                             "fingerprint,created_at,updated_at) VALUES (1,1,1,'2010-01-01','flight',1,60,?,'now','now')")
            con.execute(insert_flight, (0,))
            con.execute(insert_record, ("a",))
            con.commit()
            db.init(path)
            con.execute(insert_flight, (1,))
            con.execute(insert_record, ("b",))
            con.commit()
            db.init(path)  # a later start does not mark new ones
            self.assertEqual([tuple(r) for r in con.execute("SELECT idx, preflight_by, preflight_at IS NOT NULL FROM flights")],
                             [(0, None, 1), (1, None, 0)])
            self.assertEqual([r[0] for r in con.execute("SELECT preflight FROM flight_records ORDER BY id")], [1, None])
            con.close()
