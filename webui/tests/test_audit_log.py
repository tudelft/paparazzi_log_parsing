import os
import sqlite3
from unittest.mock import patch

from .test_historical import AppTests


class AuditLogTests(AppTests):
    """Audit log: changes with administrator rights are recorded once, with before → after, in one list."""

    def audit(self, **args):
        r = self.client.get("/api/admin/audit", query_string={"period": "all", **args})
        self.assertEqual(r.status_code, 200, r.json)
        return r.json

    def rows(self):
        return [dict(r) for r in self.con.execute("SELECT * FROM admin_audit ORDER BY id")]

    def test_an_aircraft_status_change_is_recorded_with_before_and_after(self):
        self.sign_in(1)
        self.assertEqual(self.client.put("/api/drones/1", json={"status": "Discard"}).status_code, 200)
        [row] = self.rows()
        self.assertEqual((row["actor_name"], row["method"], row["area"], row["target_kind"], row["target_id"],
                          row["target_label"]), ("Admin", "PUT", "aircraft", "aircraft", 1, "Drone"))
        entry = self.audit(area="aircraft")["entries"][0]
        self.assertEqual(entry["changes"]["status"], [None, "Discard"])
        self.assertEqual(entry["fields"], {"status": "Discard"})

    def test_project_roles_admin_rights_and_secrets(self):
        self.sign_in(1)
        self.assertEqual(self.client.put("/api/admin/projects/1/members", json={"user_id": 3, "role": "full"})
                         .status_code, 200)
        self.assertEqual(self.client.put("/api/admin/users/4/admin", json={"is_admin": True}).status_code, 200)
        admin, members = self.audit()["entries"]
        self.assertEqual(members["changes"], {"members: Viewer": ["view", "full"]})
        self.assertEqual((admin["area"], admin["target"], admin["changes"]["is_admin"]), ("people", "Outsider", [0, 1]))
        self.assertEqual(self.ns["audit"].redact({"password": "x", "new_token": "y", "name": "n"}),
                         {"password": "•••", "new_token": "•••", "name": "n"})

    def test_ordinary_work_and_refused_changes_are_not_recorded(self):
        self.sign_in(2)  # not an admin: a project member's work is not an admin change
        self.assertEqual(self.create().status_code, 201)
        self.assertEqual(self.client.put("/api/drones/1", json={"status": "Discard"}).status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.client.put("/api/drones/1", json={"status": "Nope"}).status_code, 400)
        self.assertEqual(self.rows(), [])
        self.sign_in(2)
        self.assertEqual(self.client.get("/api/admin/audit").status_code, 403)

    def test_changes_while_viewing_as_someone_name_both(self):
        self.sign_in(1)
        with patch.dict(os.environ, LOGDB_VIEW_AS="1"):
            self.assertEqual(self.client.post("/api/view-as/2").status_code, 200)
            self.assertEqual(self.create().status_code, 201)
        [row] = self.rows()
        self.assertEqual((row["actor_name"], row["as_user_name"]), ("Admin", "Pilot"))

    def test_deletions_and_qualification_events_are_in_the_same_list_once(self):
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (7,'Spare','S7','now')")
        self.con.execute("INSERT INTO qualification_audit(subject_id,actor_id,action,details_json,created_at)"
                         " VALUES (2,1,'approved','{\"category\": \"A2\"}','2099-01-01T00:00:00Z')")
        self.con.commit()
        self.sign_in(1)
        self.assertEqual(self.client.delete("/api/admin/drones/7", json={"reason": "duplicate"}).status_code, 200)
        self.assertEqual(self.rows(), [])  # in deleted_records, with the reason and a copy
        d = self.audit()
        self.assertEqual([(e["source"], e["action"]) for e in d["entries"]],
                         [("qualification", "Approved"), ("deleted", "Deleted aircraft")])
        self.assertEqual([e["source"] for e in self.audit(area="deletions")["entries"]], ["deleted"])
        self.assertEqual([e["source"] for e in self.audit(area="qualifications", person=2)["entries"]],
                         ["qualification"])
        self.assertEqual(self.audit(q="duplicate")["total"], 1)
        self.assertEqual(self.client.get("/api/admin/audit?area=nope").status_code, 400)

    def test_the_audit_log_cannot_be_changed(self):
        self.sign_in(1)
        self.client.put("/api/drones/1", json={"status": "Discard"})
        with self.assertRaises(sqlite3.DatabaseError):
            self.con.execute("UPDATE admin_audit SET actor_name='x'")
        with self.assertRaises(sqlite3.DatabaseError):
            self.con.execute("DELETE FROM admin_audit")
