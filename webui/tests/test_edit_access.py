"""Who may change or read what of flights, logs and files of other people and projects."""
import json
import os
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote

from .test_historical import AgendaAppTests, AppTests
from .test_operations import OperationsAppTests


class LogsAndFlightsTests(AppTests):
    """Users: 2 Pilot (full), 3 Viewer (view) and 5 Uploader (add) in project 1; 4 Outsider."""

    def setUp(self):
        super().setUp()
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,log_path,status,uploaded_at,uploaded_by,project_id,"
                         "log_type) VALUES (1,'a.data','sha','a.data.gz','a.log.gz','done','now',1,1,'gcs')")
        self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id) VALUES (1,1,1,'Drone',7)")
        self.con.executemany("INSERT INTO flights(id,aircraft_id,idx,takeoff_utc,verdict,project_id)"
                             " VALUES (?,1,?,'2020-01-01T10:00:00.000Z','flight',?)", [(10, 1, None), (11, 2, 2)])
        self.con.commit()

    def upload(self, content, name="notes.txt"):
        metadata = {"filename": name, "targets": [{"kind": "flight", "id": 10}]}
        answer = self.client.post("/api/attachments", data=content, content_type="application/octet-stream",
                                  headers={"X-Attachment-Metadata": quote(json.dumps(metadata))})
        self.assertIn(answer.status_code, (200, 201), answer.json)
        return answer.json

    def current_files(self):
        return [r[0] for r in self.con.execute(
            "SELECT attachment_id FROM attachment_links WHERE superseded_by IS NULL ORDER BY attachment_id")]

    def test_bulk_edit_leaves_linked_records_of_other_projects(self):
        operator = self.con.execute("INSERT INTO operators(name,created_at) VALUES ('Partner','now')").lastrowid
        self.con.commit()
        records = []
        self.sign_in(1)
        for project in (1, 2):
            records.append(self.create(project_id=project, reference=f"Book {project}").json["id"])
            self.con.execute("INSERT INTO flight_links(record_id,log_id,ac_id,idx,takeoff_utc,same,origin,created_at)"
                             " VALUES (?,1,7,1,'2020-01-01T10:00:00.000Z',1,'manual','now')", (records[-1],))
            self.con.commit()
        self.sign_in(2)
        answer = self.client.put("/api/logbook/records", json={"record_keys": ["log:10"], "operator_id": operator})
        self.assertEqual(answer.status_code, 200, answer.json)
        stored = dict(self.con.execute("SELECT id, operator_id FROM flight_records").fetchall())
        self.assertEqual(stored, {records[0]: operator, records[1]: None})

    def test_upload_access_does_not_replace_files_of_others(self):
        for name in ("notes.txt", "a__transcript.json"):
            with self.subTest(name):
                self.con.execute("DELETE FROM attachment_links")
                self.con.commit()
                self.sign_in(2)
                first = self.upload(b"first " + name.encode(), name)["id"]
                self.sign_in(5)
                own = self.upload(b"second " + name.encode(), name)
                self.assertEqual(own["replaces"], [])
                self.assertEqual(self.current_files(), [first, own["id"]])
                newer = self.upload(b"third " + name.encode(), name)  # their own file they do replace
                self.assertEqual([f["id"] for f in newer["replaces"]], [own["id"]])
                self.assertEqual(self.current_files(), [first, newer["id"]])
                self.sign_in(2)
                last = self.upload(b"fourth " + name.encode(), name)
                self.assertEqual(self.current_files(), [last["id"]])

    def test_upload_access_does_not_bring_back_an_earlier_version_of_others(self):
        self.sign_in(2)
        self.upload(b"first")
        newer = self.upload(b"second")["id"]
        self.sign_in(5)
        self.assertTrue(self.upload(b"first")["duplicate"])
        self.assertEqual(self.current_files(), [newer])

    def test_reparse_needs_edit_or_being_the_uploader(self):
        jobs = patch.object(self.ns["jobs"], "put")
        jobs.start()
        self.addCleanup(jobs.stop)
        for user_id, status in ((4, 404), (3, 403), (5, 403), (2, 200), (1, 200)):
            self.con.execute("UPDATE logs SET status='done'")
            self.con.commit()
            self.sign_in(user_id)
            if status != 404:
                self.assertEqual(self.client.get("/api/logs/1").json["can_reparse"], status == 200, user_id)
                self.assertEqual(self.client.get("/api/logs").json["logs"][0]["can_reparse"], status == 200, user_id)
            self.assertEqual(self.client.post("/api/logs/1/reparse").status_code, status, user_id)
        self.con.execute("INSERT INTO log_uploaders(log_id,user_id,uploaded_at) VALUES (1,5,'now')")
        self.con.execute("UPDATE logs SET status='done'")
        self.con.commit()
        self.sign_in(5)
        self.assertEqual(self.client.post("/api/logs/1/reparse").status_code, 200)

    def test_path_and_messages_follow_the_project_of_the_flight(self):
        path = patch.dict(self.ns, flight_path=lambda *args: [])
        path.start()
        self.addCleanup(path.stop)
        for url in ("/api/flights/%d/path", "/api/flights/%d/messages"):
            self.sign_in(3)  # project 1: the log's, not that of flight 11
            self.assertNotEqual(self.client.get(url % 10).status_code, 404, url)
            self.assertEqual(self.client.get(url % 11).status_code, 404, url)
        self.con.execute("INSERT INTO project_members(project_id,user_id,role) VALUES (2,4,'view')")
        self.con.commit()
        self.sign_in(4)  # project 2: that of flight 11 only
        self.assertEqual(self.client.get("/api/flights/11/path").status_code, 200)
        self.assertEqual(self.client.get("/api/flights/10/path").status_code, 404)

    def test_actuators_list_only_visible_flights(self):
        self.con.execute("UPDATE drones SET manager_id=2")
        self.con.commit()
        for user_id, flights in ((2, [10]), (1, [10, 11])):
            self.sign_in(user_id)
            listed = self.client.get("/api/drones/1/actuators").json["flights"]
            self.assertEqual(sorted(f["id"] for f in listed), flights)


