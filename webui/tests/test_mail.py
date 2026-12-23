import os
import unittest
from unittest.mock import patch

from core import mail
from .test_historical import AgendaAppTests

MAIL_ENV = {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org",
            "LOGDB_PUBLIC_URL": "https://logs.example.org"}


class FakeSMTP:
    def __init__(self):
        self.sent = []

    def send_message(self, msg):
        self.sent.append(msg)

    def quit(self):
        pass


class MailTests(AgendaAppTests):
    def setUp(self):
        super().setUp()
        patcher = patch.dict(os.environ, MAIL_ENV)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.con.execute("UPDATE users SET email=lower(username)||'@example.org'")
        self.con.commit()
        self.smtp = FakeSMTP()

    def send(self, digests=False):
        mail.send_due(self.con, lambda: self.smtp, digests=digests)
        sent, self.smtp.sent = self.smtp.sent, []
        return sent

    def test_off_without_relay(self):
        with patch.dict(os.environ, {"LOGDB_SMTP_HOST": ""}):
            self.assertFalse(mail.notify(self.con, 2, "bookings", "s", "t"))
            self.assertFalse(self.client.get("/api/account/email").json["enabled"])
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM mail_outbox").fetchone()[0], 0)

    def test_preferences_immediate_daily_off(self):
        self.sign_in(2)
        kinds = {k["kind"]: k["mode"] for k in self.client.get("/api/account/email").json["kinds"]}
        self.assertEqual(kinds, {"account": "immediate", "expiry": "immediate", "bookings": "immediate",
                                 "booking_overlaps": "off", "booking_requests": "immediate", "reviews": "immediate",
                                 "requests": "immediate", "preflight": "daily", "incomplete": "daily"})  # no admin kind
        d = self.client.get("/api/account/email").json
        self.assertEqual([(k["kind"], k["group"]) for k in d["kinds"]],
                         [("preflight", "flights"), ("incomplete", "flights"), ("bookings", "bookings"),
                          ("booking_overlaps", "bookings"), ("booking_requests", "bookings"), ("expiry", "people"),
                          ("reviews", "people"), ("requests", "people"), ("account", "other")])
        self.assertEqual(d["groups"]["flights"], "Your flights")
        short = {k["kind"]: k["short"] for k in d["kinds"]}
        self.assertEqual((short["bookings"], short["account"]), ("Booked, changed or removed", None))
        self.assertEqual(self.client.put("/api/account/email", json={"modes": {"admin": "off"}}).status_code, 400)
        self.assertEqual(self.client.put("/api/account/email", json={"modes": {"account": "off"}}).status_code, 400)
        mail.notify(self.con, 2, "bookings", "Booked: arena", "You booked the arena.", "/agenda")
        self.con.commit()
        msg, = self.send()
        self.assertEqual((msg["To"], msg["Subject"]), ("Pilot <pic@example.org>", "Booked: arena"))
        body = msg.get_body(("plain",)).get_content()
        self.assertIn("Hello Pilot,", body)
        self.assertIn("https://logs.example.org/agenda", body)
        self.assertIn("https://logs.example.org/account?tab=email", body)
        self.assertIn("-- \nLab portal\nChange which emails", body)
        page = msg.get_body(("html",)).get_content()
        self.assertIn('href="https://logs.example.org/agenda"', page)
        self.assertIn("Open in Lab portal", page)
        with patch.dict(os.environ, {"LOGDB_MAIL_FOOTER": "MAVLab\\nFaculty of Aerospace Engineering",
                                     "LOGDB_MAIL_FROM_NAME": "MAVLab logbook"}):
            mail.notify(self.con, 2, "bookings", "Booked: bench", "You booked the bench.")
            self.con.commit()
            msg, = self.send()
            self.assertEqual(msg["From"], "MAVLab logbook <logbook@example.org>")
            self.assertIn("-- \nMAVLab\nFaculty of Aerospace Engineering\nChange which emails", msg.get_body(("plain",)).get_content())
        with patch.dict(os.environ, {"LOGDB_SITE_NAME": "MAVLab"}):
            mail.notify(self.con, 2, "bookings", "Booked: desk", "You booked the desk.")
            self.con.commit()
            msg, = self.send()
            self.assertEqual(msg["From"], "MAVLab <logbook@example.org>")  # the sender name follows the site name
        self.assertEqual(self.client.put("/api/account/email", json={"modes": {"bookings": "daily"}}).status_code, 200)
        for n in (1, 2):
            mail.notify(self.con, 2, "bookings", f"Booked {n}", f"Booking {n}.")
        self.con.commit()
        self.assertEqual(self.send(), [])            # waits for the daily summary
        msg, = self.send(digests=True)
        self.assertEqual(msg["Subject"], "Lab portal: 2 notices")
        self.assertIn("* Booked 2", msg.get_body(("plain",)).get_content())
        self.client.put("/api/account/email", json={"modes": {"bookings": "off"}})
        self.assertFalse(mail.notify(self.con, 2, "bookings", "s", "t"))

    def test_relay_failure_is_retried(self):
        mail.notify(self.con, 2, "bookings", "s", "t")
        self.con.commit()
        mail.send_due(self.con, lambda: (_ for _ in ()).throw(OSError("relay down")))
        row = self.con.execute("SELECT sent_at, attempts, error FROM mail_outbox").fetchone()
        self.assertEqual((row[0], row[1], row[2]), (None, 1, "relay down"))
        self.assertEqual(len(self.send()), 1)

    def test_setup_link_is_emailed_when_asked(self):
        self.sign_in(1)
        r = self.client.post("/api/admin/users", json={"username": "newbie", "email": "newbie@example.org",
                                                       "send_email": True}).json
        self.assertEqual(r["mailed_to"], "newbie@example.org")
        msg, = self.send()
        self.assertIn(r["setup_url"], msg.get_body(("plain",)).get_content())
        self.assertIn("Your username, to sign in with afterwards: newbie", msg.get_body(("plain",)).get_content())
        self.assertTrue(r["setup_url"].startswith("https://logs.example.org/setup/"))
        self.assertIsNone(self.client.post(f"/api/admin/users/{r['id']}/setup-link", json={}).json["mailed_to"])
        self.assertEqual(self.send(), [])

    def test_expiry_reminders_30_and_7_days_once(self):
        import datetime
        today = datetime.date(2026, 11, 1)
        self.con.execute("INSERT INTO qualification_types(id,name,requires_evidence) VALUES (7,'A2 certificate',0)")
        self.con.execute("INSERT INTO qualification_submissions(id,user_id,type_id,status,submitted_at,valid_until)"
                         " VALUES (1,2,7,'approved','now','2026-11-25')")
        self.con.commit()
        self.sign_in(1)
        self.assertEqual(self.client.put("/api/account/email", json={"modes": {"expiry_all": "immediate"}}).status_code, 200)
        mail.queue_reminders(self.con, today)
        mail.queue_reminders(self.con, today + datetime.timedelta(days=1))   # same step: not again
        sent = sorted((m["To"], m["Subject"]) for m in self.send())
        self.assertEqual(sent, [("Admin <admin@example.org>", "Pilot: A2 certificate expires on 2026-11-25"),
                                ("Pilot <pic@example.org>", "Your A2 certificate expires on 2026-11-25")])
        self.client.put("/api/account/email", json={"modes": {"expiry_all": "off"}})
        mail.queue_reminders(self.con, datetime.date(2026, 11, 18))         # 7 days before; admin copy off
        self.assertEqual([m["To"] for m in self.send()], ["Pilot <pic@example.org>"])
        self.con.execute("UPDATE qualification_submissions SET valid_until='2028-11-25'")  # renewed: no reminders
        mail.queue_reminders(self.con, datetime.date(2026, 11, 20))
        self.assertEqual(self.send(), [])

    def test_admin_books_for_someone_and_moves_it(self):
        self.con.execute("INSERT INTO booking_things(id,name) VALUES (1,'Arena')")
        self.con.commit()
        self.sign_in(1)
        body = {"thing_id": 1, "description": "Demo", "start": "2026-11-16T10:00", "end": "2026-11-16T11:00", "user_id": 2}
        bid = self.client.post("/api/bookings", json=body).json["id"]
        msg, = self.send()
        self.assertEqual((msg["To"], msg["Subject"]), ("Pilot <pic@example.org>", "Booked: Arena, Mon 16 Nov 2026 10:00–11:00"))
        self.assertIn("Admin booked Arena for you", msg.get_body(("plain",)).get_content())
        moved = {**body, "start": "2026-11-17T10:00", "end": "2026-11-17T11:00"}
        self.assertEqual(self.client.put(f"/api/bookings/{bid}", json=moved).status_code, 200)
        msg, = self.send()
        self.assertEqual((msg["To"], msg["Subject"]), ("Pilot <pic@example.org>", "Changed: your booking of Arena"))

    def test_bookings_and_admin_notices(self):
        self.con.execute("INSERT INTO booking_things(id,name,colour) VALUES (1,'Arena','#2da44e')")
        self.con.execute("INSERT INTO booking_flags(id,thing_id,label) VALUES (1,1,'Shared')")
        self.con.commit()
        self.sign_in(2)
        first = self.client.post("/api/bookings", json={"thing_id": 1, "description": "Hover tests", "start": "2026-11-16T10:00",
                                                        "end": "2026-11-16T12:00", "flags": [1]})
        self.assertEqual(first.status_code, 201, first.json)
        msg, = self.send()
        self.assertEqual(msg["Subject"], "Booked: Arena, Mon 16 Nov 2026 10:00–12:00")
        self.sign_in(3)  # overlap mails are off by default
        self.client.post("/api/bookings", json={"thing_id": 1, "description": "Early", "start": "2026-11-16T09:00",
                                                "end": "2026-11-16T10:30", "flags": [1]})
        self.assertEqual([m["To"] for m in self.send()], ["Viewer <viewer@example.org>"])
        self.sign_in(2)
        self.assertEqual(self.client.put("/api/account/email", json={"modes": {"booking_overlaps": "immediate"}})
                         .status_code, 200)
        self.sign_in(3)
        self.client.post("/api/bookings", json={"thing_id": 1, "description": "Swarm", "start": "2026-11-16T11:00",
                                                "end": "2026-11-16T13:00", "flags": [1]})
        to = sorted((m["To"], m["Subject"]) for m in self.send())
        self.assertEqual(to, [("Pilot <pic@example.org>", "Arena: Viewer booked during your booking"),
                              ("Viewer <viewer@example.org>", "Booked: Arena, Mon 16 Nov 2026 11:00–13:00")])
        self.sign_in(1)
        self.assertEqual(self.client.delete(f"/api/bookings/{first.json['id']}").status_code, 200)
        msg, = self.send()
        self.assertEqual((msg["To"], msg["Subject"]), ("Pilot <pic@example.org>", "Removed: your booking of Arena"))
        mail.notify_admins(self.con, "Log 5 failed to parse", "bad file", "/logs#log5")
        self.con.commit()
        self.assertEqual([m["To"] for m in self.send()], ["Admin <admin@example.org>"])
        with patch.dict(os.environ, {"LOGDB_MAIL_ADMIN_TO": "team@example.org"}):
            mail.notify_admins(self.con, "Log 6 failed to parse", "bad file", key="parse-error:6")
            mail.notify_admins(self.con, "Log 6 failed to parse", "bad file", key="parse-error:6")
            self.con.commit()
            msg, = self.send()
            self.assertEqual(msg["To"], "team@example.org")
            self.assertNotIn("Hello", msg.get_body(("plain",)).get_content())
            self.sign_in(1)
            self.assertNotIn("admin", [k["kind"] for k in self.client.get("/api/account/email").json["kinds"]])

    def test_new_administrator_security_notice(self):
        """Always sent at once (no mail choice or daily summary turns it off); not for other changes."""
        self.con.execute("INSERT INTO users(id,username,display_name,email,is_admin,created_at)"
                         " VALUES (6,'second','Second','second@example.org',1,'now')")
        self.con.execute("INSERT INTO mail_prefs(user_id, kind, mode) VALUES (6,'admin','off'), (1,'admin','daily')")
        self.con.commit()
        self.sign_in(1)
        self.assertEqual(self.client.put("/api/admin/users/2", json={"default_project_id": 1}).status_code, 200)
        self.assertEqual(self.client.put("/api/admin/users/3/admin", json={"is_admin": False}).status_code, 200)
        self.assertEqual(self.send(), [])
        self.assertEqual(self.client.put("/api/admin/users/2/admin", json={"is_admin": True}).status_code, 200)
        sent = self.send()
        self.assertEqual(sorted(m["To"] for m in sent), ["Admin <admin@example.org>", "Second <second@example.org>"])
        body = sent[0].get_body(("plain",)).get_content()
        self.assertEqual(sent[0]["Subject"], "Security notice: Pilot is now an administrator")
        for text in ("Pilot (username pic, email pic@example.org)", "By: Admin (admin)", "https://logs.example.org/people/2"):
            self.assertIn(text, body)
        self.assertEqual(self.client.put("/api/admin/users/2/admin", json={"is_admin": True}).status_code, 200)
        self.assertEqual(self.send(), [])  # already an administrator
        with patch.dict(os.environ, {"LOGDB_MAIL_ADMIN_TO": "team@example.org"}):
            r = self.client.post("/api/admin/users", json={"username": "boss", "email": "boss@example.org"})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(self.send(), [])
            self.assertEqual(self.client.put(f"/api/admin/users/{r.json['id']}/admin", json={"is_admin": True}).status_code, 200)
            msg, = self.send()
            self.assertEqual((msg["To"], msg["Subject"]), ("team@example.org", "Security notice: boss is now an administrator"))
            self.assertNotIn("/setup/", msg.get_body(("plain",)).get_content())

    def test_admin_mail_log(self):
        mail.notify(self.con, 2, "bookings", "Booked: arena", "You booked the arena.")
        mail.notify(self.con, 3, "bookings", "Booked: bench", "You booked the bench.")
        self.con.commit()
        mail.send_due(self.con, lambda: (_ for _ in ()).throw(OSError("relay down")))
        self.con.execute("UPDATE mail_outbox SET attempts=5 WHERE user_id=3")
        mail.notify(self.con, 2, "account", "Lab portal: set a new password", "https://x/setup/secret")
        self.con.commit()
        self.send()
        self.assertEqual(self.client.get("/api/admin/mail").status_code, 403)
        self.assertEqual(self.client.get("/api/admin/server").status_code, 403)
        self.sign_in(1)
        log = self.client.get("/api/admin/mail").json
        self.assertEqual([(m["to"], m["status"]) for m in log["mails"]],
                         [("Pilot <pic@example.org>", "sent"), ("Viewer <viewer@example.org>", "failed"),
                          ("Pilot <pic@example.org>", "sent")])
        self.assertEqual(self.client.get("/api/admin/mail?status=failed").json["total"], 1)
        self.con.execute("UPDATE mail_outbox SET body='' WHERE kind='account' AND sent_at IS NOT NULL")
        self.con.commit()
        body = self.client.get(f"/api/admin/mail/{log['mails'][0]['id']}").json["body"]
        self.assertNotIn("secret", body)
        server = self.client.get("/api/admin/server").json  # the Server tab of Statistics
        self.assertEqual((server["mail"]["failed"], server["mail"]["waiting"]), (1, 0))
        self.assertIsNotNone(server["mail"]["last_sent"])
        self.assertEqual(server["activity"]["parse_errors"], 0)
        self.assertEqual({k: server["activity"][k] for k in ("flights", "files", "planned")}, {"flights": 0, "files": 0, "planned": 0})
        self.assertEqual(server["activity"]["waiting"], {"bookings": 0, "plans": 0, "qualifications": 0})


