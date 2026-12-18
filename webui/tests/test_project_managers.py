import os
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from core import db
from .test_historical import AppTests
from .test_mail import MAIL_ENV


class ProjectManagerTests(AppTests):
    """User 4 manages project 1 (Research); 2 has full, 3 view, 5 add there. Project 2 has no members."""

    def setUp(self):
        super().setUp()
        self.con.execute("INSERT INTO project_members(project_id,user_id,role) VALUES (1,4,'manager')")
        self.con.execute("UPDATE drones SET default_project_id=1 WHERE id=1")
        self.con.execute("INSERT INTO drone_projects(drone_id,project_id,start_date,end_date) VALUES (1,1,NULL,NULL)")
        self.con.execute("INSERT INTO drones(id,name,unique_id,default_project_id,created_at) VALUES (2,'Other','O1',2,'now')")
        self.con.execute("INSERT INTO users(id,username,display_name,is_admin,created_at) VALUES (6,'spare','Spare',0,'now')")
        self.con.commit()

    def member(self, uid, role, project=1):
        return self.client.put(f"/api/projects/{project}/members", json={"user_id": uid, "role": role})

    def role(self, uid, project=1):
        row = self.con.execute("SELECT role FROM project_members WHERE project_id=? AND user_id=?", (project, uid)).fetchone()
        return row[0] if row else None

    def as_key(self, uid):
        user = dict(self.con.execute("SELECT *, 0 AS key_read_only FROM users WHERE id=?", (uid,)).fetchone())
        return patch.dict(self.ns, user_for_key=lambda key: user)

    def test_manager_has_full_rights(self):
        self.sign_in(4)
        project = next(p for p in self.client.get("/api/projects").json if p["id"] == 1)
        self.assertTrue(project["can_add"] and project["can_delete"] and project["can_manage"])
        self.assertTrue(self.client.get("/api/me").json["can_upload"])
        self.sign_in(2)
        self.assertFalse(next(p for p in self.client.get("/api/projects").json if p["id"] == 1)["can_manage"])

    def test_project_list_has_its_operator_and_category(self):
        self.con.execute("UPDATE projects SET category='specific' WHERE id=1")
        self.con.commit()
        self.sign_in(4)
        project = next(p for p in self.client.get("/api/projects").json if p["id"] == 1)
        self.assertEqual((project["category"], project["operator_id"], project["authorisation_id"]), ("specific", None, None))

    def test_project_lists_have_the_newest_log(self):
        self.con.executemany("INSERT INTO logs(name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,start_utc)"
                             " VALUES (?,?,'d','done',?,1,1,?)",
                             [("a", "s1", "2026-03-05T10:00:00Z", "2025-01-02T09:00:00Z"),
                              ("b", "s2", "2026-04-01T10:00:00Z", None)])  # no start time: its upload time counts
        self.con.commit()
        self.sign_in(4)
        mine = {p["id"]: p["last_log_utc"] for p in self.client.get("/api/projects").json}
        self.assertEqual(mine, {1: "2026-04-01T10:00:00Z"})  # only their own projects
        self.sign_in(1)
        listed = {p["id"]: p["last_log_utc"] for p in self.client.get("/api/admin/projects").json["projects"]}
        self.assertEqual((listed[1], listed[2]), ("2026-04-01T10:00:00Z", None))

    def test_description_and_archive(self):
        self.sign_in(1)
        url = "/api/admin/projects/1"
        self.assertEqual(self.client.put(url, json={"description": "x" * 301}).status_code, 400)
        self.assertEqual(self.client.put(url, json={"archived": "yes"}).status_code, 400)
        self.assertEqual(self.client.put(url, json={"description": "  Course flights ", "archived": True}).status_code, 200)
        first = self.con.execute("SELECT archived_at FROM projects WHERE id=1").fetchone()[0]
        self.client.put(url, json={"archived": True})  # archiving again keeps the first time
        self.assertEqual(self.con.execute("SELECT archived_at FROM projects WHERE id=1").fetchone()[0], first)
        p = next(p for p in self.client.get("/api/admin/projects").json["projects"] if p["id"] == 1)
        self.assertEqual((p["description"], p["archived"]), ("Course flights", True))
        # left out of the project pickers, but its own lists and page still show it
        self.assertNotIn(1, [p["id"] for p in self.client.get("/api/historical/options").json["projects"]])
        self.assertTrue(next(p for p in self.client.get("/api/admin/people").json["projects"] if p["id"] == 1)["archived"])
        self.sign_in(4)
        mine = next(p for p in self.client.get("/api/projects").json if p["id"] == 1)
        self.assertEqual((mine["description"], mine["archived"]), ("Course flights", True))
        self.assertEqual(self.client.put(url, json={"archived": False}).status_code, 403)  # administrators only
        self.sign_in(1)
        self.assertEqual(self.client.put(url, json={"archived": False, "description": ""}).status_code, 200)
        self.assertEqual(tuple(self.con.execute("SELECT archived_at, description FROM projects WHERE id=1").fetchone()), (None, None))

    def test_description_and_archive_migration_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "old.db")
            con = sqlite3.connect(path)
            con.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,"
                        " created_at TEXT NOT NULL)")
            con.execute("INSERT INTO projects VALUES (1, 'Old', 'now')")
            con.commit()
            con.close()
            for _ in range(2):
                db.init(path)
            con = sqlite3.connect(path)
            self.assertEqual(con.execute("SELECT name, description, archived_at FROM projects").fetchall(),
                             [("Old", None, None)])
            con.close()

    def test_manager_manages_members_but_not_managers(self):
        self.sign_in(4)
        self.assertEqual(self.member(6, "add").status_code, 200)
        self.assertEqual(self.role(6), "add")
        self.assertEqual(self.member(6, "full").status_code, 200)
        self.assertEqual(self.member(3, "").status_code, 200)
        self.assertIsNone(self.role(3))
        self.assertEqual(self.member(6, "manager").status_code, 403)   # only admins appoint managers
        self.assertEqual(self.role(6), "full")
        self.assertEqual(self.member(4, "view").status_code, 403)      # nor change a manager, also not themselves
        self.assertEqual(self.member(4, "").status_code, 403)
        self.assertEqual(self.role(4), "manager")
        self.assertEqual(self.member(6, "view", project=2).status_code, 403)  # not their project
        self.assertEqual(self.client.put("/api/admin/projects/1", json={"name": "Renamed"}).status_code, 403)
        self.assertEqual(self.client.delete("/api/admin/projects/1").status_code, 403)
        self.sign_in(2)  # full is not manager
        self.assertEqual(self.member(6, "view").status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.member(6, "manager").status_code, 200)
        self.assertEqual(self.role(6), "manager")
        self.assertEqual(self.member(4, "").status_code, 200)
        self.assertIsNone(self.role(4))

    def test_csv_import_accepts_manager(self):
        self.sign_in(1)
        r = self.client.post("/api/admin/projects/import", json={"csv": "project,person,role\nResearch,Spare,manager\n"})
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(self.role(6), "manager")
        r = self.client.post("/api/admin/projects/import", json={"csv": "project,person,role\nResearch,Spare,boss\n"})
        self.assertEqual(r.status_code, 400)

    def request(self, **body):
        return self.client.post("/api/drone-requests", json={"project_id": 1, "name": "Newbie", **body})

    def test_request_approve_and_visibility(self):
        self.sign_in(3)  # view only
        self.assertEqual(self.request().status_code, 403)
        self.sign_in(5)
        self.assertEqual(self.request(project_id=2).status_code, 403)
        self.assertEqual(self.client.get("/api/drones").json["request_projects"], [{"id": 1, "name": "Research"}])
        with patch.dict(os.environ, MAIL_ENV):
            self.con.execute("UPDATE users SET email=lower(username)||'@example.org'")
            r = self.request(comments="for tests")
            self.assertEqual(r.status_code, 201, r.json)
            rid = r.json["id"]
            to = {row[0] for row in self.con.execute("SELECT user_id FROM mail_outbox WHERE kind IN ('requests','admin')")}
            self.assertEqual(to, {1, 4})  # the project's manager and the admin
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drones").fetchone()[0], 2)  # nothing created yet
        mine = self.client.get("/api/drones").json["requests"]
        self.assertEqual([(q["name"], q["can_decide"]) for q in mine], [("Newbie", False)])
        self.assertNotIn("unique_id", mine[0])  # no serial in a request: it is generated at approval
        self.sign_in(2)  # full member, not the requester: does not see it
        self.assertEqual(self.client.get("/api/drones").json["requests"], [])
        self.assertEqual(self.client.post(f"/api/drone-requests/{rid}/approve").status_code, 403)
        self.sign_in(5)
        self.assertEqual(self.client.post(f"/api/drone-requests/{rid}/approve").status_code, 403)
        self.sign_in(4)
        self.assertTrue(self.client.get("/api/drones").json["requests"][0]["can_decide"])
        with patch.dict(os.environ, MAIL_ENV):
            r = self.client.post(f"/api/drone-requests/{rid}/approve")
            self.assertEqual(r.status_code, 200, r.json)
            self.assertIn("approved", self.con.execute("SELECT subject FROM mail_outbox WHERE user_id=5"
                                                       " ORDER BY id DESC").fetchone()[0])
        drone = self.con.execute("SELECT * FROM drones WHERE id=?", (r.json["id"],)).fetchone()
        self.assertEqual((drone["name"], drone["unique_id"], drone["default_project_id"], drone["manager_id"],
                          drone["comments"]), ("Newbie", "TUD00401", 1, 5, "for tests"))
        self.assertEqual(r.json["unique_id"], "TUD00401")
        self.assertEqual(self.con.execute("SELECT project_id FROM drone_projects WHERE drone_id=?",
                                          (drone["id"],)).fetchone()[0], 1)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drone_requests").fetchone()[0], 0)

    def test_pending_request_reserves_nothing_and_clash_fails_at_approval(self):
        self.sign_in(5)
        rid = self.request(name="Shared").json["id"]
        second = self.request(name="Shared")  # a second request with the same name is fine
        self.assertEqual(second.status_code, 201)
        self.sign_in(1)
        added = self.client.post("/api/admin/drones", json={"name": "Shared", "manager_id": 1})
        self.assertEqual(added.status_code, 200, added.json)  # the pending request did not hold the name
        self.assertEqual(self.ns["drone_name_map"](self.con)[1].get("shared"), added.json["id"])
        r = self.client.post(f"/api/drone-requests/{rid}/approve")
        self.assertEqual(r.status_code, 409)
        self.assertIn("Cannot approve", r.json["error"])
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drone_requests").fetchone()[0], 2)  # kept
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drones WHERE name='Shared'").fetchone()[0], 1)

    def test_reject_mails_reason_and_requester_can_withdraw(self):
        self.sign_in(5)
        first = self.request().json["id"]
        second = self.request(name="Second").json["id"]
        self.sign_in(2)
        self.assertEqual(self.client.delete(f"/api/drone-requests/{first}").status_code, 403)
        self.sign_in(4)
        with patch.dict(os.environ, MAIL_ENV):
            self.con.execute("UPDATE users SET email=lower(username)||'@example.org'")
            self.assertEqual(self.client.delete(f"/api/drone-requests/{first}", json={"reason": "Use Drone"}).status_code, 200)
            subject, body = self.con.execute("SELECT subject, body FROM mail_outbox WHERE user_id=5").fetchone()
        self.assertIn("rejected", subject)
        self.assertIn("Reason: Use Drone", body)
        self.sign_in(5)
        self.assertEqual(self.client.delete(f"/api/drone-requests/{second}").status_code, 200)  # withdraw
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drone_requests").fetchone()[0], 0)

    def test_api_keys_cannot_request_or_decide(self):
        self.sign_in(5)
        rid = self.request().json["id"]
        for uid, call in ((5, lambda: self.client.post("/api/drone-requests", json={"project_id": 1, "name": "K"},
                                                       headers={"Authorization": "Bearer test"})),
                          (4, lambda: self.client.post(f"/api/drone-requests/{rid}/approve",
                                                       headers={"Authorization": "Bearer test"})),
                          (1, lambda: self.client.delete(f"/api/drone-requests/{rid}",
                                                         headers={"Authorization": "Bearer test"}))):
            with self.as_key(uid):
                self.assertEqual(call().status_code, 403)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drone_requests").fetchone()[0], 1)

    def test_manager_edits_details_but_not_timeline(self):
        self.sign_in(4)
        fleet = {d["id"]: d for d in self.client.get("/api/drones").json["drones"]}
        self.assertTrue(fleet[1]["can_edit"])
        r = self.client.put("/api/drones/1", json={"status": "Maintenance", "comments": "Prop", "manager_id": 2})
        self.assertEqual(r.status_code, 200, r.json)
        row = self.con.execute("SELECT status, comments, manager_id FROM drones WHERE id=1").fetchone()
        self.assertEqual(tuple(row), ("Maintenance", "Prop", 2))
        drone = next(d for d in self.client.get("/api/drones").json["drones"] if d["id"] == 1)
        self.assertEqual((drone["manager"], drone["manager_id"]), ("Pilot", 2))
        self.assertEqual(self.client.put("/api/drones/1", json={"name": "Renamed"}).status_code, 403)
        self.assertEqual(self.client.put("/api/drones/2", json={"status": "Ready"}).status_code, 403)  # not their project
        self.assertEqual(self.client.put("/api/admin/drones/1/projects", json={"periods": []}).status_code, 403)
        self.assertEqual(self.client.delete("/api/admin/drones/1").status_code, 403)
        self.assertEqual(self.client.post("/api/admin/drones", json={"name": "X", "manager_id": 4}).status_code, 403)
        self.sign_in(2)  # full member: no edits, except as the linked manager
        self.assertEqual(self.client.put("/api/drones/1", json={"comments": "Mine now"}).status_code, 200)
        self.sign_in(3)
        self.assertEqual(self.client.put("/api/drones/1", json={"comments": "No"}).status_code, 403)
        self.assertFalse(self.client.get("/api/drones").json["drones"][0]["can_edit"])

    def test_manager_sets_3d_model(self):
        self.sign_in(4)
        self.assertEqual(self.client.put("/api/drones/1", json={"model_3d": "plane"}).status_code, 200)
        drone = next(d for d in self.client.get("/api/drones").json["drones"] if d["id"] == 1)
        self.assertEqual(drone["model_3d"], "plane")
        self.assertEqual(self.client.put("/api/drones/1", json={"model_3d": "helicopter"}).status_code, 400)
        self.assertEqual(self.client.put("/api/drones/1", json={"model_3d": ""}).status_code, 200)  # back to auto
        self.assertIsNone(self.con.execute("SELECT model_3d FROM drones WHERE id=1").fetchone()[0])
        self.sign_in(3)
        self.assertEqual(self.client.put("/api/drones/1", json={"model_3d": "quad"}).status_code, 403)

    def test_manager_uploads_3d_model(self):
        import io
        stl = b"\0" * 80 + (1).to_bytes(4, "little") + b"\0" * 50  # binary STL with one triangle
        upload = lambda data, name, axes="+x,+z": self.client.post(  # noqa: E731
            "/api/drones/1/model", data={"file": (io.BytesIO(data), name), "axes": axes},
            content_type="multipart/form-data")
        self.sign_in(3)
        self.assertEqual(upload(stl, "wing.stl").status_code, 403)
        self.sign_in(4)
        self.assertEqual(upload(b"not a model", "wing.stl").status_code, 400)
        self.assertEqual(upload(stl, "wing.step").status_code, 400)
        self.assertEqual(upload(stl, "wing.stl", "+x,-x").status_code, 400)
        self.assertEqual(upload(stl, "wing.stl").status_code, 200)
        drone = next(d for d in self.client.get("/api/drones").json["drones"] if d["id"] == 1)
        self.assertEqual((drone["model_3d"], drone["model"]["format"], drone["model"]["axes"], drone["model"]["name"]),
                         ("custom", "stl", "+x,+z", "wing.stl"))
        with self.client.get(drone["model"]["url"]) as response:
            self.assertEqual(response.data, stl)
        self.assertEqual(self.client.put("/api/drones/1", json={"model_axes": "-y,+z"}).status_code, 200)
        self.assertEqual(self.client.put("/api/drones/1", json={"model_axes": "+z,+z"}).status_code, 400)
        self.assertEqual(self.client.put("/api/drones/1", json={"model_3d": "plane"}).status_code, 200)
        self.assertEqual(self.client.put("/api/drones/1", json={"model_3d": "custom"}).status_code, 200)
        glb = b"glTF" + b"\0" * 20
        self.assertEqual(upload(glb, "quad.glb", "+z,+y").status_code, 200)  # replaces it: the STL goes
        rel = self.con.execute("SELECT model_file FROM drones WHERE id=1").fetchone()[0]
        self.assertEqual(sorted(p.name for p in (self.ns["STORAGE_DIR"] / "models").iterdir()), [rel.split("/")[1]])
        self.assertEqual(self.client.delete("/api/drones/1/model").status_code, 200)
        self.assertEqual(tuple(self.con.execute("SELECT model_3d, model_file FROM drones WHERE id=1").fetchone()), (None, None))
        self.assertFalse((self.ns["STORAGE_DIR"] / rel).exists())
        self.assertEqual(self.client.put("/api/drones/1", json={"model_3d": "custom"}).status_code, 400)  # none uploaded

    def test_model_parts_and_part_files(self):
        import io
        import json
        stl = b"\0" * 80 + (1).to_bytes(4, "little") + b"\0" * 50
        prop = b"\0" * 80 + (2).to_bytes(4, "little") + b"\0" * 100
        self.sign_in(4)
        post = lambda data: self.client.post("/api/drones/1/model", data=data, content_type="multipart/form-data")  # noqa: E731
        tilt = {"node": "aileron_left", "actuator": "AILERON_LEFT", "motion": "tilt", "axis": "local+x", "min": 1100,
                "neutral": 1500, "max": 1900, "angle_min": -25, "angle_max": 25}
        self.assertEqual(post({"parts": json.dumps([tilt])}).status_code, 400)  # no model yet
        spin = {"upload": "p1", "actuator": "MOTOR", "motion": "spin", "axis": "+z", "pivot": [0, 0, 1], "min": 0, "max": 9600}
        response = post({"file": (io.BytesIO(stl), "plane.stl"), "parts": json.dumps([tilt, spin]),
                         "part:p1": (io.BytesIO(prop), "prop.stl")})
        self.assertEqual(response.status_code, 200, response.json)
        model = response.json["model"]
        self.assertEqual([p.get("node") or p["file_name"] for p in model["parts"]], ["aileron_left", "prop.stl"])
        with self.client.get(model["parts"][1]["url"]) as part:
            self.assertEqual(part.data, prop)
        self.assertEqual(self.client.get("/api/drones/1/model/" + "0" * 64 + ".stl").status_code, 404)  # not its file
        bad = {**tilt, "axis": "sideways"}
        self.assertEqual(post({"parts": json.dumps([bad])}).status_code, 400)
        self.assertEqual(post({"parts": json.dumps([{**tilt, "min": "a"}])}).status_code, 400)
        self.assertEqual(post({"parts": json.dumps([{"upload": "nope", "actuator": "X"}])}).status_code, 400)
        flap = {**tilt, "node": "flap", "on": 0, "curve": [[1900, 40], [1100, -20], [1500, 0]]}
        response = post({"parts": json.dumps([tilt, flap])})  # attached to the aileron, its curve sorted by value
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(response.json["model"]["parts"][1]["on"], 0)
        self.assertEqual(response.json["model"]["parts"][1]["curve"], [[1100, -20], [1500, 0], [1900, 40]])
        for parts in ([{**tilt, "on": 0}], [{**tilt, "on": 1}, {**tilt, "on": 0}], [{**tilt, "on": 5}],
                      [{**tilt, "curve": [[1, 2]]}], [{**tilt, "curve": [[1, 2], [1, 3]]}], [{**tilt, "curve": [[1, "a"], [2, 3]]}]):
            with self.subTest(parts=parts):  # itself, a circle, missing, too few points, a value twice, not a number
                self.assertEqual(post({"parts": json.dumps(parts)}).status_code, 400)
        self.assertEqual(post({"parts": json.dumps([tilt, spin]), "part:p1": (io.BytesIO(prop), "prop.stl")}).status_code, 200)
        files = lambda: sorted(p.name for p in (self.ns["STORAGE_DIR"] / "models").iterdir())  # noqa: E731
        self.assertEqual(len(files()), 2)
        self.assertEqual(post({"parts": json.dumps([tilt])}).status_code, 200)  # the part file is no longer used
        self.assertEqual(len(files()), 1)
        log = self.con.execute("INSERT INTO logs(name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,start_utc)"
                               " VALUES ('a','s9','d','done','2026-01-01T00:00:00Z',1,1,'2026-01-01T00:00:00Z')").lastrowid
        airframe = ('<servos><servo name="AILERON_LEFT" no="1" min="1100" neutral="1500" max="1900"/>'
                    '<servo name="MOTOR" min="1000" neutral="1000" max="2000"/></servos>')
        self.con.execute("INSERT INTO aircraft(log_id, drone_id, config_gz) VALUES (?, 1, ?)",
                         (log, db.pack({"xml": {"airframe": airframe}})))
        self.con.commit()
        servos = self.client.get("/api/drones/1/actuators").json["servos"]
        self.assertEqual(servos, [{"name": "AILERON_LEFT", "min": 1100, "neutral": 1500, "max": 1900},
                                  {"name": "MOTOR", "min": 1000, "neutral": 1000, "max": 2000}])
        self.sign_in(3)
        self.assertEqual(self.client.get("/api/drones/1/actuators").status_code, 403)
        self.sign_in(4)
        self.assertEqual(self.client.delete("/api/drones/1/model").status_code, 200)
        self.assertEqual(files(), [])

    def test_manager_is_always_a_person(self):
        self.sign_in(1)
        self.assertEqual(self.client.put("/api/drones/1", json={"comments": "no manager yet"}).status_code, 200)
        self.assertEqual(self.client.put("/api/drones/1", json={"manager": "pilot"}).status_code, 200)
        drone = next(d for d in self.client.get("/api/drones").json["drones"] if d["id"] == 1)
        self.assertEqual((drone["manager"], drone["manager_id"]), ("Pilot", 2))
        for body in ({"manager": "Somebody Else"}, {"manager": ""}, {"manager_id": None}, {"manager_id": 999}):
            with self.subTest(body=body):  # no free text, no clearing, no unknown account
                self.assertEqual(self.client.put("/api/drones/1", json=body).status_code, 400)
        self.assertEqual(self.con.execute("SELECT manager_id FROM drones WHERE id=1").fetchone()[0], 2)
        self.assertEqual(self.client.put("/api/drones/1", json={"manager_id": 5}).status_code, 200)  # another person
        self.con.execute("DELETE FROM users WHERE id=6")
        self.con.execute("UPDATE users SET display_name='Pilot' WHERE id=3")
        self.con.commit()
        for body in ({}, {"manager": "Pilot"}, {"manager": "Nobody"}):  # none, two accounts, no account
            with self.subTest(body=body):
                r = self.client.post("/api/admin/drones", json={"name": "Fresh", **body})
                self.assertEqual(r.status_code, 400, r.json)
        r = self.client.post("/api/admin/drones", json={"name": "Fresh", "manager": "pic"})
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(self.con.execute("SELECT manager_id FROM drones WHERE id=?", (r.json["id"],)).fetchone()[0], 2)

    def test_fleet_csv_links_manager_and_rejects_unknown_names(self):
        self.sign_in(1)
        for csv, error in (("AC Nice Name,Serial Unique,Manager (Post Holder)\nLinked,L-1,viewer\nLoose,L-2,Nobody Known\n",
                            "Row 3: manager 'Nobody Known'"),
                           ("AC Nice Name,Serial Unique\nLinked,L-1\n", "Row 2: a new aircraft needs a Manager")):
            with self.subTest(csv=csv):
                r = self.client.post("/api/admin/drones/import", json={"csv": csv})
                self.assertEqual(r.status_code, 400, r.json)
                self.assertIn(error, r.json["error"])
                self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drones").fetchone()[0], 2)  # file rejected
        csv = "AC Nice Name,Serial Unique,Manager (Post Holder)\nLinked,L-1,viewer\nDrone,UID,\n"
        r = self.client.post("/api/admin/drones/import", json={"csv": csv})  # an existing aircraft may stay without
        self.assertEqual(r.status_code, 200, r.json)
        rows = dict(self.con.execute("SELECT name, manager_id FROM drones WHERE name IN ('Linked','Drone')").fetchall())
        self.assertEqual(rows, {"Linked": 3, "Drone": None})


