import io
import json
from unittest.mock import patch

from core import db
from .test_historical import AppTests


class ZeroFlightProjectTests(AppTests):
    def setUp(self):
        super().setUp()
        self.con.execute(
            "INSERT INTO drone_projects(drone_id,project_id,start_date,end_date)"
            " VALUES(1,1,'2009-01-01','2010-12-31'),(1,2,'2011-01-01',NULL)")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,start_utc)"
            " VALUES(1,'Ground recording','ground','ground.data.gz','done','now',1,'2010-06-01T12:00:00Z')")
        self.con.execute("INSERT INTO aircraft(log_id,ac_id,name,drone_id,num_flights)"
                         " VALUES(1,5,'Drone',1,0)")
        self.con.commit()

    def project(self):
        return self.con.execute("SELECT project_id FROM logs WHERE id=1").fetchone()[0]

    def test_existing_ground_log_uses_historical_project_and_is_visible(self):
        self.ns["assign_open_flights"](self.con)
        self.assertEqual(self.project(), 1)
        self.ns["assign_open_flights"](self.con)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM flights").fetchone()[0], 0)
        for kind in ("projects", "aircraft"):
            response = self.client.get(f"/api/detail/{kind}/1")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json["flights"], [])
            self.assertEqual([r["id"] for r in response.json["logs"]], [1])
        uploads = self.client.get("/api/logs").json["logs"]
        self.assertEqual(uploads[0]["project_id"], 1)
        self.sign_in(4)
        self.assertEqual(self.client.get("/api/detail/projects/1").status_code, 404)
        self.assertEqual(self.client.get("/api/detail/aircraft/1").status_code, 404)

    def test_parse_assignment_and_explicit_project_preservation(self):
        self.con.execute("UPDATE logs SET status='parsing' WHERE id=1")
        self.ns["assign_log_flights"](self.con, 1)
        self.assertEqual(self.project(), 1)
        self.con.execute("UPDATE logs SET project_id=2 WHERE id=1")
        self.ns["assign_log_flights"](self.con, 1)
        self.assertEqual(self.project(), 2)

    def test_unknown_date_gap_unlinked_or_conflicting_aircraft_remain_unassigned(self):
        for changes in (
                "UPDATE logs SET start_utc=NULL WHERE id=1",
                "UPDATE logs SET start_utc='2008-01-01T12:00:00Z' WHERE id=1",
                "UPDATE aircraft SET drone_id=NULL WHERE log_id=1",
                "DELETE FROM aircraft WHERE log_id=1"):
            with self.subTest(changes=changes):
                self.con.execute("SAVEPOINT scenario")
                self.con.execute(changes)
                self.ns["assign_open_flights"](self.con)
                self.assertIsNone(self.project())
                self.con.execute("ROLLBACK TO scenario")
                self.con.execute("RELEASE scenario")
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES(2,'Other','OTHER','now')")
        self.con.execute("INSERT INTO drone_projects(drone_id,project_id,start_date)"
                         " VALUES(2,2,'2009-01-01')")
        self.con.execute("INSERT INTO aircraft(log_id,ac_id,name,drone_id) VALUES(1,6,'Other',2)")
        self.ns["assign_open_flights"](self.con)
        self.assertIsNone(self.project())

    def test_corrected_date_and_all_aircraft_must_agree(self):
        self.con.execute("UPDATE logs SET start_utc=NULL,date_override='2010-06-01' WHERE id=1")
        self.con.execute("INSERT INTO aircraft(log_id,ac_id,name,drone_id) VALUES(1,6,'Drone',1)")
        self.ns["assign_open_flights"](self.con)
        self.assertEqual(self.project(), 1)


