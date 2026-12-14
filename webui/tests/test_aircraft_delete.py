import json
import sqlite3
import unittest

from core import db
from .test_historical import AppTests


class AircraftDeleteTests(AppTests):
    """Admins discard aircraft (status Discard); only one that never flew is deleted, and a copy is kept."""

    def add_drone(self):
        self.con.execute("INSERT INTO drones(id,name,unique_id,status,created_at) VALUES (7,'CargoUAS-1','TUD00493',"
                         "'Ready','now')")
        self.con.execute("INSERT INTO drone_aliases(drone_id,alias) VALUES (7,'cargo1')")
        self.con.execute("INSERT INTO drone_boards(mcu_uid,drone_id,source,created_at) VALUES ('AB12',7,'manual','now')")
        self.con.execute("INSERT INTO drone_projects(drone_id,project_id) VALUES (7,1)")
        self.con.commit()

    def test_an_aircraft_with_logs_or_records_is_discarded_not_deleted(self):
        self.add_drone()
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,log_type)"
                         " VALUES(1,'a.data','s','a.gz','done','now',2,'gcs')")
        self.con.execute("INSERT INTO aircraft(id,log_id,name,ac_id,drone_id) VALUES(1,1,'cargo1',5,7)")
        self.con.commit()
        self.sign_in(1)
        r = self.client.delete("/api/admin/drones/7")
        self.assertEqual(r.status_code, 409)
        self.assertIn("discard it instead", r.json["error"])
        self.assertEqual(r.json["logs"], 1)
        self.assertIsNotNone(self.con.execute("SELECT 1 FROM drones WHERE id=7").fetchone())
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM deleted_records").fetchone()[0], 0)
        self.assertEqual(self.client.put("/api/drones/7", json={"status": "Discard"}).status_code, 200)
        self.assertEqual(self.con.execute("SELECT status FROM drones WHERE id=7").fetchone()[0], "Discard")
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE id=1").fetchone()[0], 7)

    def test_a_paper_record_also_blocks_deleting(self):
        self.assertEqual(self.create().status_code, 201)
        self.sign_in(1)
        self.assertEqual(self.client.delete("/api/admin/drones/1").json["records"], 1)

    def test_deleting_an_unflown_aircraft_keeps_a_copy(self):
        self.add_drone()
        self.sign_in(2)
        self.assertEqual(self.client.delete("/api/admin/drones/7").status_code, 403)
        self.sign_in(1)
        r = self.client.delete("/api/admin/drones/7", json={"reason": "Duplicate of CargoUAS-2 (CSV import)"})
        self.assertEqual(r.status_code, 200, r.json)
        self.assertIsNone(self.con.execute("SELECT 1 FROM drones WHERE id=7").fetchone())
        records = self.client.get("/api/admin/deleted-records").json["records"]
        self.assertEqual(len(records), 1)
        rec = records[0]
        self.assertEqual((rec["kind"], rec["record_id"], rec["label"], rec["deleted_by_name"], rec["reason"]),
                         ("aircraft", 7, "Aircraft CargoUAS-1 (TUD00493)", "Admin",
                          "Duplicate of CargoUAS-2 (CSV import)"))
        snap = rec["snapshot"]
        self.assertEqual((snap["drone"]["name"], snap["drone"]["status"]), ("CargoUAS-1", "Ready"))
        self.assertEqual([a["alias"] for a in snap["aliases"]], ["cargo1"])
        self.assertEqual([b["mcu_uid"] for b in snap["boards"]], ["AB12"])
        self.assertEqual([p["project_id"] for p in snap["projects"]], [1])
        # without a reason the default one is kept
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (8,'Spare','S8','now')")
        self.con.commit()
        self.assertEqual(self.client.delete("/api/admin/drones/8").status_code, 200)
        self.assertEqual(self.con.execute("SELECT reason FROM deleted_records WHERE record_id=8").fetchone()[0],
                         "Aircraft deleted (no flights)")
        with self.assertRaises(sqlite3.DatabaseError):  # the record cannot be removed
            self.con.execute("DELETE FROM deleted_records")

    def test_discarded_aircraft_are_not_offered_for_paper_records_but_kept_in_the_catalog(self):
        self.con.execute("INSERT INTO drones(id,name,unique_id,status,created_at) VALUES (9,'Old','S9','Discard','now')")
        self.con.commit()
        aircraft = {a["id"]: a["status"] for a in self.client.get("/api/historical/options").json["aircraft"]}
        self.assertEqual(aircraft[9], "Discard")  # the page leaves it out unless the record has it


class DeletedRecordsKindMigrationTests(unittest.TestCase):
    def test_older_databases_accept_aircraft(self):
        con = sqlite3.connect(":memory:")
        con.executescript(db.SCHEMA.replace("CHECK(kind IN ('log','paper','aircraft'))", "CHECK(kind IN ('log','paper'))"))
        con.execute("INSERT INTO deleted_records(kind,record_id,label,snapshot_json,reason,deleted_by_name,deleted_at)"
                    " VALUES ('log',1,'l','{}','r','a','now')")
        con.commit()
        db.widen_check(con, "deleted_records", "CHECK(kind IN ('log','paper'))",
                       "CHECK(kind IN ('log','paper','aircraft'))")
        con.execute("INSERT INTO deleted_records(kind,record_id,label,snapshot_json,reason,deleted_by_name,deleted_at)"
                    " VALUES ('aircraft',2,'a',?,'r','a','now')", (json.dumps({}),))
        self.assertEqual(con.execute("SELECT COUNT(*) FROM deleted_records").fetchone()[0], 2)
        with self.assertRaises(sqlite3.IntegrityError):
            con.execute("INSERT INTO deleted_records(kind,record_id,label,snapshot_json,reason,deleted_by_name,"
                        "deleted_at) VALUES ('other',3,'a','{}','r','a','now')")


if __name__ == "__main__":
    unittest.main()
