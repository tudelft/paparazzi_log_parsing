"""Who may read or change what: administration routes that need a browser session, Outdoor operations for people who
may not see or were not approved for it, and pages in a frame of another site."""
import json
import re
from pathlib import Path

from core import mail
from modules.agenda import schema
from .test_historical import AppTests
from .test_operations import DAY, OperationsAppTests

LINK = "https://logs.example.org/setup/one-time"


class BrowserSessionTests(AppTests):
    def account_mail(self, **columns):
        mail_id = self.con.execute("INSERT INTO mail_outbox(user_id, kind, subject, body, created_at)"
                                   " VALUES (2, 'account', 'Set a password', ?, 'now')", (LINK,)).lastrowid
        for column, value in columns.items():
            self.con.execute(f"UPDATE mail_outbox SET {column}=? WHERE id=?", (value, mail_id))
        self.con.commit()
        return mail_id

    def test_account_routes_refuse_every_key(self):
        mail_id = self.account_mail()
        self.sign_in(1)
        key = self.client.post("/api/keys", json={"name": "all", "scopes": ["read", "admin"]}).json["key"]
        old_key = self.client.post("/api/keys", json={"name": "old", "scopes": ["read"]}).json["key"]
        self.con.execute("UPDATE api_keys SET scopes=NULL, read_only=0 WHERE name='old'")  # a full key from before
        self.con.commit()
        with self.client.session_transaction() as session:
            session.clear()
        for bearer in (key, old_key):
            headers = {"Authorization": "Bearer " + bearer}
            alias = {"user_id": 2, "alias": "Someone"}
            answers = [self.client.get("/api/admin/people", headers=headers),
                       self.client.get(f"/api/admin/mail/{mail_id}", headers=headers),
                       self.client.post("/api/admin/aliases", headers=headers, json=alias),
                       self.client.delete("/api/admin/aliases", headers=headers, json=alias)]
            self.assertEqual([a.status_code for a in answers], [403] * 4)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM user_aliases WHERE alias='Someone'").fetchone()[0], 0)

    def test_the_link_of_an_account_mail_is_not_shown(self):
        mail_id = self.account_mail()
        self.sign_in(1)
        answer = self.client.get(f"/api/admin/mail/{mail_id}")
        self.assertEqual(answer.status_code, 200)
        self.assertNotIn("one-time/", answer.json["body"])
        self.assertNotIn(LINK, answer.json["body"])

    def test_sent_and_failed_account_mails_lose_their_text(self):
        waiting = self.account_mail(attempts=1)
        sent = self.account_mail(sent_at="now")
        failed = self.account_mail(attempts=mail.MAX_ATTEMPTS)
        mail.clear_account_bodies(self.con)
        bodies = dict(self.con.execute("SELECT id, body FROM mail_outbox").fetchall())
        self.assertEqual(bodies, {waiting: LINK, sent: "", failed: ""})


class FrameTests(AppTests):
    def test_pages_only_in_our_own_frames(self):
        self.sign_in(2)
        for page in ("/", "/cli-login", "/account"):
            answer = self.client.get(page)
            self.assertEqual((answer.status_code, answer.headers.get("Content-Security-Policy")),
                             (200, "frame-ancestors 'self'"), page)
        self.assertNotIn("Content-Security-Policy", self.client.get("/api/me").headers)

    def test_allow_is_not_focused_and_waits(self):
        page = (Path(__file__).parent.parent / "static" / "cli-login.html").read_text(encoding="utf-8")
        self.assertNotIn("$('allow').focus()", page)
        self.assertTrue(re.search(r"function holdAllow\(\) \{[^}]*\$\('allow'\)\.disabled = true;", page))


