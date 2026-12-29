"""Browser sessions: what ends them, and how long they last (accounts.start_session, end_sessions, session_user)."""
import os
import sqlite3
import tempfile
import time
from unittest.mock import patch

from werkzeug.security import generate_password_hash

from accounts import accounts
from accounts import people
from core import db
from .test_historical import AppTests

PASSWORD, NEW_PASSWORD = "a long password", "another long password"


class SessionTests(AppTests):
    def setUp(self):
        super().setUp()
        self.con.execute("UPDATE users SET password_hash=?", (generate_password_hash(PASSWORD),))
        self.con.commit()
        self.client = self.app.test_client()

    def browser(self, username="pic", password=PASSWORD):
        client = self.app.test_client()
        response = client.post("/login", json={"username": username, "password": password})
        self.assertEqual(response.status_code, 200, response.json)
        return client

    def signed_in(self, client):
        return client.get("/api/me").status_code == 200

    def test_password_change_signs_out_the_other_browsers(self):
        here, elsewhere, other_person = self.browser(), self.browser(), self.browser("viewer")
        response = here.post("/api/account/password", json={"current_password": PASSWORD, "password": NEW_PASSWORD})
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual([self.signed_in(c) for c in (here, elsewhere, other_person)], [True, False, True])
        self.assertTrue(self.signed_in(self.browser(password=NEW_PASSWORD)))

    def test_reset_link_signs_out_when_it_is_used(self):
        client = self.browser()
        token = people.issue_setup_token(self.con, 2)[0]
        self.con.commit()
        self.assertTrue(self.signed_in(client))
        self.assertEqual(self.client.post(f"/api/setup/{token}", json={"password": NEW_PASSWORD}).status_code, 200)
        self.assertFalse(self.signed_in(client))

    def test_sign_out_everywhere(self):
        here, elsewhere, other_person = self.browser(), self.browser(), self.browser("viewer")
        self.assertEqual(here.post("/api/account/sign-out-everywhere").status_code, 200)
        self.assertEqual([self.signed_in(c) for c in (here, elsewhere, other_person)], [False, False, True])
        self.assertTrue(self.signed_in(self.browser()))

    def test_sign_out_everywhere_is_the_persons_own_step(self):
        person, admin = self.browser(), self.browser("admin")
        with patch.dict("os.environ", LOGDB_VIEW_AS="1"):
            self.assertEqual(admin.post("/api/view-as/2").status_code, 200)
            self.assertEqual(admin.post("/api/account/sign-out-everywhere").status_code, 403)
        self.assertTrue(self.signed_in(person))

    def test_removing_a_sign_in_signs_the_person_out(self):
        self.con.execute("UPDATE users SET subject='tudelft-id' WHERE id=2")
        self.con.commit()
        admin, other_person = self.browser("admin"), self.browser("viewer")
        for sign_in in ("sso", "password"):  # after removing the first, the password still signs in again
            person = self.browser()
            response = admin.delete(f"/api/admin/users/2/{sign_in}")
            self.assertEqual(response.status_code, 200, response.json)
            self.assertEqual([self.signed_in(c) for c in (person, admin, other_person)], [False, True, True], sign_in)

    def test_moving_the_tu_delft_sign_in_signs_the_old_account_out(self):
        self.con.execute("UPDATE users SET subject='tudelft-id' WHERE id=2")
        self.con.commit()
        admin, old, target = self.browser("admin"), self.browser(), self.browser("viewer")
        viewer_id = self.con.execute("SELECT id FROM users WHERE username='viewer'").fetchone()[0]
        response = admin.post("/api/admin/users/2/sso-move", json={"to": viewer_id})
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual([self.signed_in(c) for c in (old, admin, target)], [False, True, True])

    def test_refused_removal_leaves_the_session(self):
        admin = self.browser("admin")  # the only administrator
        self.assertEqual(admin.delete("/api/admin/users/1/password").status_code, 400)
        self.assertTrue(self.signed_in(admin))

    def test_sign_in_ends_after_the_maximum_even_when_used(self):
        client = self.browser()
        for days, expected in ((accounts.SESSION_MAX_DAYS - 1, True), (accounts.SESSION_MAX_DAYS + 1, False)):
            with client.session_transaction() as session:
                session["since"] = int(time.time()) - days * 86400
            self.assertEqual(self.signed_in(client), expected, days)

    def test_session_without_or_with_a_wrong_key_is_refused(self):
        for key in (None, "", "wrong"):
            client = self.browser()
            with client.session_transaction() as session:
                session["key"] = key
            self.assertFalse(self.signed_in(client), key)
        self.con.execute("UPDATE users SET session_key=NULL WHERE id=2")
        self.con.commit()
        with client.session_transaction() as session:
            session.update(uid=2, key="", since=int(time.time()))
        self.assertFalse(self.signed_in(client))

    def test_session_of_a_deleted_account_is_not_one_of_the_next(self):
        client = self.browser("uploader")
        self.con.execute("DELETE FROM project_members WHERE user_id=5")
        self.con.execute("DELETE FROM users WHERE id=5")
        new = self.con.execute("INSERT INTO users(username,password_hash,created_at) VALUES ('new',?,'now')",
                               (generate_password_hash(PASSWORD),)).lastrowid
        self.con.commit()
        self.assertEqual(new, 5)  # the same id
        with client.session_transaction() as session:
            before = dict(session)
        self.assertTrue(self.signed_in(self.browser("new")))
        with client.session_transaction() as session:
            session.update(before)
        self.assertFalse(self.signed_in(client))

    def test_key_is_not_shown(self):
        admin = self.browser("admin")
        self.browser()
        keys = [r[0] for r in self.con.execute("SELECT session_key FROM users WHERE session_key IS NOT NULL")]
        self.assertEqual(len(keys), 2)
        for path in ("/api/me", "/api/admin/users", "/api/people", "/api/detail/people/2", "/api/people-directory"):
            text = admin.get(path).get_data(as_text=True)
            self.assertFalse([k for k in keys if k in text], path)

    def test_migration_adds_the_column(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "logs.db")
            db.init(path)
            con = sqlite3.connect(path)
            self.addCleanup(con.close)
            for trigger in con.execute("SELECT name FROM sqlite_master WHERE type='trigger'").fetchall():
                con.execute(f'DROP TRIGGER "{trigger[0]}"')
            con.execute("ALTER TABLE users DROP COLUMN session_key")
            con.execute("INSERT INTO users(id,username,created_at) VALUES (1,'a','now')")
            con.commit()
            db.init(path)
            self.assertIsNone(con.execute("SELECT session_key FROM users").fetchone()[0])
            con.execute("UPDATE users SET session_key='kept'")
            con.commit()
            db.init(path)
            self.assertEqual(con.execute("SELECT session_key FROM users").fetchone()[0], "kept")
