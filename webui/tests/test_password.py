import ast
import sqlite3
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from flask import Flask, abort, g, jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

import accounts
import db
import web


def use_accounts(test, app, now):
    """The routes of accounts.py on a test app, with the test's database, time and failed sign-ins (test.failures)."""
    failures = lambda: getattr(test, "failures", [])  # noqa: E731 - read when called: tests replace the list
    for patcher in (patch.multiple(web, _connect=lambda: test.con, now=lambda: now),
                    patch.multiple(accounts, too_many_failures=lambda key: len(failures()) >= 8,
                                   note_failure=lambda key: failures().append(key))):
        patcher.start()
        test.addCleanup(patcher.stop)
    accounts.routes.register(app)


class PasswordTests(unittest.TestCase):
    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.executescript(db.SCHEMA)
        for uid, provider in ((1, "local"), (2, "saml")):
            self.con.execute(
                "INSERT INTO users(id, username, provider, password_hash, created_at) VALUES (?,?,?,?,?)",
                (uid, provider, provider, generate_password_hash("old-password"), "2026-01-01"))
        self.con.execute(
            "INSERT INTO password_setup_tokens(user_id, token_hash, created_at, expires_at) VALUES (1,'token','now','later')")
        self.con.commit()
        self.uid, self.admin, self.key = 1, False, False
        self.failures = []
        self.app = Flask(__name__)

        @self.app.before_request
        def user():
            g.user = self.con.execute("SELECT * FROM users WHERE id=?", (self.uid,)).fetchone()
            g.via_key = self.key

        def session_required():
            if self.key:
                abort(403)

        def admin_required():
            session_required()
            if not self.admin:
                abort(403)

        namespace = dict(app=self.app, request=request, jsonify=jsonify, g=g, conn=lambda: self.con,
                         session_required=session_required, admin_required=admin_required, now=lambda: "now",
                         issue_setup_token=lambda con, uid: ("new-token", "later"),
                         setup_url=lambda token: "/setup/" + token, db=db)
        use_accounts(self, self.app, "now")
        tree = ast.parse((Path(__file__).resolve().parents[1] / "app.py").read_text())
        names = {"admin_new_setup_link", "admin_remove_password"}
        nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
        self.assertEqual(len(nodes), len(names))
        exec(compile(ast.Module(body=nodes, type_ignores=[]), "app.py", "exec"), namespace)
        self.client = self.app.test_client()

    def tearDown(self):
        self.con.close()

    def change(self, **kwargs):
        return self.client.post("/api/account/password",
                                json={"current_password": "old-password", "password": "new-password", **kwargs})

    def test_change_and_invalidate_setup_links(self):
        self.assertEqual(self.change().status_code, 200)
        row = self.con.execute("SELECT password_hash FROM users WHERE id=1").fetchone()
        self.assertTrue(check_password_hash(row[0], "new-password"))
        self.assertFalse(check_password_hash(row[0], "old-password"))
        self.assertIsNotNone(self.con.execute("SELECT used_at FROM password_setup_tokens").fetchone()[0])

    def test_validation_and_wrong_current_password(self):
        for password in ("short", None, 42, "x" * 1025):
            self.assertEqual(self.change(password=password).status_code, 400)
        self.assertEqual(self.change(current_password="wrong").status_code, 403)
        self.assertEqual(len(self.failures), 1)
        self.failures = [1] * 8
        self.assertEqual(self.change().status_code, 429)

    def test_saml_and_keys_cannot_change_password(self):
        self.uid = 2
        self.assertEqual(self.change().status_code, 403)
        self.uid, self.key = 1, True
        self.assertEqual(self.change().status_code, 403)

    def test_admin_reset_permissions_and_local_filter(self):
        self.assertEqual(self.client.post("/api/admin/users/1/setup-link").status_code, 403)
        self.admin = True
        self.assertEqual(self.client.post("/api/admin/users/1/setup-link").status_code, 200)
        self.assertEqual(self.client.post("/api/admin/users/2/setup-link").status_code, 403)
        self.assertEqual(self.client.post("/api/admin/users/999/setup-link").status_code, 404)
        self.key = True
        self.assertEqual(self.client.post("/api/admin/users/1/setup-link").status_code, 403)

    def test_remove_password_keeps_profile_and_invalidates_links(self):
        self.admin = True
        response = self.client.delete("/api/admin/users/1/password")
        self.assertEqual(response.status_code, 200)
        row = self.con.execute("SELECT * FROM users WHERE id=1").fetchone()
        self.assertIsNone(row["password_hash"])
        self.assertEqual(row["username"], "local")
        self.assertEqual(row["provider"], "local")
        self.assertIsNotNone(self.con.execute("SELECT used_at FROM password_setup_tokens").fetchone()[0])

    def test_remove_password_permissions_and_last_admin(self):
        self.assertEqual(self.client.delete("/api/admin/users/1/password").status_code, 403)
        self.admin, self.key = True, True
        self.assertEqual(self.client.delete("/api/admin/users/1/password").status_code, 403)
        self.key = False
        self.assertEqual(self.client.delete("/api/admin/users/2/password").status_code, 400)
        self.assertEqual(self.client.delete("/api/admin/users/999/password").status_code, 404)
        self.con.execute("UPDATE users SET is_admin=1 WHERE id=1")
        self.con.commit()
        self.assertEqual(self.client.delete("/api/admin/users/1/password").status_code, 400)
        self.con.execute("UPDATE users SET is_admin=1 WHERE id=2")
        self.con.commit()
        self.assertEqual(self.client.delete("/api/admin/users/1/password").status_code, 200)


    def test_linked_sso_counts_as_a_login_method(self):
        # another admin that is a local account without a password but has since signed in with SSO
        self.admin = True
        self.con.execute("UPDATE users SET is_admin=1 WHERE id=1")
        self.con.execute("UPDATE users SET is_admin=1, provider='local', password_hash=NULL, subject='sso-2' WHERE id=2")
        self.con.commit()
        self.assertEqual(self.client.delete("/api/admin/users/1/password").status_code, 200)


