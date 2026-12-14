import os
import unittest
from unittest.mock import patch

from core import db
from . import test_historical
from .test_simulation import parse_simulation_fixture


class ParserPreflightTests(unittest.TestCase):
    def test_full_labels_crew_and_original_events_are_retained(self):
        airframe = """<airframe>
<checklist>
  <item name="pic" type="text">Enter the PIC</item>
  <item name="pac" type="text">Enter the PAC</item>
  <item name="gcs" type="text">Enter the GCS operator</item>
  <item name="goal" type="text">Goal of the flight</item>
  <item name="basic law" help="NOTAM &amp; wind limits">Location, airspace &amp; weather</item>
  <item name="heading">Check heading</item>
  <item name="special" type="text" optional="true">Special conditions</item>
</checklist>
</airframe>"""
        bodies = [
            "pic: Pilot A", "pac: Pilot B", "gcs: Operator C", "goal: Test flight",
            "basic law: done", "heading: done", "heading: rechecked", "unknown: retained", "special:",
        ]
        doc = parse_simulation_fixture(
            {5: ("Aircraft", airframe)},
            [f'{i + 1} 5 INFO_MSG "[PFC] {body}"\n' for i, body in enumerate(bodies)]
            + ['10 5 INFO_MSG "Ordinary message"\n'],
        )
        ac = doc["aircraft"][0]
        self.assertEqual(ac["mission"], {
            "pic": "Pilot A", "pac": "Pilot B", "gcs": "Operator C", "goal": "Test flight",
        })
        checks = ac["preflight_checks"]
        self.assertEqual([m["text"] for m in checks], bodies)
        self.assertEqual([m["time_s"] for m in checks], list(range(1, 10)))
        self.assertTrue(all(m["utc"] for m in checks))
        self.assertEqual(checks[0]["checklist_label"], "Enter the PIC")
        self.assertEqual(checks[0]["checklist_value"], "Pilot A")
        self.assertEqual(checks[4]["checklist_label"], "Location, airspace & weather")
        self.assertEqual(checks[4]["checklist_help"], "NOTAM & wind limits")
        self.assertNotIn("checklist_help", checks[0])
        self.assertEqual((checks[8]["checklist_optional"], checks[8]["checklist_value"]), (True, ""))
        self.assertNotIn("checklist_optional", checks[0])
        self.assertEqual(checks[6]["checklist_value"], "rechecked")
        self.assertNotIn("checklist_label", checks[7])
        self.assertEqual([m["text"] for m in ac["info_messages"]], ["Ordinary message"])

    def test_labels_are_aircraft_scoped_and_missing_definitions_remain_raw(self):
        doc = parse_simulation_fixture(
            {5: ("First", '<airframe>\n<checklist><item name="check">First label</item></checklist>\n</airframe>'),
             6: ("Second", '<airframe>\n<checklist><item name="check">Second label</item></checklist>\n</airframe>'),
             7: ("No airframe", "")},
            [f'1 {ac} INFO_MSG "[PFC] check: done"\n' for ac in (5, 6, 7)],
        )
        aircraft = {a["ac_id"]: a for a in doc["aircraft"]}
        self.assertEqual(aircraft[5]["preflight_checks"][0]["checklist_label"], "First label")
        self.assertEqual(aircraft[6]["preflight_checks"][0]["checklist_label"], "Second label")
        self.assertEqual(aircraft[7]["preflight_checks"][0]["text"], "check: done")
        self.assertNotIn("checklist_label", aircraft[7]["preflight_checks"][0])

    def test_xml_text_comments_cdata_and_exact_keys(self):
        airframe = """<airframe>
<item name="outside">Not a checklist definition</item>
<checklist>
<!-- <item name="commented">Not active</item> -->
<item name="empty"/>
<item name='check'>Check
  <!-- not part of label --> heading &#38; <![CDATA[<airspeed>]]></item>
<item name="check:long">Longer key</item>
</checklist>
</airframe>"""
        bodies = ["check: done", "check:long: yes", "check", "checker: done",
                  "commented: done", "outside: done", "empty: done"]
        ac = parse_simulation_fixture(
            {5: ("Aircraft", airframe)},
            [f'{i + 1} 5 INFO_MSG "[PFC] {body}"\n' for i, body in enumerate(bodies)],
        )["aircraft"][0]
        checks = ac["preflight_checks"]
        self.assertEqual(checks[0]["checklist_label"], "Check heading & <airspeed>")
        self.assertEqual(checks[1]["checklist_label"], "Longer key")
        self.assertEqual(checks[1]["checklist_value"], "yes")
        self.assertEqual(checks[2]["checklist_value"], "")
        for check in checks[3:]:
            self.assertNotIn("checklist_label", check)