class CatalogImportTests(AppTests):
    def setUp(self):
        super().setUp()
        self.sign_in(1)

    def upload(self, kind, text):
        return self.client.post(f"/api/admin/{kind}/import", data={
            "file": (io.BytesIO(text.encode("utf-8")), "catalog.csv")})

    def test_project_import_replaces_members_and_reuses_project(self):
        self.con.execute("INSERT INTO user_aliases(user_id,alias) VALUES(2,'Example pilot')")
        self.con.execute("INSERT INTO project_members(project_id,user_id,role) VALUES(2,4,'full')")
        self.con.commit()
        text = "project,person,role\nResearch,Example pilot,\nResearch,Viewer,view\nNew project,Uploader,full\n"
        response = self.upload("projects", text)
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(response.json, {"created": 1, "updated": 1})
        self.assertEqual([tuple(r) for r in self.con.execute(
            "SELECT user_id,role FROM project_members WHERE project_id=1 ORDER BY user_id")],
            [(2, "add"), (3, "view")])
        self.assertEqual(self.con.execute("SELECT role FROM project_members WHERE project_id=2").fetchone()[0], "full")
        pid = self.con.execute("SELECT id FROM projects WHERE name='New project'").fetchone()[0]
        response = self.upload("projects", "project,person,role\nresearch,Viewer,full\nNew project,,\n")
        self.assertEqual(response.json, {"created": 0, "updated": 2})
        self.assertEqual([tuple(r) for r in self.con.execute(
            "SELECT user_id,role FROM project_members WHERE project_id=1")], [(3, "full")])
        self.assertEqual(self.con.execute("SELECT id FROM projects WHERE name='New project'").fetchone()[0], pid)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM project_members WHERE project_id=?", (pid,)).fetchone()[0], 0)

    def upload_places(self, text, preview=False):
        data = {"file": (io.BytesIO(text.encode("utf-8")), "places.csv")}
        if preview:
            data["preview"] = "1"
        return self.client.post("/api/admin/places/import", data=data)

    def places(self):
        return {r["name"]: (r["indoor"], json.loads(r["shape"])) for r in self.con.execute("SELECT * FROM places")}

    def test_places_import_accepts_svn_format_previews_and_is_repeatable(self):
        # Same header and quoting as logbooks/places.csv in SVN.
        text = ("place,lat,lon,radius_m,indoor,timezone,log_names,source,confirmed\n"
                "Field,52.1,4.4,500,no,Europe/Amsterdam,Field,estimate,no\n"
                "Hall,45.99,6.37,50,yes,Europe/Amsterdam,H;Hall,\"survey, 22 Oct 2026\",yes\n"
                "'t Hill,-27.27,151.29,500,no,Australia/Brisbane,t Hill,estimate,no\n")
        before = self.places()
        preview = self.upload_places(text, preview=True)
        self.assertEqual(preview.status_code, 200, preview.json)
        self.assertEqual([r["action"] for r in preview.json["rows"]], ["update", "create", "create"])
        self.assertEqual(preview.json["rows"][0]["id"], 1)
        self.assertEqual(self.places(), before)
        response = self.upload_places(text)
        self.assertEqual((response.json["created"], response.json["updated"], response.json["unchanged"]), (2, 1, 0))
        places = self.places()
        self.assertEqual(places["Hall"], (1, {"type": "circle", "center": [45.99, 6.37], "radius_m": 50.0}))
        self.assertEqual(places["Field"][1]["radius_m"], 500.0)
        self.assertEqual(self.con.execute("SELECT id FROM places WHERE name='Field'").fetchone()[0], 1)
        again = self.upload_places(text)
        self.assertEqual((again.json["created"], again.json["updated"], again.json["unchanged"]), (0, 0, 3))
        self.assertEqual(self.places(), places)

    def test_places_import_warns_polygon_and_rejects_bad_files_atomically(self):
        self.con.execute("INSERT INTO places(name,indoor,shape) VALUES ('Drawn',0,?)",
                         (json.dumps({"type": "polygon", "points": [[52, 4], [52.1, 4], [52, 4.1]]}),))
        self.con.commit()
        row = self.upload_places("place,lat,lon,radius_m\nDrawn,52,4,100\n", preview=True).json["rows"][0]
        self.assertEqual(row["action"], "update")
        self.assertIn("polygon", row["warning"])
        before = self.places()
        good = "New place,52,4,100,no\n"
        for bad in ("Other,52,abc,100,no\n", "Other,95,4,100,no\n", "Other,52,4,0,no\n",
                    "Other,52,4,100,maybe\n", "new PLACE,52,4,100,no\n", ",52,4,100,no\n"):
            response = self.upload_places("place,lat,lon,radius_m,indoor\n" + good + bad)
            self.assertEqual(response.status_code, 400, bad)
            self.assertEqual(self.places(), before, bad)
        self.assertEqual(self.upload_places("place,lat,lon\nX,52,4\n").status_code, 400)
        self.assertEqual(self.upload_places("place,lat,lon,radius_m,colour\nX,52,4,1,red\n").status_code, 400)
        self.con.execute("INSERT INTO places(name,indoor,shape) VALUES ('drawn',0,?)",
                         (json.dumps({"type": "circle", "center": [52, 4], "radius_m": 10}),))
        self.con.commit()
        response = self.upload_places("place,lat,lon,radius_m\nDrawn,52,4,100\n")
        self.assertEqual(response.status_code, 400)
        self.assertIn("more than one", response.json["error"])
        self.sign_in(2)
        self.assertEqual(self.upload_places(good).status_code, 403)

    def test_place_3d_model_upload_placement_and_removal(self):
        import io, json
        self.assertEqual(self.upload_places("place,lat,lon,radius_m\nArena,52.0,4.37,50\n").status_code, 200)
        pid = self.con.execute("SELECT id FROM places WHERE name='Arena'").fetchone()[0]
        glb = b"glTF" + b"\0" * 20
        upload = lambda data, name=None, placement=None: self.client.post(  # noqa: E731
            f"/api/admin/places/{pid}/model", content_type="multipart/form-data",
            data={**({"file": (io.BytesIO(data), name)} if name else {}),
                  **({"placement": json.dumps(placement)} if placement else {})})
        self.assertEqual(upload(b"", placement={"scale": 2}).status_code, 400)  # no model yet
        self.assertEqual(upload(b"not a model", "arena.glb").status_code, 400)
        self.assertEqual(upload(glb, "arena.glb", {"scale": 0}).status_code, 400)
        self.assertEqual(upload(glb, "arena.glb", {"up": "+q"}).status_code, 400)
        saved = upload(glb, "arena.glb", {"heading_deg": 90, "east_m": -5})
        self.assertEqual(saved.status_code, 200)
        model = saved.json["model"]
        self.assertEqual((model["up"], model["heading_deg"], model["east_m"], model["scale"], model["lat"]),
                         ("+y", 90.0, -5.0, 1.0, 52.0))
        self.assertEqual(upload(b"", placement={"height_m": 1.5}).json["model"]["height_m"], 1.5)  # placement only
        listed = next(p for p in self.client.get("/api/places").json["places"] if p["id"] == pid)
        self.assertEqual((listed["model"]["name"], listed["model"]["heading_deg"]), ("arena.glb", 90.0))
        with self.client.get(model["url"]) as response:
            self.assertEqual(response.data, glb)
        rel = self.con.execute("SELECT model_file FROM places WHERE id=?", (pid,)).fetchone()[0]
        self.sign_in(2)  # not an administrator: reads the model, does not change it
        self.assertEqual(self.client.get(model["url"]).status_code, 200)
        self.assertEqual(upload(glb, "other.glb").status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.client.delete(f"/api/admin/places/{pid}/model").status_code, 200)
        self.assertIsNone(self.con.execute("SELECT model_file FROM places WHERE id=?", (pid,)).fetchone()[0])
        self.assertEqual(self.client.get(model["url"]).status_code, 404)
        from core import storage  # noqa: F401
        import web
        self.assertFalse((web.STORAGE_DIR / rel).exists())  # no aircraft uses the file either

    def test_place_country_by_code_or_name_kept_when_empty_and_validated(self):
        text = "place,lat,lon,radius_m,country\nDune,52.2,4.4,300,nl\nForest,54.3,-0.7,300,United Kingdom\n"
        self.assertEqual(self.upload_places(text).status_code, 200)
        country = lambda name: self.con.execute("SELECT country FROM places WHERE name=?", (name,)).fetchone()[0]
        self.assertEqual((country("Dune"), country("Forest")), ("NL", "GB"))
        again = self.upload_places("place,lat,lon,radius_m,country\nDune,52.2,4.4,300,\n")
        self.assertEqual(again.json["unchanged"], 1)  # an empty country keeps the one already set
        bad = self.upload_places("place,lat,lon,radius_m,country\nDune,52.2,4.4,300,Atlantis\n")
        self.assertEqual(bad.status_code, 400)
        self.assertIn("unknown country", bad.json["error"])
        pid = self.con.execute("SELECT id FROM places WHERE name='Dune'").fetchone()[0]
        self.assertEqual(self.client.put(f"/api/admin/places/{pid}", json={"country": "be"}).status_code, 200)
        self.assertEqual(country("Dune"), "BE")
        self.assertEqual(self.client.put(f"/api/admin/places/{pid}", json={"country": "XX"}).status_code, 400)
        self.assertEqual(self.client.put(f"/api/admin/places/{pid}", json={"country": None}).status_code, 200)
        self.assertIsNone(country("Dune"))
        listed = self.client.get("/api/places").json
        self.assertIn(["NL", "Netherlands"], listed["countries"])
        self.assertIn("country", listed["places"][0])

    def test_project_validation_is_atomic(self):
        cases = (
            "project,person,role\nNew,Viewer,view\nResearch,Unknown,add\n",
            "project,person,role\nResearch,Viewer,owner\n",
            "project,person,role\nResearch,Viewer,view\nResearch,Viewer,full\n",
            "project,person\nResearch,pic\n",
            "project,person,role\nResearch,,full\n",
            "project,person,role\nResearch,Viewer\n",
            "project,project,person\nResearch,Research,Viewer\n",
        )
        for text in cases:
            with self.subTest(text=text):
                response = self.upload("projects", text)
                self.assertEqual(response.status_code, 400, response.json)
                self.assertEqual(self.con.execute("SELECT COUNT(*) FROM projects").fetchone()[0], 2)
                self.assertEqual(self.con.execute("SELECT COUNT(*) FROM project_members WHERE project_id=1").fetchone()[0], 3)
        self.con.execute("UPDATE users SET display_name='Pilot' WHERE id=3")
        self.con.commit()
        response = self.upload("projects", "project,person\nResearch,Pilot\n")
        self.assertEqual(response.status_code, 400, response.json)
        self.assertIn("ambiguous", response.json["error"])

    def make_flights(self):
        self.con.execute("UPDATE drones SET default_project_id=1 WHERE id=1")
        self.con.execute("INSERT INTO drone_projects(drone_id,project_id,start_date) VALUES(1,1,'2010-01-01')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type,start_utc)"
            " VALUES(1,'Digital','test','test.data','done','now',2,1,'onboard_sd','2010-01-01T00:00:00Z')")
        self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id) VALUES(1,1,1,'Drone',7)")
        for fid, stamp, source in (
                (1, "2010-01-15", "timeline"), (2, "2010-02-15", "timeline"),
                (3, "2010-02-16", "manual"), (4, "2010-02-17", None)):
            self.con.execute(
                "INSERT INTO flights(id,aircraft_id,idx,takeoff_utc,project_id,project_source)"
                " VALUES(?,1,?,?,1,?)", (fid, fid, stamp + "T12:00:00Z", source))
        self.con.commit()

    def test_aircraft_reimport_updates_project_history_and_only_automatic_flights(self):
        self.make_flights()
        text = ("AC Nice Name,Serial Unique,Project,project_effective_date,Comments\n"
                "Renamed drone,UID,Private,2010-02-01,Updated\n")
        response = self.upload("drones", text)
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual((response.json["created"], response.json["updated"]), (0, 1))
        row = self.con.execute("SELECT * FROM drones WHERE id=1").fetchone()
        self.assertEqual((row["name"], row["default_project_id"], row["comments"]), ("Renamed drone", 2, "Updated"))
        periods = self.ns["drone_periods"](self.con, 1)
        self.assertEqual([(r["project_id"], r["start_date"], r["end_date"]) for r in periods],
                         [(1, "2010-01-01", "2010-01-31"), (2, "2010-02-01", None)])
        self.assertEqual([r[0] for r in self.con.execute("SELECT project_id FROM flights ORDER BY id")], [1, 2, 1, 1])
        self.assertEqual(self.upload("drones", text).status_code, 200)
        self.assertEqual(len(self.ns["drone_periods"](self.con, 1)), 2)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drones").fetchone()[0], 1)

    def test_aircraft_change_requires_date_and_rolls_back_whole_file(self):
        self.make_flights()
        text = "AC Nice Name,Serial Unique,Project,manager\nNew aircraft,NEW,Research,Pilot\nDrone,UID,Private,\n"
        response = self.upload("drones", text)
        self.assertEqual(response.status_code, 400, response.json)
        self.assertIn("effective_date", response.json["error"])
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drones").fetchone()[0], 1)
        for project, day in (("Missing", "2010-02-01"), ("Private", "2010-02-30"), ("Private", "01/02/2010")):
            response = self.upload("drones", "name,serial,Project,project_effective_date\n"
                                   f"Drone,UID,{project},{day}\n")
            self.assertEqual(response.status_code, 400, response.json)
        self.assertEqual(self.con.execute("SELECT default_project_id FROM drones").fetchone()[0], 1)
        self.assertEqual(len(self.ns["drone_periods"](self.con, 1)), 1)

    def test_aircraft_blank_or_omitted_columns_preserve_existing_values(self):
        self.make_flights()
        self.con.execute("UPDATE drones SET manager_id=2,inventory_project='Research' WHERE id=1")
        self.con.commit()
        for text in ("name,serial,Project\nDrone,UID,\n", "name,serial\nDrone,UID\n"):
            response = self.upload("drones", text)
            self.assertEqual(response.status_code, 200, response.json)
            row = self.con.execute("SELECT * FROM drones WHERE id=1").fetchone()
            self.assertEqual((row["default_project_id"], row["inventory_project"], row["manager_id"]),
                             (1, "Research", 2))
        self.assertEqual(self.upload("drones", "name,serial,Project,manager\nNew drone,NEW,Private,Pilot\n").status_code, 200)
        new = self.con.execute("SELECT * FROM drones WHERE unique_id='NEW'").fetchone()
        self.assertEqual(new["default_project_id"], 2)

    def test_import_period_preserves_later_history_and_manual_clear(self):
        self.make_flights()
        self.con.execute("UPDATE drone_projects SET end_date='2010-03-31' WHERE drone_id=1")
        self.con.execute("INSERT INTO drone_projects(drone_id,project_id,start_date) VALUES(1,1,'2010-04-01')")
        self.con.commit()
        response = self.client.put("/api/flights/2/project", json={"project_id": None})
        self.assertEqual(response.status_code, 200, response.json)
        self.ns["assign_open_flights"](self.con)
        self.assertIsNone(self.con.execute("SELECT project_id FROM flights WHERE id=2").fetchone()[0])
        self.con.commit()
        response = self.upload("drones", "name,serial,Project,project_effective_date\nDrone,UID,Private,2010-02-01\n")
        self.assertEqual(response.status_code, 200, response.json)
        periods = self.ns["drone_periods"](self.con, 1)
        self.assertEqual([(p["project_id"], p["start_date"], p["end_date"]) for p in periods],
                         [(1, "2010-01-01", "2010-01-31"), (2, "2010-02-01", "2010-03-31"),
                          (1, "2010-04-01", None)])
        self.assertIsNone(self.con.execute("SELECT project_id FROM flights WHERE id=2").fetchone()[0])
        kept = self.ns["snapshot_flight_edits"](self.con, 1)
        self.con.execute("UPDATE flights SET project_id=NULL,project_source=NULL")
        self.ns["assign_log_flights"](self.con, 1, kept)
        self.assertEqual(tuple(self.con.execute("SELECT project_id,project_source FROM flights WHERE id=2").fetchone()),
                         (None, "manual"))

    def test_new_assignments_track_origin_and_keep_manual_choices(self):
        self.make_flights()
        self.con.execute("UPDATE flights SET project_id=NULL,project_source=NULL")
        self.ns["assign_open_flights"](self.con)
        self.assertEqual([tuple(r) for r in self.con.execute(
            "SELECT project_id,project_source FROM flights ORDER BY id")], [(1, "timeline")] * 4)
        self.con.commit()
        response = self.client.put("/api/logbook/records", json={
            "record_keys": ["log:2"], "project_id": 1})
        self.assertEqual(response.status_code, 200, response.json)
        response = self.upload("drones", "name,serial,Project,project_effective_date\nDrone,UID,Private,2010-02-01\n")
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual([tuple(r) for r in self.con.execute(
            "SELECT project_id,project_source FROM flights ORDER BY id")],
            [(1, "timeline"), (1, "manual"), (2, "timeline"), (2, "timeline")])

    def test_permissions_templates_and_legacy_migration(self):
        for kind in ("projects", "drones"):
            response = self.client.get(f"/api/admin/{kind}/template")
            self.assertEqual(response.status_code, 200)
            self.assertIn("Example", response.text)
        self.sign_in(2)
        for kind in ("projects", "drones"):
            self.assertEqual(self.upload(kind, "project,person\nResearch,Pilot\n").status_code, 403)
            self.assertEqual(self.client.get(f"/api/admin/{kind}/template").status_code, 403)
        self.make_flights()
        self.con.execute("ALTER TABLE flights DROP COLUMN project_source")
        self.con.commit()
        with patch.object(db, "connect", return_value=self.con):
            db.init("unused")
            db.init("unused")
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM flights WHERE project_source IS NULL").fetchone()[0], 4)