class AccessMarkupTests(unittest.TestCase):
    def test_bold_bullets_and_indent_only_in_access_mails(self):
        body = ("Please request:\n  **062-MAVLab <PhD>**\n  Rooms: L0.44\n\n- one\n- **two**\n\n"
                + mail.DETAILS + "\nPerson: Jan")
        page = mail.html_body("MAVLab", body, "access")
        self.assertIn('<div style="margin:0 0 6px 24px"><strong>062-MAVLab &lt;PhD&gt;</strong></div>', page)
        self.assertIn("<li style=\"margin:0 0 4px\"><strong>two</strong></li>", page)
        self.assertIn("Person:", page)
        self.assertNotIn("**", page)
        self.assertIn("**", mail.html_body("MAVLab", "a **b**", "bookings"))


class GroupTests(unittest.TestCase):
    def test_module_group_and_admin_group_order(self):
        kinds, group = dict(mail.KINDS), dict(mail.GROUP)
        try:
            mail.add_kind("x_own", ("X", "Own group.", ("immediate", "off"), "immediate", False), group="Robots")
            mail.add_kind("x_old", ("Y", "Decide.", ("immediate", "off"), "immediate", False), group="decisions")
            self.assertEqual((mail.group_of("x_own"), mail.group_of("x_old"), mail.group_of("expiry_all"),
                              mail.group_of("expiry")), ("Robots", "other", "admin", "people"))
            user = {"id": 1, "is_admin": True}
            con = unittest.mock.MagicMock()
            con.execute.return_value.fetchall.return_value = []
            order = [k["group"] for k in mail.preferences(con, user)]
            seen = list(dict.fromkeys(order))
            self.assertEqual(seen[0], "flights")
            self.assertEqual(seen[-3:], ["Robots", "other", "admin"])
            self.assertEqual(len(seen), len(set(seen)))  # each group in one block
        finally:
            mail.KINDS, mail.GROUP = kinds, group