class ManagerLinkMigrationTests(unittest.TestCase):
    def test_matching_manager_text_is_linked_and_the_rest_dropped(self):
        path = os.path.join(tempfile.mkdtemp(), "old.db")
        db.init(path)
        con = sqlite3.connect(path)  # a database from before: drones without manager_id
        con.executescript(
            "PRAGMA foreign_keys=OFF; DROP TABLE drones;"
            "CREATE TABLE drones (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,"
            " unique_id TEXT NOT NULL UNIQUE COLLATE NOCASE, default_project_id INTEGER, manager TEXT,"
            " current_user TEXT, status TEXT, bought_on TEXT, inventory_project TEXT, comments TEXT,"
            " created_at TEXT NOT NULL);"
            "INSERT INTO users(id,username,display_name,created_at) VALUES (1,'jdoe','Jane Doe','now'),"
            " (2,'twin1','Twin','now'), (3,'twin2','Twin','now'), (4,'gone','Gone','now');"
            "UPDATE users SET is_active=0 WHERE id=4;"
            "INSERT INTO drones(id,name,unique_id,manager,created_at) VALUES (1,'A','1','jane doe','now'),"
            " (2,'B','2','JDOE','now'), (3,'C','3','Twin','now'), (4,'D','4','Stranger','now'), (5,'E','5',NULL,'now'),"
            " (6,'F','6','Gone','now');")
        con.close()
        for _ in range(2):  # idempotent
            db.init(path)
        con = sqlite3.connect(path)
        self.assertEqual(con.execute("SELECT id, manager_id FROM drones ORDER BY id").fetchall(),
                         [(1, 1), (2, 1), (3, None), (4, None), (5, None), (6, None)])
        self.assertNotIn("manager", {r[1] for r in con.execute("PRAGMA table_info(drones)")})  # the text column goes
        self.assertEqual(con.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        con.execute("PRAGMA foreign_keys=ON")
        con.execute("DELETE FROM users WHERE id=1")  # a deleted account leaves the aircraft without a manager
        self.assertIsNone(con.execute("SELECT manager_id FROM drones WHERE id=1").fetchone()[0])
        self.assertIn("drone_requests", {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")})
        con.close()


if __name__ == "__main__":
    unittest.main()