class PasswordUntilTests(unittest.TestCase):
    """Per-person end date of the password sign-in (users.password_until): /login refuses it, SSO is not involved."""

    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.executescript(db.SCHEMA)
        for uid, provider in ((1, "local"), (2, "saml")):
            self.con.execute("INSERT INTO users(id, username, provider, password_hash, created_at) VALUES (?,?,?,?,?)",
                             (uid, f"u{uid}", provider, generate_password_hash("pw-1234567"), "2026-01-01"))
        self.con.commit()
        self.key = False
        self.app = Flask(__name__)
        self.app.secret_key = "test"

        @self.app.before_request
        def user():
            g.user = self.con.execute("SELECT * FROM users WHERE id=1").fetchone()
            g.via_key = self.key

        def session_required():
            if self.key:
                abort(403)

        namespace = dict(app=self.app, request=request, jsonify=jsonify, g=g, session=session, conn=lambda: self.con,
                         session_required=session_required, admin_required=session_required,
                         now=lambda: "2026-06-15T12:00:00Z", datetime=datetime,
                         password_ended=accounts.password_ended, user_public=accounts.user_public,
                         generate_password_hash=generate_password_hash)
        use_accounts(self, self.app, "2026-06-15T12:00:00Z")
        tree = ast.parse((Path(__file__).resolve().parents[1] / "app.py").read_text())
        names = {"admin_update_user"}
        nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
        self.assertEqual(len(nodes), len(names))
        exec(compile(ast.Module(body=nodes, type_ignores=[]), "app.py", "exec"), namespace)
        self.client = self.app.test_client()

    def tearDown(self):
        self.con.close()

    def login(self):
        return self.client.post("/login", json={"username": "u1", "password": "pw-1234567"}).status_code

    def until(self, value, uid=1):
        return self.client.put(f"/api/admin/users/{uid}", json={"password_until": value}).status_code

    def test_end_date_is_inclusive_and_can_be_cleared(self):
        self.assertEqual(self.login(), 200)
        self.assertEqual(self.until("2026-06-15"), 200)
        self.assertEqual(self.login(), 200)
        self.assertEqual(self.until("2026-06-14"), 200)
        self.assertEqual(self.login(), 403)
        self.assertEqual(self.until(None), 200)
        self.assertEqual(self.login(), 200)

    def test_validation_and_api_keys(self):
        for bad in ("2026-13-01", "15-06-2026", "2026-6-1", 42):
            self.assertEqual(self.until(bad), 400)
        self.assertEqual(self.until("2026-01-01", uid=2), 400)  # TU Delft only: managed by the identity provider
        self.assertEqual(self.until("2026-01-01", uid=999), 404)
        self.key = True
        self.assertEqual(self.until("2026-01-01"), 403)

    def test_last_admin_keeps_a_login_method(self):
        self.con.execute("UPDATE users SET is_admin=1 WHERE id=1")
        self.con.commit()
        self.assertEqual(self.until("2027-01-01"), 400)
        self.assertEqual(self.until(None), 200)  # clearing is always allowed
        self.con.execute("UPDATE users SET subject='sso-1' WHERE id=1")  # TU Delft sign-in still works
        self.con.commit()
        self.assertEqual(self.until("2027-01-01"), 200)
        self.con.execute("UPDATE users SET subject=NULL, password_until=NULL WHERE id=1")
        self.con.execute("UPDATE users SET is_admin=1, password_until='2026-01-01' WHERE id=2")  # ended: not a way in
        self.con.commit()
        self.assertEqual(self.until("2027-01-01"), 400)
        self.con.execute("UPDATE users SET subject='sso-2' WHERE id=2")
        self.con.commit()
        self.assertEqual(self.until("2027-01-01"), 200)


if __name__ == "__main__":
    unittest.main()
