import io
import json
import os
import sqlite3
import tempfile
from datetime import date
from pathlib import Path

from core import db
from fleet import configuration
from fleet import software
from fleet import technical_log
from .test_historical import AppTests

TODAY = date.today().isoformat()


class TechnicalLogCase(AppTests):
    def setUp(self):
        super().setUp()
        self.con.execute("UPDATE drones SET default_project_id=1, status='Ready'")
        self.con.commit()

    def add_flight(self, flight_id=1, day="2026-10-01", airframe="Quad", plan="Field", time="10:00:10",
                   version='60400 "v6.4-1-gabc1234"', project=1):
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,log_type,"
                         "project_id,start_utc) VALUES (?,?,?,'a.gz','done','now',2,'gcs',?,?)",
                         (flight_id, f"{flight_id}.data", f"s{flight_id}", project, f"{day}T10:00:00Z"))
        self.con.execute("INSERT INTO aircraft(id,log_id,name,ac_id,drone_id,autopilot_versions,airframe_name,"
                         "flight_plan_name) VALUES (?,?,'Drone',5,1,?,?,?)",
                         (flight_id, flight_id, json.dumps([version]), airframe, plan))
        self.con.execute("INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_time_s,takeoff_utc,project_id,"
                         "landed,has_gps_position) VALUES (?,?,1,600,10,?,?,1,0)",
                         (flight_id, flight_id, f"{day}T{time}Z", project))
        self.con.commit()

    def add(self, **fields):
        data = {"date": TODAY, "text": "Motor 2 vibrates", **fields}
        return self.client.post("/api/drones/1/technical-log", data=data,
                                content_type="multipart/form-data")

    def log(self):
        return self.client.get("/api/drones/1/technical-log").json

    def status(self):
        return self.con.execute("SELECT status FROM drones WHERE id=1").fetchone()[0]


