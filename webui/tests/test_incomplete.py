import datetime
import os
from unittest.mock import patch

from . import test_historical


class IncompleteFlightTests(test_historical.AppTests):
    """Asking the uploader (and PIC) for the date and location their flights miss."""

    def setUp(self):
        super().setUp()
        self.today = datetime.datetime.now(datetime.timezone.utc).date()
        day = lambda n: (self.today - datetime.timedelta(days=n)).isoformat() + "T12:00:00Z"  # noqa: E731
        self.con.executemany(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type,start_utc)"
            " VALUES(?,'L'||?,'h'||?,'d'||?,'done',?,5,1,'onboard_sd',?)",
            [(i, i, i, i, up, start) for i, up, start in (
                (1, day(1), "1980-01-06T00:00:00Z"),   # no date, no GPS
                (2, day(1), day(2)),                   # GPS outside every location
                (3, day(1), day(2)),                   # GPS in Field: complete
                (4, day(90), "1980-01-06T00:00:00Z"),  # old upload: only the date
                (5, day(90), day(91)))])               # old upload, no location: not asked
        self.con.executemany("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id,preflight_checks) VALUES(?,?,1,'Drone',7,'[]')",
                             [(i, i) for i in range(1, 6)])
        self.con.executemany(
            "INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_utc,verdict,project_id,has_gps_position,"
            " takeoff_lat,takeoff_lon,landing_lat,landing_lon,pic_user_id) VALUES(?,?,0,100,?,?,1,?,?,?,?,?,2)",
            [(1, 1, "1980-01-06T00:01:00Z", "uncertain", 0, None, None, None, None),
             (2, 2, day(2), "flight", 1, 40.0, 5.0, 40.0, 5.0),
             (3, 3, day(2), "flight", 1, 52.0, 4.0, 52.0, 4.0),
             (4, 4, "1980-01-06T00:01:00Z", "flight", 0, None, None, None, None),
             (5, 5, day(91), "flight", 0, None, None, None, None)])
        self.con.execute("UPDATE users SET email=username || '@example.org'")
        self.con.execute("UPDATE project_members SET role='full' WHERE user_id=5")
        self.con.commit()

    def missing(self, uid, query=""):
        self.sign_in(uid)
        return {e["flight_id"]: (e["date_log_ids"], e["location"])
                for e in self.client.get("/api/incomplete-flights" + query).json["flights"]}

    def test_administrators_see_everyones_after_two_weeks(self):
        self.assertEqual(self.missing(1, "?overdue=1"), {})  # 4 has no GPS: indoor
        self.con.execute("UPDATE flights SET has_gps_position=1, takeoff_lat=40, takeoff_lon=5, landing_lat=40, landing_lon=5"
                         " WHERE id=4")
        self.con.commit()
        self.assertEqual(self.missing(1, "?overdue=1"), {4: ([4], None)})
        found = self.client.get("/api/logbook/missing").json
        self.assertEqual([sorted(found[k]["incomplete"]) for k in ("all", "overdue")], [[1, 2, 4, 5], [4]])
        late = self.client.get("/api/home").json["overdue"]["incomplete"]
        self.assertEqual((late["flights"], late["days"]), (1, 14))
        self.sign_in(5)
        self.assertEqual(self.client.get("/api/incomplete-flights?overdue=1").status_code, 403)

    def test_uploader_and_pic_are_asked_until_completed(self):
        expected = {1: ([1], "none"), 2: ([], "unknown"), 4: ([4], None)}
        self.assertEqual(self.missing(2), expected)
        self.assertEqual(self.missing(3), {})  # view access
        self.assertEqual(self.missing(5), expected)
        self.assertEqual(self.client.get("/api/home").json["incomplete"], {"flights": 3, "date": 2, "location": 2})
        since = (self.today - datetime.timedelta(days=5)).isoformat() + "T00:00:00Z"
        self.assertEqual(set(self.missing(5, "?since=" + since)), {1, 2})
        self.assertEqual(self.client.get("/api/incomplete-flights?since=x").status_code, 400)
        self.assertEqual(self.client.put("/api/logbook/records", json={"record_keys": ["log:1", "log:2"], "place_id": 1}).status_code, 200)
        self.assertEqual(self.client.put("/api/logs/1/date", json={"date_override": "2026-01-02"}).status_code, 200)
        self.assertEqual(self.missing(5), {4: ([4], None)})

    def test_a_log_without_a_clock_shows_the_day_set_by_hand(self):
        self.con.execute("UPDATE logs SET start_utc=NULL, date_override='2026-01-02' WHERE id=1")
        self.con.execute("UPDATE flights SET takeoff_utc=NULL WHERE id=1")
        self.con.commit()
        self.sign_in(5)
        entry = next(e for e in self.client.get("/api/incomplete-flights").json["flights"] if e["flight_id"] == 1)
        self.assertEqual((entry["takeoff_utc"], entry["location"], entry["date_log_ids"]), ("2026-01-02", "none", []))
        self.assertIn(" · 2026-01-02 · ", self.ns["incomplete"].mail_line(entry))

    def test_locations_are_not_asked_without_any_to_choose(self):
        self.con.execute("DELETE FROM flights WHERE id=3")  # the only flight at a location they can see
        self.con.commit()
        self.assertEqual(self.missing(5), {1: ([1], None), 4: ([4], None)})

    def test_only_uploaders_are_mailed_then_weekly(self):
        queue = self.ns["incomplete"].queue_reminders
        sent = lambda: self.con.execute(  # noqa: E731
            "SELECT user_id, subject, body FROM mail_outbox WHERE kind='incomplete' ORDER BY id").fetchall()
        with patch.dict(os.environ, {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org"}):
            queue(self.con, self.today)
            self.assertEqual([r["user_id"] for r in sent()], [5])  # not the PIC (2)
            self.assertEqual(sent()[0]["subject"], "Complete your flights: 3 without a date or location")
            self.assertIn("missing date and location", sent()[0]["body"])
            queue(self.con, self.today)
            queue(self.con, self.today + datetime.timedelta(days=1))
            self.assertEqual(len(sent()), 1)
            self.con.execute("INSERT INTO mail_prefs(user_id, kind, mode) VALUES (5, 'incomplete', 'off')")  # from before
            queue(self.con, self.today + datetime.timedelta(days=7))  # still sent: this mail has no Off any more
            self.assertEqual(len(sent()), 2)
            self.con.execute("INSERT INTO log_uploaders(log_id,user_id,uploaded_at) VALUES(1,2,?)",
                             (self.today.isoformat() + "T08:00:00Z",))
            self.con.commit()
            queue(self.con, self.today)  # a co-uploader, but uploaded today: from tomorrow
            self.assertEqual(len(sent()), 2)
            queue(self.con, self.today + datetime.timedelta(days=1))
            self.assertEqual([r["user_id"] for r in sent()], [5, 5, 2])
