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

    def test_ground_log_answers_and_repeats(self):
        ac = parse_simulation_fixture({5: ("Aircraft", "")}, [
            '1 0 INFO_MSG_UP 5 0 "[PFC] pic: Pilot A"\n',
            '2 5 INFO_MSG "[PFC] pic: Pilot A"\n',  # the same answer, logged on board as well
            '3 0 INFO_MSG_UP 5 0 "[PFC] goal: Test flight"\n',
            '4 0 INFO_MSG_UP 5 0 "[PFC] pic: Pilot B"\n',
            '5 0 INFO_MSG_UP 5 0 "[PFC] pic: Pilot A"\n',  # changed back: a separate event
            '6 0 INFO_MSG_UP 5 0 "Ordinary message"\n',
        ])["aircraft"][0]
        self.assertEqual([(m["time_s"], m["text"]) for m in ac["preflight_checks"]], [
            (1, "pic: Pilot A"), (3, "goal: Test flight"), (4, "pic: Pilot B"), (5, "pic: Pilot A"),
        ])
        self.assertEqual((ac["mission"]["pic"], ac["mission"]["goal"]), ("Pilot A", "Test flight"))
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

    def test_reminder_the_day_after_the_next_day_then_every_three_days(self):
        import datetime
        mail_env = {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org"}
        queue = self.ns["queue_preflight_reminders"]
        sent = lambda: self.con.execute(  # noqa: E731
            "SELECT user_id, body FROM mail_outbox WHERE kind='preflight' ORDER BY id").fetchall()
        days = []
        with patch.dict(os.environ, mail_env):
            queue(self.con, self.today)
            self.assertEqual(sorted(r["user_id"] for r in sent()), [2, 5])  # one digest each: PIC and uploader
            self.assertIn("[Confirm…](/?preflight=1)", sent()[0]["body"])
            queue(self.con, self.today)  # same day: nothing more
            self.assertEqual(len(sent()), 2)
            self.con.execute("INSERT INTO mail_prefs(user_id, kind, mode) VALUES (5, 'preflight', 'off')")  # from before
            for k in range(1, 12):
                before = len(sent())
                queue(self.con, self.today + datetime.timedelta(days=k))
                if len(sent()) > before:
                    days.append(k)
            self.assertEqual(days, [1, 4, 7, 10])  # the next morning, then every 3 days
            self.assertEqual({r["user_id"] for r in sent()[2:]}, {2, 5})  # this mail has no Off any more
            before = len(sent())
            queue(self.con, self.today + datetime.timedelta(days=31))  # every flight older than 30 days: no more
            self.assertEqual(len(sent()), before)

    def test_late_upload_gets_its_own_first_and_second_reminder(self):
        import datetime
        mail_env = {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org"}
        queue = self.ns["queue_preflight_reminders"]
        count = lambda: self.con.execute("SELECT COUNT(*) FROM mail_outbox WHERE user_id=2").fetchone()[0]  # noqa: E731
        with patch.dict(os.environ, mail_env):
            for k in (0, 1):
                queue(self.con, self.today + datetime.timedelta(days=k))
            self.assertEqual(count(), 2)
            self.sign_in(2)
            self.client.put("/api/flights/1/preflight", json={"completed": True})
            self.client.put("/api/flights/2/preflight", json={"completed": True})
            self.assertEqual(self.missing(2), [])
            queue(self.con, self.today + datetime.timedelta(days=4))  # nothing open: no mail
            self.assertEqual(count(), 2)

    def test_the_same_mail_asks_to_correct_a_pic_without_a_valid_qualification(self):
        import datetime
        queue = self.ns["queue_preflight_reminders"]
        self.con.execute("INSERT INTO operators(id,name,own,created_at) VALUES (1,'Our lab',1,'now')")
        self.con.execute("INSERT INTO qualification_types(id,name,requires_evidence) VALUES (901,'T-A2',0)")
        self.con.execute("INSERT INTO choice_qualifications(kind,ref,type_id) VALUES ('category','open',901)")
        self.con.execute("UPDATE logs SET start_utc=(SELECT takeoff_utc FROM flights WHERE id=1)")  # a known date
        self.con.execute("UPDATE flights SET preflight_by=2, preflight_at='2026-01-01T00:00:00Z' WHERE id=1")
        self.con.commit()
        with patch.dict(os.environ, {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org"}):
            queue(self.con, self.today)
            mails = {r["user_id"]: r for r in self.con.execute("SELECT * FROM mail_outbox WHERE kind='preflight'")}
            self.assertEqual(sorted(mails), [2, 5])
            for r in mails.values():  # flight 1 has its inspection: only its PIC is asked
                self.assertEqual(r["subject"], "Pre-flight inspection not recorded: 1 flight · PIC to check: 2 flights")
                self.assertNotIn("/?preflight=1)", r["body"])
                self.assertIn("[Correct the PIC…](/flight/1?edit=pic)", r["body"])
            self.assertIn("PIC had no valid T-A2", mails[2]["body"])
            self.assertNotIn("T-A2", mails[5]["body"])  # the uploader does not see the PIC's qualifications
            self.con.execute("INSERT INTO qualification_submissions(user_id,type_id,status,submitted_at)"
                             " VALUES (2,901,'approved','now')")
            self.con.execute("UPDATE flights SET preflight_by=2, preflight_at='2026-01-01T00:00:00Z'")
            self.con.commit()
            queue(self.con, self.today + datetime.timedelta(days=1))  # both put right: no more mail
            self.assertEqual(self.con.execute("SELECT COUNT(*) FROM mail_outbox").fetchone()[0], 2)

    def test_administrators_home_shows_flights_open_after_14_days(self):
        import datetime
        day = (self.today - datetime.timedelta(days=20)).isoformat() + "T12:00:00.000Z"
        self.sign_in(2)
        self.client.put("/api/flights/1/preflight", json={"completed": True})  # (also refreshes the logbook)
        self.con.execute("UPDATE flights SET takeoff_utc=? WHERE id=2", (day,))
        self.con.execute("UPDATE flights SET pic_user_id=NULL WHERE id=2")  # the uploader is still named
        self.con.commit()
        self.sign_in(1)
        late = self.client.get("/api/home").json["preflight_overdue"]
        self.assertEqual((late["flights"], late["days"], late["names"]), (1, 14, ["Uploader"]))
        self.sign_in(5)
        home = self.client.get("/api/home").json
        self.assertIsNone(home["preflight_overdue"])  # administrators only
        self.assertEqual(home["preflight"], 1)  # their own open flight, as uploader

    def test_visit_prompt_not_while_viewing_as_someone_else(self):
        self.assertEqual(self.missing(2, "?visit=1"), [(1, "PIC"), (2, "PIC")])
        self.sign_in(1)
        with patch.dict(os.environ, LOGDB_VIEW_AS="1"):
            self.assertEqual(self.client.post("/api/view-as/2").status_code, 200)
            self.assertEqual(self.client.get("/api/preflight/missing?visit=1").json["flights"], [])
            self.assertEqual(len(self.client.get("/api/preflight/missing").json["flights"]), 2)  # the Logbook notice

    def test_mail_shows_labelled_links(self):
        from core import mail
        body = mail.html_body("Pilot", "- 2026 · Drone: [Confirm…](https://logbook.example.org/?preflight=1) and https://x.example.org/a", False)
        self.assertIn('<a href="https://logbook.example.org/?preflight=1" style="color:#1f6feb">Confirm…</a>', body)
        self.assertIn('<a href="https://x.example.org/a"', body)
