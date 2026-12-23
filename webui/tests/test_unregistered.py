import datetime
import os
from unittest.mock import patch

from . import test_historical

BOARD = "00aa11bb22cc33dd"
MAIL_ENV = {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org"}


class UnregisteredAircraftTests(test_historical.AppTests):
    """Outdoor flights whose aircraft is not in the fleet list: mark, dialog, request, reminder and Home."""

    def setUp(self):
        super().setUp()
        self.today = datetime.datetime.now(datetime.timezone.utc).date()
        day = lambda n: (self.today - datetime.timedelta(days=n)).isoformat()  # noqa: E731
        # flight 1: outdoors with GPS; 2: no date, so no category; 3: same board as 1; 4: 20 days ago;
        # 5: too old to ask; 6: indoor; 7: ground test; 8: simulation
        ages = {1: 2, 2: 2, 3: 3, 4: 20, 5: 60, 6: 2, 7: 2, 8: 2}
        for i, age in ages.items():
            at = f"{day(age)}T{8 + i:02}:00:00Z"
            flown = "1980-01-06T00:01:00Z" if i == 2 else at
            self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,"
                             "log_type,start_utc) VALUES(?,'L'||?,'h'||?,'d'||?,'done',?,5,1,'onboard_sd',?)",
                             (i, i, i, i, at, flown))
            self.con.execute("INSERT INTO aircraft(id,log_id,name,ac_id,mcu_uid,simulation,preflight_checks)"
                             " VALUES(?,?,'ArduPilot-1',7,?,?,'[]')",
                             (i, i, BOARD if i in (1, 3) else None, '{"detected": true, "evidence": []}' if i == 8 else None))
            self.con.execute("INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_utc,verdict,project_id,"
                             "has_gps_position,takeoff_lat,takeoff_lon,pic_user_id,category) VALUES(?,?,0,100,?,?,1,1,52.0,4.0,2,?)",
                             (i, i, flown, "ground" if i == 7 else "flight", "indoor" if i == 6 else None))
        self.con.execute("UPDATE drones SET default_project_id=1 WHERE id=1")
        self.con.execute("UPDATE users SET email=username || '@example.org'")
        self.con.execute("UPDATE project_members SET role='full' WHERE user_id IN (2,5)")
        self.con.commit()

    def asked(self, uid, query=""):
        self.sign_in(uid)
        return {e["flight_id"]: e for e in self.client.get("/api/unregistered-flights" + query).json["flights"]}

    def drone_of(self, flight_id):
        return self.con.execute("SELECT a.drone_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?",
                                (flight_id,)).fetchone()[0]

    def test_pic_and_uploader_are_asked_for_recent_outdoor_flights(self):
        for uid, role in ((2, "PIC"), (5, "Uploader")):
            asked = self.asked(uid)
            self.assertEqual({k: (e["outdoor"], e["role"]) for k, e in asked.items()},
                             {1: (True, role), 2: (False, role), 3: (True, role), 4: (True, role)})
        self.assertEqual({k: e["board_flights"] for k, e in asked.items()}, {1: 1, 2: 0, 3: 1, 4: 0})
        self.assertEqual(self.asked(3), {})  # view access
        self.assertEqual(self.client.get("/api/unregistered-flights?overdue=1").status_code, 403)
        self.assertEqual(sorted(self.asked(1, "?overdue=1")), [4])
        rows = {r["flight_id"]: r["unregistered"] for r in self.client.get("/api/logbook?compact=1").json}
        self.assertEqual([rows[i] for i in (1, 2, 6)], ["outdoor", "unknown", None])
        with patch.dict(os.environ, HIDE_UNLINKED_AIRCRAFT="1"):  # asked also when the Logbook leaves them out
            self.assertEqual(len(self.asked(2)), 4)

    def test_administrators_list_all_or_only_the_overdue(self):
        self.sign_in(5)
        self.assertEqual(self.client.get("/api/logbook/missing").status_code, 403)
        self.sign_in(1)
        found = self.client.get("/api/logbook/missing").json
        self.assertEqual(sorted(found["all"]["unregistered"]), [1, 2, 3, 4, 5])
        self.assertEqual(found["overdue"]["unregistered"], [4])
        with patch.dict(os.environ, LOGDB_HIDE_UNLINKED_AIRCRAFT="1"):
            self.assertEqual(self.client.get("/api/logbook").json, [])
            self.assertIn(4, [r["flight_id"] for r in self.client.get("/api/logbook?unlinked=1").json])
            self.sign_in(5)
            self.assertEqual(self.client.get("/api/logbook?unlinked=1").json, [])

    def test_a_choice_is_for_the_flight_or_also_its_board(self):
        self.sign_in(2)
        choose = lambda body: self.client.put("/api/flights/1/aircraft", json=body).status_code  # noqa: E731
        self.assertEqual(choose({"drone_id": 1, "same_board": "no"}), 400)
        self.assertEqual(choose({"drone_id": 1, "same_board": False}), 200)
        self.assertEqual((self.drone_of(1), self.drone_of(3), self.drone_of(4)), (1, None, None))
        with self.ns["app"].app_context():
            self.ns["link_log_aircraft"](self.con, 1)  # a re-parse does not learn the board either
        self.assertEqual(self.drone_of(3), None)
        self.assertEqual(choose({"drone_id": 1}), 200)
        self.assertEqual((self.drone_of(1), self.drone_of(3), self.drone_of(4)), (1, 1, None))
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drone_aliases WHERE alias='ArduPilot-1'").fetchone()[0], 0)
        self.assertEqual(sorted(self.asked(2)), [2, 4])

    def test_flown_indoors_is_not_asked_again(self):
        self.sign_in(2)
        r = self.client.put("/api/logbook/records", json={"record_keys": ["log:2"], "category": "indoor",
                                                          "authorisation_id": None})
        self.assertEqual(r.status_code, 200, r.json)
        self.assertNotIn(2, self.asked(2))

    def test_an_approved_request_links_its_flight(self):
        self.sign_in(2)
        ask = lambda **body: self.client.post("/api/drone-requests", json={"project_id": 1, "name": "Newbie", **body})  # noqa: E731
        self.assertEqual(ask(flight_ids=[999]).status_code, 400)
        self.assertEqual(ask(flight_ids="1").status_code, 400)
        rid = ask(flight_ids=[1], same_board=False).json["id"]
        self.assertEqual(sorted(self.asked(2)), [2, 3, 4])  # waits for the decision
        self.sign_in(1)
        drone = self.client.post(f"/api/drone-requests/{rid}/approve").json["id"]
        self.assertEqual((self.drone_of(1), self.drone_of(3)), (drone, None))
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM drone_request_recordings").fetchone()[0], 0)
        self.sign_in(2)
        rid = ask(name="Other", flight_ids=[4]).json["id"]
        self.assertNotIn(4, self.asked(2))
        self.sign_in(1)
        self.assertEqual(self.client.delete(f"/api/drone-requests/{rid}", json={"reason": "no"}).status_code, 200)
        self.assertIn(4, self.asked(2))  # rejected: asked again

    def test_reminder_and_home(self):
        self.con.execute("UPDATE flights SET preflight_by=2, preflight_at='2026-01-01T00:00:00Z'")
        self.con.commit()
        queue = self.ns["queue_preflight_reminders"]
        with patch.dict(os.environ, MAIL_ENV):
            queue(self.con, self.today)
            queue(self.con, self.today)
            mails = {r["user_id"]: r for r in self.con.execute("SELECT * FROM mail_outbox WHERE kind='preflight'")}
        self.assertEqual(sorted(mails), [2, 5])
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM mail_outbox").fetchone()[0], 2)
        self.assertEqual(mails[2]["subject"], "Aircraft not registered: 4 flights")
        self.assertIn("[Register the aircraft…](/?unregistered=1)", mails[2]["body"])
        self.sign_in(2)
        home = self.client.get("/api/home").json
        self.assertEqual((home["unregistered"], home["overdue"]), (4, None))
        self.sign_in(1)
        late = self.client.get("/api/home").json["overdue"]["unregistered"]
        self.assertEqual((late["flights"], late["days"]), (1, 14))
        self.assertIn("Uploader", late["names"])