class TechnicalLogTests(TechnicalLogCase):
    def test_a_grounding_issue_sets_maintenance_until_an_entry_resolves_it(self):
        issue = self.add(is_issue="1", grounds="1")
        self.assertEqual(issue.status_code, 201)
        self.assertEqual(self.status(), "Maintenance")
        self.assertEqual((self.log()["open_issues"], self.log()["grounded"]), (1, True))
        self.sign_in(1)
        ready = self.client.put("/api/admin/drones/1", json={"status": "Ready"})
        self.assertEqual(ready.status_code, 409)
        self.assertIn("resolve it first", ready.json["error"])
        done = self.add(text="Motor replaced", resolves_id=issue.json["id"], release="1")
        self.assertEqual(done.status_code, 201)
        self.assertEqual(self.status(), "Ready")
        entries = self.log()["entries"]
        self.assertEqual(entries[1]["resolved_by"], done.json["id"])
        self.assertFalse(entries[1]["is_open"])
        self.assertEqual(self.add(text="Again", resolves_id=issue.json["id"]).status_code, 409)

    def test_the_status_stays_when_another_issue_grounds_it_or_the_user_may_not_change_it(self):
        first, second = self.add(is_issue="1", grounds="1"), self.add(text="Crack", is_issue="1", grounds="1")
        self.sign_in(1)
        self.add(text="Fixed", resolves_id=first.json["id"], release="1")
        self.assertEqual(self.status(), "Maintenance")
        self.sign_in(2)
        self.add(text="Fixed", resolves_id=second.json["id"], release="1")
        self.assertEqual(self.status(), "Maintenance")
        self.assertFalse(self.log()["grounded"])

    def test_a_status_change_writes_an_entry(self):
        self.sign_in(1)
        self.assertEqual(self.client.put("/api/admin/drones/1", json={"status": "Development"}).status_code, 200)
        self.client.put("/api/admin/drones/1", json={"comments": "No entry for this"})
        entries = self.log()["entries"]
        self.assertEqual([(e["status_from"], e["status_to"], e["automatic"]) for e in entries],
                         [("Ready", "Development", True)])

    def test_who_may_read_and_write(self):
        self.sign_in(3)  # view only
        self.assertEqual(self.client.get("/api/drones/1/technical-log").status_code, 200)
        self.assertFalse(self.log()["can_add"])
        self.assertEqual(self.add().status_code, 403)
        self.sign_in(4)  # not in the project
        for part in ("technical-log", "configuration", "documents"):
            self.assertEqual(self.client.get(f"/api/drones/1/{part}").status_code, 404)
        self.assertEqual(self.add().status_code, 404)
        self.sign_in(5)
        entry = self.add().json["id"]
        self.sign_in(2)
        edit = self.client.put(f"/api/technical-log/{entry}", data={"date": TODAY, "text": "x"})
        self.assertEqual(edit.status_code, 403)

    def test_an_entry_is_kept_and_deleted_only_with_a_reason(self):
        entry = self.add().json["id"]
        self.assertEqual(self.client.delete(f"/api/technical-log/{entry}").status_code, 409)
        self.sign_in(1)
        self.assertEqual(self.client.delete(f"/api/technical-log/{entry}").status_code, 400)
        self.assertEqual(self.client.delete("/api/admin/drones/1").status_code, 409)
        r = self.client.delete(f"/api/technical-log/{entry}", json={"reason": "Wrong aircraft"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(tuple(self.con.execute("SELECT kind, reason FROM deleted_records").fetchone()),
                         ("technical_log", "Wrong aircraft"))
        self.sign_in(2)
        old = self.add(date="2015-01-01").json["id"]
        self.assertEqual(self.client.delete(f"/api/technical-log/{old}").status_code, 200)

    def test_files_are_kept_with_the_entry_and_removed_with_it(self):
        entry = self.add(files=[(io.BytesIO(b"photo"), "motor.jpg"), (io.BytesIO(b"<svg>"), "x.svg")]).json["id"]
        photo, drawing = self.log()["entries"][0]["files"]
        with self.client.get(photo["view"]) as r:
            self.assertEqual((r.data, r.mimetype), (b"photo", "image/jpeg"))
        self.assertIsNone(drawing["view"])
        folder = Path(self.ns["STORAGE_DIR"]) / "aircraft-files"
        data = {"date": TODAY, "text": "y", "remove_file": photo["id"]}
        r = self.client.put(f"/api/technical-log/{entry}", data=data)
        self.assertEqual(r.status_code, 200)
        self.assertEqual([f["filename"] for f in self.log()["entries"][0]["files"]], ["x.svg"])
        self.assertEqual(len(list(folder.iterdir())), 1)
        self.sign_in(4)
        self.assertEqual(self.client.get(drawing["download"]).status_code, 404)
        self.sign_in(1)
        self.client.delete(f"/api/technical-log/{entry}", json={"reason": "Clean up"})
        self.assertEqual(list(folder.iterdir()), [])

    def test_a_failed_entry_leaves_no_file(self):
        r = self.add(resolves_id="99", files=[(io.BytesIO(b"photo"), "motor.jpg")])
        self.assertEqual(r.status_code, 400)
        folder = Path(self.ns["STORAGE_DIR"]) / "aircraft-files"
        self.assertEqual(list(folder.iterdir()), [])

    def test_the_flight_shows_its_entries_and_a_reparse_keeps_them(self):
        self.add_flight()
        self.assertEqual(self.add(flight_id="77").status_code, 400)
        self.assertEqual(self.add(flight_id="1").status_code, 201)
        kept = technical_log.snapshot(self.con, 1)
        self.con.execute("DELETE FROM aircraft WHERE log_id=1")
        self.assertIsNone(self.con.execute("SELECT flight_id FROM technical_log").fetchone()[0])
        self.con.execute("INSERT INTO aircraft(id,log_id,name,ac_id,drone_id) VALUES (9,1,'Drone',5,1)")
        self.con.execute("INSERT INTO flights(id,aircraft_id,idx,takeoff_time_s) VALUES (40,9,1,10)")
        technical_log.restore(self.con, 1, kept)
        self.assertEqual(self.con.execute("SELECT flight_id FROM technical_log").fetchone()[0], 40)


class ConfigurationTests(TechnicalLogCase):
    def change(self, value, day, **fields):
        body = {"part": "Motors", "value": value, "fitted_on": day, **fields}
        return self.client.post("/api/drones/1/parts", json=body)

    def configuration(self):
        return self.client.get("/api/drones/1/configuration").json

    def test_parts_have_a_history_with_the_flights_on_each(self):
        self.add_flight(1, "2026-10-01")
        self.add_flight(2, "2026-10-05")
        self.assertEqual(self.change("MN3108", None).status_code, 201)
        self.assertEqual(self.change("MN4006", None).status_code, 400)
        self.assertEqual(self.change("MN4006", "2026-10-05", log=True, note="Bearing worn").status_code, 201)
        (motors,) = self.configuration()["hardware"]
        self.assertEqual([(h["value"], h["since"], h["until"], h["flights"]) for h in motors["history"]],
                         [("MN4006", "2026-10-05", None, 1), ("MN3108", None, "2026-10-05", 1)])
        self.assertEqual(self.log()["entries"][0]["text"], "Motors: MN3108 replaced by MN4006. Bearing worn")
        entry = dict(drone_id=1, takeoff_utc="2026-10-01T10:00:10Z", sources=[{"flight_id": 1}])
        flown = configuration.of_flight(self.con, entry)
        self.assertEqual(flown["hardware"], [{"part": "Motors", "value": "MN3108", "amount": 1, "arrangement": ""}])
        self.assertEqual({s["item"]: s["value"] for s in flown["software"]},
                         {"Airframe": "Quad", "Autopilot version": "v6.4-1-gabc1234", "Flight plan": "Field"})

    def test_a_part_has_an_amount(self):
        self.change("MN3108", "2026-01-01", amount=4)
        self.change("MN3108", "2026-02-01", amount=8, log=True)
        self.change("MN4006", "2026-03-01", log=True)
        self.assertEqual({entry["text"] for entry in self.log()["entries"]},
                         {"Motors: 4× MN3108 replaced by 8× MN3108.", "Motors: 8× MN3108 replaced by MN4006."})
        history = self.configuration()["hardware"][0]["history"]
        self.assertEqual([row["amount"] for row in history], [1, 8, 4])
        line = f"/api/drone-parts/{history[1]['id']}"
        self.client.put(line, json={"value": "MN3110", "fitted_on": "2026-02-01"})  # the amount stays
        self.assertEqual(self.configuration()["hardware"][0]["history"][1]["amount"], 8)
        self.client.put(line, json={"value": "MN3110", "amount": None, "fitted_on": "2026-02-01"})
        self.assertEqual(self.configuration()["hardware"][0]["history"][1]["amount"], 1)
        for wrong in (0, -1, 1000, 1.5, "4", True):
            self.assertEqual(self.change("MN3108", "2026-04-01", amount=wrong).status_code, 400, wrong)

    def test_the_arrangement_of_a_part_counts(self):
        def current():
            return self.configuration()["hardware"][0]["history"][0]
        self.change("6S", "2026-01-01", amount=4, arrangement="12S2P", log=True)
        self.change("6s", "2026-02-01", amount=4, arrangement=" 6S4P ", log=True)
        self.assertEqual({entry["text"] for entry in self.log()["entries"]},
                         {"Motors: 4× 6S (12S2P) fitted.",
                          "Motors (4× 6s): arrangement changed from 12S2P to 6S4P."})
        flights = [dict(drone_id=1, flight_id=number, takeoff_utc=f"2026-0{number}-05T10:00:10Z",
                        sources=[{"flight_id": number}])
                   for number in (1, 2)]
        (part,) = configuration.of_flight(self.con, flights[1], flights)["hardware"]
        self.assertEqual((part["arrangement"], part["last"]["arrangement"], part["changed"]), ("6S4P", "12S2P", True))
        line = f"/api/drone-parts/{current()['id']}"
        self.client.put(line, json={"value": "6S", "fitted_on": "2026-02-01"})  # the arrangement stays
        self.assertEqual(current()["arrangement"], "6S4P")
        self.client.put(line, json={"value": "6S", "arrangement": "", "fitted_on": "2026-02-01"})
        self.assertEqual(current()["arrangement"], "")
        self.change("", "2026-03-01", amount=4, arrangement="12S2P")  # removed
        self.assertEqual((current()["value"], current()["amount"], current()["arrangement"]), ("", 1, ""))
        self.assertEqual(self.change("6S", "2026-04-01", arrangement="x" * 61).status_code, 400)

    def test_parts_show_in_the_order_set_by_hand(self):
        def names():
            return [item["part"] for item in self.configuration()["hardware"]]

        def order(*parts):
            return self.client.put("/api/drones/1/part-order", json={"parts": parts}).status_code

        for part in ("Battery", "Motors", "Servo"):
            self.change("x", "2026-01-01", part=part)
        self.assertEqual(names(), ["Battery", "Motors", "Servo"])
        self.assertEqual(order("Servo", "battery", "Motors"), 200)
        self.change("x", "2026-01-01", part="Antenna")
        self.assertEqual(names(), ["Servo", "Battery", "Motors", "Antenna"])
        entry = dict(drone_id=1, takeoff_utc="2026-03-01T10:00:10Z", sources=[])
        self.assertEqual([item["part"] for item in configuration.of_flight(self.con, entry)["hardware"]], names())
        self.client.put("/api/drones/1/parts", json={"part": "Servo", "name": "Wing servo"})
        self.assertEqual(names(), ["Wing servo", "Battery", "Motors", "Antenna"])
        self.assertEqual((order("Servo"), order("Motors", "motors"), order(1)), (409, 400, 400))
        self.sign_in(3)  # view only
        self.assertEqual(order("Motors"), 403)

    def test_the_past_can_be_filled_in_later(self):
        self.add_flight(1, "2026-10-01")
        self.change("MN4006", "2026-10-05")
        self.assertEqual(self.change("MN3108", "2026-09-01").status_code, 201)
        self.assertEqual(self.change("MN2806", None).status_code, 201)
        (motors,) = self.configuration()["hardware"]
        self.assertEqual([(h["value"], h["until"], h["flights"]) for h in motors["history"]],
                         [("MN4006", None, 0), ("MN3108", "2026-10-05", 1), ("MN2806", "2026-09-01", 0)])

    def test_a_removed_part_and_a_correction(self):
        self.change("MN3108", "2026-01-01")
        self.change("", "2026-02-01")
        (motors,) = self.configuration()["hardware"]
        self.assertEqual(motors["history"][0]["value"], "")
        entry = dict(drone_id=1, takeoff_utc="2026-03-01T10:00:10Z", sources=[])
        self.assertEqual(configuration.of_flight(self.con, entry)["hardware"], [])
        first = motors["history"][1]["id"]
        body = {"value": "MN31", "fitted_on": "2026-01-02"}
        r = self.client.put(f"/api/drone-parts/{first}", json=body)
        self.assertEqual(r.status_code, 200)
        (motors,) = self.configuration()["hardware"]
        self.assertEqual([(h["value"], h["since"]) for h in motors["history"]],
                         [("", "2026-02-01"), ("MN31", "2026-01-02")])

    def test_a_part_changed_between_flights_of_one_day(self):
        self.add_flight(1, "2026-10-05", time="09:14:20")
        self.add_flight(2, "2026-10-05", time="10:38:00.500")
        self.add_flight(3, "2026-10-05", time="12:20:10")
        self.change("MN3108", "2026-10-05")
        self.assertEqual(self.change("MN4006", "2026-10-05T12:38:00+02:00", log=True).status_code, 201)
        self.assertEqual(self.change("MN3108", "2026-10-05T12:00:00Z").status_code, 201)
        (motors,) = self.configuration()["hardware"]
        self.assertEqual([(h["value"], h["since"], h["flights"], h["duration_s"]) for h in motors["history"]],
                         [("MN3108", "2026-10-05T12:00:00Z", 1, 600), ("MN4006", "2026-10-05T10:38:00Z", 1, 600),
                          ("MN3108", "2026-10-05", 1, 600)])
        self.assertEqual(self.log()["entries"][0]["date"], "2026-10-05")
        for takeoff, value in (("09:14:20", "MN3108"), ("10:38:00.500", "MN4006"), ("12:20:10", "MN3108")):
            entry = dict(drone_id=1, takeoff_utc=f"2026-10-05T{takeoff}Z", sources=[])
            self.assertEqual(configuration.of_flight(self.con, entry)["hardware"][0]["value"], value)

    def test_a_day_with_timed_changes_needs_a_time(self):
        self.change("MN3108", "2026-10-05T10:00:00Z")
        r = self.change("MN4006", "2026-10-05")
        self.assertEqual(r.status_code, 400)
        self.assertIn("enter a time", r.json["error"])
        self.assertEqual(self.change("MN4006", "2026-10-06").status_code, 201)
        later, first = (h["id"] for h in self.configuration()["hardware"][0]["history"])
        body = {"value": "MN4006", "fitted_on": "2026-10-05"}
        self.assertEqual(self.client.put(f"/api/drone-parts/{later}", json=body).status_code, 400)
        self.assertEqual(self.client.put(f"/api/drone-parts/{first}", json=body).status_code, 200)

    def test_a_time_needs_a_zone_and_is_not_in_the_future(self):
        for wrong in ("2026-10-05T10:00:00", "2026-10-05Tnoon", "2999-01-01T10:00:00Z"):
            self.assertEqual(self.change("MN4006", wrong).status_code, 400, wrong)

    def test_a_part_is_renamed_in_its_whole_history(self):
        self.change("6S", "2026-01-01", part="battery")
        self.change("12S", "2026-02-01", part="battery")
        self.change("MN3108", "2026-01-01")
        rename = lambda part, name: self.client.put("/api/drones/1/parts", json={"part": part, "name": name})
        self.assertEqual(rename("battery", "Battery").status_code, 200)
        self.assertEqual({h["part"]: len(h["history"]) for h in self.configuration()["hardware"]},
                         {"Battery": 2, "Motors": 1})
        self.assertEqual(rename("Battery", "motors").status_code, 409)
        self.assertEqual(rename("Wing", "Tail").status_code, 404)
        self.assertEqual(rename("Battery", " ").status_code, 400)

    def test_software_runs_from_the_logs(self):
        for number, plan in enumerate(("A", "A", "B", "A"), 1):
            self.add_flight(number, f"2026-10-0{number}", plan=plan)
        plans = next(s for s in self.configuration()["software"] if s["item"] == "Flight plan")
        self.assertEqual([(h["value"], h["since"], h["flights"]) for h in plans["history"]],
                         [("A", "2026-10-04T10:00:10Z", 1), ("B", "2026-10-03T10:00:10Z", 1),
                          ("A", "2026-10-01T10:00:10Z", 2)])

    def set_airframe(self, flight_id, gain, extra=""):
        xml = f'<airframe name="Quad">\n  <define name="P" value="{gain}"/>{extra}\n</airframe>\n'
        config = {"xml": {"airframe": xml}}
        self.con.execute("UPDATE aircraft SET config_gz=?, airframe_hash=? WHERE id=?",
                         (db.pack(config), db.contents_hash(xml), flight_id))
        self.con.commit()

    def test_versions_of_an_airframe_under_one_name(self):
        for number, (name, gain, extra) in enumerate((("Quad", 1, ""), ("Quad", 1, "  <!-- note -->"), ("Quad", 2, ""),
                                                      ("Other", 5, ""), ("Quad", 1, "")), 1):
            self.add_flight(number, f"2026-10-0{number}", airframe=name)
            self.set_airframe(number, gain, extra)
        airframe = next(s for s in self.configuration()["software"] if s["key"] == "airframe")
        self.assertEqual([(h["value"], h["flights"], h["has_versions"],
                           [(v["number"], v["flights"], v["previous"] and v["previous"]["number"])
                            for v in h["versions"]]) for h in airframe["history"]],
                         [("Quad", 1, True, [(1, 1, 2)]), ("Other", 1, False, [(1, 1, None)]),
                          ("Quad", 3, True, [(2, 1, 1), (1, 2, None)])])
        changes = self.client.get("/api/aircraft/3/software/airframe?compare=1").json["changes"]
        self.assertEqual([line for line in changes if line[0] in "+-"],
                         ['-  <define name="P" value="1"/>', '+  <define name="P" value="2"/>'])
        for url in ("3/software/flight_plan", "3/software/settings", "99/software/airframe"):
            self.assertEqual(self.client.get(f"/api/aircraft/{url}").status_code, 404, url)

    def test_a_version_has_the_flights_in_a_row_with_it_and_the_version_before(self):
        for number, (name, gain) in enumerate((("Quad", 1), ("Quad", 1), ("Quad", 2), ("Other", 5), ("Quad", 1)), 1):
            self.add_flight(number, f"2026-10-0{number}", airframe=name)
            self.set_airframe(number, gain)

        def read(number):
            file = self.client.get(f"/api/aircraft/{number}/software/airframe").json
            self.assertIn("<airframe", file["text"])
            self.assertEqual([(v["value"], v["number"], v["aircraft_ids"]) for v in file["versions"]],
                             [("Other", None, [4]), ("Quad", 2, [3]), ("Quad", 1, [1, 2, 5])])
            run = file["run"]
            return (run["first"]["flight_id"], run["last"]["flight_id"], run["flights"], run["is_latest"],
                    file["previous"])
        self.assertEqual([read(number) for number in range(1, 6)],
                         [(1, 2, 2, False, None), (1, 2, 2, False, None), (3, 3, 1, False, 2), (4, 4, 1, False, 3),
                          (5, 5, 1, True, 3)])

    def test_a_flight_shows_since_when_each_part_and_version_is_the_same(self):
        self.change("6S", "2026-10-02", part="Batteries", amount=2)
        self.change("6S", "2026-10-03", part="Batteries", amount=4)
        self.change("APC", None, part="Propellers")
        flights = []
        for number, plan in enumerate(("Field", "Field B", "Field B", "Field B"), 1):
            self.add_flight(number, f"2026-10-0{number}", plan=plan)
            flights.append(dict(drone_id=1, flight_id=number, takeoff_utc=f"2026-10-0{number}T10:00:10Z",
                                sources=[{"flight_id": number}]))

        def of(number):
            flown = configuration.of_flight(self.con, flights[number - 1], flights)
            rows = {row.get("part") or row["key"]: row["unchanged"] for row in [*flown["hardware"], *flown["software"]]}
            return {name: row and (row["since"]["flight_id"], row.get("before", "never")) for name, row in rows.items()}
        fourth = of(4)
        self.assertEqual(fourth["Batteries"], (3, dict(value="6S", amount=2, arrangement="")))
        self.assertEqual((fourth["Propellers"], fourth["autopilot"]), ((1, "never"), (1, "never")))
        self.assertEqual((fourth["flight_plan"][0], fourth["flight_plan"][1]["value"]), (2, "Field"))
        self.assertEqual((of(2)["Batteries"], of(3)["Batteries"], of(2)["flight_plan"]), (None, None, None))
        self.assertNotIn("unchanged", configuration.of_flight(self.con, flights[0], flights)["software"][0])

    def test_layout_and_the_case_of_attribute_names_are_no_new_version(self):
        old = '<airframe name="Quad">\n  <define name="P" value="a"/>\n  <define name="D" value="1"/>\n</airframe>'
        same = ('  <airframe NAME="Quad">\n    <define NAME="P" VALUE="a"/>\n    <define NAME="D" VALUE="1"/>\n'
                '  </airframe>')
        self.assertEqual(db.contents_hash(old), db.contents_hash(same))
        self.assertEqual(software.changed_lines(old, same), [])
        for other in (same.replace('"a"', '"A"'), same.replace('"P"', '"p"')):  # the values do count
            self.assertNotEqual(db.contents_hash(old), db.contents_hash(other))
        changes = software.changed_lines(old, same.replace('VALUE="1"', 'VALUE="2"'))
        self.assertEqual(changes[0], "@@ -1,4 +1,4 @@")
        self.assertEqual([line for line in changes if line[0] in "+-"],
                         ['-  <define name="D" value="1"/>', '+    <define NAME="D" VALUE="2"/>'])

    def test_versions_flown_on_one_day_have_their_times_and_flights(self):
        for number, (hour, gain) in enumerate(((9, 1), (11, 2), (12, 2), (15, 1)), 1):
            self.add_flight(number, "2026-10-01", time=f"{hour:02}:00:00")
            self.set_airframe(number, gain)
        airframe = next(s for s in self.configuration()["software"] if s["key"] == "airframe")
        period = airframe["history"][0]
        self.assertEqual(period["flight_ids"], [1, 2, 3, 4])
        self.assertEqual([(v["number"], v["since"][11:16], v["until"][11:16], v["flight_ids"])
                          for v in period["versions"]],
                         [(1, "15:00", "15:00", [4]), (2, "11:00", "12:00", [2, 3]), (1, "09:00", "09:00", [1])])

    def test_the_contents_only_of_logs_one_may_see(self):
        self.add_flight(1)
        self.add_flight(2, "2026-10-02", project=2)
        for number in (1, 2):
            self.set_airframe(number, number)
        self.sign_in(3)
        self.assertEqual(self.client.get("/api/aircraft/1/software/airframe").status_code, 200)
        self.assertEqual(self.client.get("/api/aircraft/2/software/airframe").status_code, 404)
        self.assertEqual(self.client.get("/api/aircraft/1/software/airframe?compare=2").status_code, 404)

    def test_an_autopilot_version_links_to_its_commit(self):
        self.add_flight(1)
        timing = {"firmware": [dict(ac_id=5, raw='60400 "v6.4-1-gabc1234"', repository="paparazzi/paparazzi",
                                    commit="abc1234f")]}
        self.con.execute("UPDATE logs SET timing=?", (json.dumps(timing),))
        self.con.commit()
        autopilot = next(s for s in self.configuration()["software"] if s["key"] == "autopilot")
        self.assertEqual(autopilot["history"][0]["commits"],
                         [dict(text="v6.4-1-gabc1234", url="https://github.com/paparazzi/paparazzi/commit/abc1234f")])

    def test_config_names_of_older_logs_are_read_once(self):
        config = {"xml": {"airframe": '<!-- x -->\n<airframe name="Quad &amp; co">', "flight_plan": None}}
        self.assertEqual(db.config_names(config), ("Quad & co", ""))
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "t.db")
            con = sqlite3.connect(path)
            con.execute("CREATE TABLE aircraft(id INTEGER PRIMARY KEY, config_gz, airframe_name, flight_plan_name,"
                        " airframe_hash, flight_plan_hash)")
            con.executemany("INSERT INTO aircraft(config_gz) VALUES (?)", [(db.pack(config),), (None,)])
            con.commit()
            self.assertEqual(db.fill_config_names(path), 2)
            self.assertEqual(db.fill_config_names(path), 0)
            self.assertEqual(con.execute("SELECT airframe_name FROM aircraft").fetchall(), [("Quad & co",), ("",)])
            con.execute("UPDATE aircraft SET airframe_hash='0123456789abcdef' WHERE id=1")  # by older rules
            con.commit()
            self.assertEqual([db.fill_config_names(path), db.fill_config_names(path)], [1, 0])
            self.assertEqual(con.execute("SELECT airframe_hash FROM aircraft WHERE id=1").fetchone()[0],
                             db.contents_hash(config["xml"]["airframe"]))
            con.close()


class AircraftDocumentTests(TechnicalLogCase):
    def test_editors_add_replace_and_delete_and_members_read(self):
        def body(name="a.pdf", content=b"%PDF-1"):
            return {"title": "Insurance", "valid_until": "2027-01-01", "file": (io.BytesIO(content), name)}
        self.assertEqual(self.client.post("/api/drones/1/documents", data=body()).status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.client.post("/api/drones/1/documents", data=body()).status_code, 201)
        self.assertEqual(self.client.post("/api/drones/1/documents", data={"title": "x"}).status_code, 400)
        self.sign_in(3)
        answer = self.client.get("/api/drones/1/documents").json
        self.assertFalse(answer["can_edit"])
        (document,) = answer["documents"]
        with self.client.get(document["view"]) as r:
            self.assertEqual((r.data, r.mimetype), (b"%PDF-1", "application/pdf"))
        self.sign_in(1)
        url = f"/api/drone-documents/{document['id']}"
        self.assertEqual(self.client.put(url, data=body("b.pdf", b"%PDF-2")).status_code, 200)
        folder = Path(self.ns["STORAGE_DIR"]) / "aircraft-files"
        self.assertEqual(len(list(folder.iterdir())), 1)
        self.assertEqual(self.client.delete(url).status_code, 200)
        self.assertEqual(list(folder.iterdir()), [])