class PersonalDataTests(AgendaAppTests):
    def test_profile_and_sign_in_data_refuse_keys(self):
        self.sign_in(1)
        key = self.client.post("/api/keys", json={"name": "all", "scopes": ["read", "admin"]}).json["key"]
        urls = ("/api/admin/users/2/sso", "/api/users/2/profile")
        with patch.dict(os.environ, LOGDB_PERSON_PROFILE="1"):
            self.assertEqual([self.client.get(url).status_code for url in urls], [200, 200])
            with self.client.session_transaction() as session:
                session.clear()
            headers = {"Authorization": "Bearer " + key}
            self.assertEqual([self.client.get(url, headers=headers).status_code for url in urls], [403, 403])

    def test_the_calendar_link_is_out_of_reach_while_viewing_as(self):
        url = "/api/bookings/calendar"
        self.sign_in(2)
        token = self.client.post(url).json["token"]
        with patch.dict(os.environ, LOGDB_VIEW_AS="1"):
            self.sign_in(1)
            self.assertEqual(self.client.post("/api/view-as/2").status_code, 200)
            for call in (self.client.get, self.client.post, self.client.delete):
                answer = call(url)
                self.assertEqual(answer.status_code, 403)
                self.assertNotIn(token, answer.text)
        self.assertEqual(self.con.execute("SELECT token FROM calendar_tokens WHERE user_id=2").fetchone()[0], token)

    def test_login_shows_no_text_from_its_link(self):
        page = (Path(__file__).parent.parent / "static" / "login.html").read_text(encoding="utf-8")
        self.assertNotIn(": q.get('error')", page)
        self.assertNotIn("textContent = q.get(", page)


class LinkFlightTests(OperationsAppTests):
    def link(self, team, flight, action="link"):
        return self.client.post(f"/api/operations/teams/{team}/flights",
                                json={"flight_id": flight, "action": action}).status_code

    def test_a_team_links_flights_it_flew_or_its_pic_may_edit(self):
        self.sign_in(5)  # Upload in project 1: sees its flights, edits none
        team = self.plan(crew=[3]).json["team_id"]
        self.flight(11, "10:30", pic=4)
        self.flight(12, "11:30", pic=3)
        self.assertEqual(self.link(team, 11), 403)
        self.assertEqual(self.link(team, 11, "unlink"), 200)  # keeps it out of their own team
        self.assertEqual(self.link(team, 12), 200)  # flown by its crew
        self.sign_in(1)
        self.assertEqual(self.link(team, 11), 200)

    def test_a_flight_linked_to_another_team_stays_there(self):
        self.sign_in(5)
        theirs = self.plan().json["team_id"]
        self.sign_in(2)
        mine = self.plan(start="2099-06-02T10:00", end="2099-06-02T11:00").json["team_id"]
        self.flight(11, "10:30", pic=5)
        self.sign_in(5)
        self.assertEqual(self.link(theirs, 11), 200)
        self.sign_in(2)  # may edit the flight, but the link is of the other team
        self.assertEqual(self.link(mine, 11), 403)
        self.sign_in(1)
        self.assertEqual(self.link(mine, 11), 200)
        self.sign_in(2)
        self.assertEqual(self.link(mine, 11), 200)  # again, now their own