class OperationsAccessTests(OperationsAppTests):
    def rules(self, type_id, needs_approval=False, seen_by="viewing"):
        answer = self.client.put(f"/api/admin/booking-things/{self.item_id()}", json={
            "name": "Outdoor operations", "qualification_for": seen_by,
            "rules": [{"type_id": type_id, "needs_approval": needs_approval}]})
        self.assertEqual(answer.status_code, 200, answer.json)

    def prepare(self, **body):
        return self.client.post("/api/operations/prepare", json={
            "place_id": 1, "start": f"{DAY}T10:00", "end": f"{DAY}T14:00", **body})

    def category_of(self, flight_id):
        rows = self.client.get("/api/logbook").json
        row = next(r for r in rows if r["flight_id"] == flight_id)
        return row["category"], (row["pic_user"] or {}).get("id")

    def test_checks_have_no_number_or_end_date(self):
        type_id = self.qualification("A1/A3", user_id=2, until="2099-05-06")
        self.con.execute("UPDATE qualification_submissions SET number='NLD-RP-123'")
        self.con.commit()
        self.rules(type_id, seen_by="booking")
        self.sign_in(2)
        slot = self.plan().json["id"]
        self.sign_in(5)
        for answer in (self.prepare(pic_id=2), self.client.get(f"/api/operations/{slot}")):
            self.assertEqual(answer.status_code, 200)
            self.assertIn(f"valid on {DAY}", answer.text)
            self.assertNotIn("NLD-RP-123", answer.text)
            self.assertNotIn("2099-05-06", answer.text)

    def test_stored_checks_lose_number_and_end_date(self):
        details = ["No. NLD-RP-123 · until 2099-05-06", "No. X 1 · no end date", "until 2099-05-06", "no end date",
                   "ended 2020-01-02, before 2020-02-03", "none valid on 2020-02-03", "Ready", "not set"]
        self.sign_in(2)
        team = self.plan().json["team_id"]
        self.con.execute("UPDATE operation_teams SET preparation=? WHERE id=?", (
            json.dumps({"checks": [{"what": "x", "detail": d} for d in details], "notam": {"checked": True}}), team))
        for _ in range(2):  # a second run changes nothing
            schema.shorten_checks(self.con)
            stored = json.loads(self.con.execute("SELECT preparation FROM operation_teams").fetchone()[0])
            self.assertEqual([c["detail"] for c in stored["checks"]], [
                "valid", "valid", "valid", "valid", "ended before 2020-02-03", "none valid on 2020-02-03", "Ready",
                "not set"])
            self.assertEqual(stored["notam"], {"checked": True})

    def test_hidden_operations_are_not_found(self):
        self.rules(self.qualification("A1/A3", user_id=2))
        self.sign_in(2)
        slot = self.plan(crew=[3]).json["id"]
        for user_id, status in ((5, 404), (2, 200), (1, 200)):
            self.sign_in(user_id)
            self.assertEqual([a.status_code for a in (
                self.client.get("/api/operations/options"), self.prepare(),
                self.client.get(f"/api/operations/{slot}"))], [status] * 3, user_id)
        self.sign_in(3)  # crew of the slot: that slot only
        self.assertEqual(self.client.get(f"/api/operations/{slot}").status_code, 200)
        self.assertEqual(self.prepare().status_code, 404)

    def test_a_rejected_team_does_not_move_the_slot_of_another(self):
        self.sign_in(2)
        slot = self.plan().json["id"]
        self.sign_in(5)
        team = self.client.post(f"/api/operations/{slot}/teams", json={"projects": [1]}).json["team_id"]
        self.con.execute("UPDATE operation_teams SET status='rejected' WHERE id=?", (team,))
        self.con.commit()
        times = {"start": f"{DAY}T11:00", "end": f"{DAY}T12:00"}
        self.assertFalse(self.client.get(f"/api/operations/{slot}").json["can_move"])
        self.assertEqual(self.client.put(f"/api/operations/{slot}", json=times).status_code, 403)
        self.sign_in(2)
        self.assertEqual(self.client.put(f"/api/operations/{slot}", json=times).status_code, 200)

    def test_only_approved_teams_set_flight_fields(self):
        self.sign_in(2)
        waiting = self.plan(pic_id=3, crew=[2], drones=[1], category="open").json["team_id"]
        self.flight(11, "10:30")  # no PIC in the log, uploaded by the crew of the team
        self.con.execute("UPDATE operation_teams SET category='luc'")
        self.con.commit()
        self.assertEqual(self.category_of(11), ("luc", 3))
        self.con.execute("UPDATE operation_teams SET status='pending'")
        self.con.commit()
        self.assertEqual(self.category_of(11), (None, 2))
        # a waiting team does not keep the flight from an approved one, also not by a link made by hand
        slot = self.con.execute("SELECT booking_id FROM operation_teams WHERE id=?", (waiting,)).fetchone()[0]
        approved = self.client.post(f"/api/operations/{slot}/teams", json={"projects": [1], "pic_id": 4, "crew": [2]})
        self.assertEqual(approved.status_code, 201, approved.json)
        self.assertEqual(self.category_of(11)[1], 4)
        linked = self.client.post(f"/api/operations/teams/{waiting}/flights", json={"flight_id": 11, "action": "link"})
        self.assertEqual(linked.status_code, 200, linked.json)
        self.assertEqual(self.category_of(11)[1], 4)