class StoredPreflightTests(test_historical.AppTests):
    def test_checklist_fields_survive_storage_and_both_apis(self):
        doc = parse_simulation_fixture(
            {5: ("Aircraft", '<airframe>\n<checklist><item name="pic">Enter the PIC</item></checklist>\n</airframe>')},
            ['1 5 INFO_MSG "[PFC] pic: Pilot A"\n'],
        )
        log_id = self.con.execute(
            "INSERT INTO logs(name,sha256,data_path,status,uploaded_at,uploaded_by,project_id)"
            " VALUES ('fixture','fixture','fixture','done','now',2,1)"
        ).lastrowid
        db.store_parsed(self.con, log_id, doc, None)
        self.con.commit()
        flight_id = self.con.execute(
            "SELECT f.id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id=?",
            (log_id,),
        ).fetchone()[0]
        expected = doc["aircraft"][0]["preflight_checks"]
        log = self.client.get(f"/api/logs/{log_id}")
        flight = self.client.get(f"/api/flights/{flight_id}/detail")
        self.assertEqual(log.status_code, 200)
        self.assertEqual(flight.status_code, 200)
        self.assertEqual(log.json["aircraft"][0]["preflight_checks"], expected)
        self.assertEqual(flight.json["preflight_checks"], expected)
        self.sign_in(4)
        self.assertEqual(self.client.get(f"/api/logs/{log_id}").status_code, 404)
        self.assertEqual(self.client.get(f"/api/flights/{flight_id}/detail").status_code, 404)


class PreflightReminderTests(test_historical.AppTests):
    """Asking the PIC and uploader to confirm recent flights without a pre-flight inspection."""

    def setUp(self):
        super().setUp()
        import datetime
        self.today = datetime.datetime.now(datetime.timezone.utc).date()
        day = lambda n: (self.today - datetime.timedelta(days=n)).isoformat() + "T12:00:00.000Z"  # noqa: E731
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,log_type)"
            " VALUES(1,'Digital','test','test.data','done','2026-01-01T00:00:00Z',5,1,'onboard_sd')")
        self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id,preflight_checks) VALUES(1,1,1,'Drone',7,'[]')")
        self.con.executemany(
            "INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_utc,verdict,project_id,has_gps_position,"
            " takeoff_lat,takeoff_lon,pic_user_id) VALUES(?,1,?,100,?,'flight',1,1,52.0,4.0,2)",
            [(1, 0, day(2)), (2, 1, day(1)), (3, 2, day(40))])
        self.con.execute("UPDATE users SET email=username || '@example.org'")
        self.con.execute("UPDATE project_members SET role='full' WHERE user_id=5")  # may confirm the flights
        self.con.commit()

    def missing(self, uid, query=""):
        self.sign_in(uid)
        return [(e["flight_id"], e["role"]) for e in self.client.get("/api/preflight/missing" + query).json["flights"]]

    def test_pic_and_uploader_see_recent_flights_until_confirmed(self):
        self.assertEqual(self.missing(2), [(1, "PIC"), (2, "PIC")])  # flight 3 is older than 30 days
        self.assertEqual(self.missing(5), [(1, "Uploader"), (2, "Uploader")])
        self.assertEqual(self.missing(3), [])  # view access: cannot confirm
        self.con.execute("UPDATE project_members SET role='add' WHERE user_id=5")
        self.con.commit()
        self.assertEqual(self.missing(5), [])  # adds logs, but may not edit flights
        self.con.execute("UPDATE project_members SET role='full' WHERE user_id=5")
        self.con.commit()
        self.assertEqual(self.missing(5, "?since=2026-01-02T00:00:00Z"), [])  # not uploaded since then
        self.assertEqual(self.client.get("/api/preflight/missing?since=yesterday").status_code, 400)
        self.sign_in(2)
        self.client.put("/api/flights/1/preflight", json={"completed": True, "special": "Wind"})
        self.assertEqual(self.missing(5), [(2, "Uploader")])

    def test_reminder_the_day_after_then_weekly(self):
        import datetime
        mail_env = {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org"}
        queue = self.ns["queue_preflight_reminders"]
        sent = lambda: self.con.execute(  # noqa: E731
            "SELECT user_id, body FROM mail_outbox WHERE kind='preflight' ORDER BY id").fetchall()
        with patch.dict(os.environ, mail_env):
            queue(self.con, self.today)
            self.assertEqual(sorted(r["user_id"] for r in sent()), [2, 5])
            self.assertIn("[Confirm…](/?preflight=1)", sent()[0]["body"])
            queue(self.con, self.today)  # same day: nothing more
            queue(self.con, self.today + datetime.timedelta(days=1))  # no new flight, not a week yet
            self.assertEqual(len(sent()), 2)
            self.con.execute("UPDATE mail_prefs SET mode='off'")
            self.con.execute("INSERT INTO mail_prefs(user_id, kind, mode) VALUES (5, 'preflight', 'off')")
            queue(self.con, self.today + datetime.timedelta(days=7))  # weekly, for the PIC only
            self.assertEqual([r["user_id"] for r in sent()], [2, 5, 2])

    def test_mail_shows_labelled_links(self):
        from core import mail
        body = mail.html_body("Pilot", "- 2026 · Drone: [Confirm…](https://logbook.example.org/?preflight=1) and https://x.example.org/a", False)
        self.assertIn('<a href="https://logbook.example.org/?preflight=1" style="color:#1f6feb">Confirm…</a>', body)
        self.assertIn('<a href="https://x.example.org/a"', body)
