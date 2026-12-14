import unittest
from datetime import date, datetime, timedelta, timezone

import usage
from .test_historical import AgendaAppTests


def reset_usage():
    with usage._lock:
        usage._buffer.clear()
        usage._written.clear()
        usage._last_flush[0] = 0.0


class UsagePeriodTests(unittest.TestCase):
    def test_weeks_start_on_monday_and_months_cover_the_current_one(self):
        self.assertEqual(usage.bucket("2026-12-13", "week"), "2026-12-07")
        self.assertEqual(usage.bucket("2026-12-14T09:00:00Z", "week"), "2026-12-14")
        self.assertEqual(usage.bucket("2026-12-14T09:00:00Z", "month"), "2026-12")
        keys, start, end = usage.periods("month", 3, today=date(2026, 1, 20))
        self.assertEqual((keys, start, end), (["2025-11", "2025-12", "2026-01"], "2025-11-01", "2026-02-01"))
        keys, start, end = usage.periods("week", 2, today=date(2026, 12, 16))
        self.assertEqual((keys, start, end), (["2026-12-07", "2026-12-14"], "2026-12-07", "2026-12-21"))


class UsageTests(AgendaAppTests):
    def setUp(self):
        super().setUp()
        reset_usage()
        self.addCleanup(reset_usage)
        self.today = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    def activity(self, uid):
        usage.flush(self.con)
        row = self.con.execute("SELECT * FROM user_activity WHERE user_id=? AND day=?", (uid, self.today)).fetchone()
        return dict(row) if row else None

    def test_pages_and_requests_count_per_person_and_day_without_a_write_per_request(self):
        self.sign_in(2)
        self.client.get("/api/me")
        self.assertEqual(self.activity(2)["requests"], 1)  # the first request of the day is written at once
        self.client.get("/api/me")
        self.client.get("/home")
        self.client.get("/theme.css")  # a file, not a page
        row = self.con.execute("SELECT requests, pages FROM user_activity WHERE user_id=2").fetchone()
        self.assertEqual(tuple(row), (1, 0))  # the rest waits in memory
        row = self.activity(2)
        self.assertEqual((row["requests"], row["pages"], row["sign_ins"], row["key_requests"]), (2, 1, 0, 0))
        # a second process adds to the same row
        reset_usage()
        usage.note(2, "sign_ins", lambda: self.con)
        self.assertEqual(self.activity(2)["sign_ins"], 1)
        self.assertEqual(self.activity(2)["requests"], 2)

    def test_counts_of_a_deleted_account_are_dropped(self):
        usage.note(4, "pages", lambda: self.con)
        usage.note(4, "pages", lambda: self.con)
        self.con.execute("DELETE FROM users WHERE id=4")
        self.con.commit()
        usage.flush(self.con)
        self.assertEqual(self.con.execute("SELECT pages FROM user_activity WHERE user_id=4").fetchall(), [])

    def test_merging_accounts_adds_their_days(self):
        self.con.executemany("INSERT INTO user_activity(user_id,day,sign_ins,pages) VALUES (?,?,?,?)",
                             [(4, "2026-01-01", 1, 2), (4, "2026-01-02", 0, 1), (2, "2026-01-01", 2, 3)])
        usage.merge(self.con, 4, 2)
        self.assertEqual([tuple(r) for r in self.con.execute(
            "SELECT user_id, day, sign_ins, pages FROM user_activity ORDER BY day")],
            [(2, "2026-01-01", 3, 5), (2, "2026-01-02", 0, 1)])

    def test_person_usage_per_month_from_recorded_actions(self):
        now = datetime.now(timezone.utc)
        this_month = now.strftime("%Y-%m")
        last = (now.replace(day=1) - timedelta(days=1))
        last_month, last_day = last.strftime("%Y-%m"), last.strftime("%Y-%m-%dT10:00:00Z")
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type)"
                         " VALUES (1,'a','s1','t.data','done',?,2,1,'onboard_sd')", (last_day,))
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type)"
                         " VALUES (2,'b','s2','t.data','done',?,3,1,'onboard_sd')", (now.strftime("%Y-%m-%dT%H:%M:%SZ"),))
        self.con.execute("INSERT INTO log_uploaders(log_id,user_id,uploaded_at) VALUES (2,2,?)",
                         (now.strftime("%Y-%m-%dT%H:%M:%SZ"),))
        self.con.execute("INSERT INTO user_activity(user_id,day,sign_ins,pages) VALUES (2,?,1,4), (2,?,0,2)",
                         (last.strftime("%Y-%m-%d"), self.today))
        self.con.execute("INSERT INTO bookings(thing_id,user_id,description,starts_at,ends_at,created_at)"
                         " SELECT id,2,'x','2030-01-01T10:00','2030-01-01T11:00',? FROM booking_things LIMIT 1",
                         (last_day,))
        self.con.commit()
        self.assertEqual(self.create(date=self.today, flight_count=3, duration_minutes="90").status_code, 201)
        self.sign_in(2)
        self.assertEqual(self.client.get("/api/admin/users/2/usage").status_code, 403)
        self.sign_in(1)
        d = self.client.get("/api/admin/users/2/usage?count=2").json
        self.assertEqual(d["periods"], [last_month, this_month])
        self.assertEqual(d["series"]["uploads"], [1, 1])
        self.assertEqual(d["series"]["active_days"], [1, 1])
        self.assertEqual(d["series"]["sign_ins"], [1, 0])
        self.assertEqual(d["series"]["flights"], [0, 3])
        self.assertEqual(d["series"]["flight_hours"], [0, 1.5])
        self.assertEqual(d["series"]["paper_records"], [0, 1])
        self.assertEqual(d["totals"]["uploads"], 2)
        self.assertIn("bookings", [m["key"] for m in d["metrics"]])  # the agenda's metrics (module hook)
        self.assertEqual(self.client.get("/api/admin/users/99/usage").status_code, 404)
        self.assertEqual(self.client.get("/api/admin/users/2/usage?period=day").status_code, 400)
        weeks = self.client.get("/api/admin/users/2/usage?period=week&count=500").json
        self.assertEqual(len(weeks["periods"]), usage.PERIODS["week"])

        everyone = self.client.get("/api/admin/usage?count=2").json
        people = {p["id"]: p for p in everyone["people"]}
        self.assertEqual(people[2]["totals"]["uploads"], 2)
        self.assertEqual(people[3]["totals"]["uploads"], 1)
        self.assertEqual(people[2]["last_active"], self.today)
        self.assertEqual(everyone["series"]["uploads"], [1, 2])
        self.assertIn(4, people)  # active accounts without any use are listed too


if __name__ == "__main__":
    unittest.main()
