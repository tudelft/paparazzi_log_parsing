import hashlib
import os
import unittest
from pathlib import Path
from unittest.mock import patch

from flask import Flask

import modules
import json

from . import test_attachments
from .test_historical import AgendaAppTests, AppTests

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "modules"


class ModuleTests(AppTests):
    """LOGDB_MODULES loads modules (modules/__init__.py) next to the built-in features."""

    upload_file, log = test_attachments.AttachmentTests.upload_file, test_attachments.AttachmentTests.log

    @classmethod
    def setUpClass(cls):
        with patch.dict(os.environ, LOGDB_MODULES="example_module", LOGDB_MODULES_PATH=str(FIXTURES)):
            super().setUpClass()

    def setUp(self):
        super().setUp()
        self.ns["MODULES"].migrate(self.con)

    def test_files_of_a_flight(self):
        _, flight = self.log(project=2)
        self.sign_in(1)
        self.upload_file([flight], b"first", name="notes.txt")
        self.upload_file([flight], b"second", name="notes.txt")  # the first is now an earlier version
        url = f"/api/example/flights/{flight['id']}/files"
        self.assertEqual([["notes.txt", "second"]], self.client.get(url).json["files"])
        self.sign_in(3)  # not in that project
        self.assertEqual(404, self.client.get(url).status_code)

    def key(self, uid):
        token = f"logdb_mod{uid}" + "k" * 30
        self.con.execute("INSERT INTO api_keys(user_id,name,key_hash,prefix,created_at) VALUES (?,?,?,?,?)",
                         (uid, "script", hashlib.sha256(token.encode()).hexdigest(), "logdb_mod", "now"))
        self.con.commit()
        with self.client.session_transaction() as session:
            session.clear()
        return {"Authorization": "Bearer " + token}

    def test_page_routes_and_migration(self):
        page = self.client.get("/example")
        self.assertEqual(page.status_code, 200)
        page.close()
        self.assertEqual(self.client.post("/api/example/notes", json={"text": "hello"}).status_code, 200)
        self.assertEqual(self.client.get("/api/example/notes").json["notes"], ["hello"])
        self.ns["MODULES"].migrate(self.con)  # done steps are skipped
        self.assertEqual(self.con.execute("SELECT module, step FROM module_migrations").fetchone()[:],
                         ("example_module", "1-notes"))

    def test_menu_follows_admin_rights(self):
        self.assertEqual(self.client.get("/api/me").json["module_nav"],
                         [{"href": "/example", "label": "Example", "place": "main"}])
        self.sign_in(1)
        self.assertEqual([e["href"] for e in self.client.get("/api/me").json["module_nav"]],
                         ["/example", "/example/admin"])  # no role: no scoped entry

    def test_access_checks(self):
        self.assertEqual(self.client.get("/api/example/admin").status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.client.get("/api/example/admin").status_code, 200)
        with self.client.session_transaction() as session:
            session.clear()
        self.assertEqual(self.client.get("/api/example/notes").status_code, 401)
        self.assertEqual(self.client.get("/example").status_code, 302)  # to the sign-in page

    def test_api_keys_refused_by_default(self):
        key = self.key(2)
        self.assertEqual(self.client.get("/api/me", headers=key).status_code, 200)
        self.assertEqual(self.client.get("/api/example/notes", headers=key).status_code, 403)

    def test_home_message_of_two_parts_closed_for_good(self):
        self.sign_in(2)
        msg, = self.client.get("/api/home").json["messages"]
        self.assertEqual((msg["id"], msg["kind"], msg["title"], msg["html"], msg["version"], msg["dismissible"]),
                         ("example-setup", "module", "Set up your notes and role", "<p>Write a note.</p><p>Ask for the role.</p>",
                          1, True))
        self.assertEqual([(a["label"], a["primary"]) for a in msg["actions"]],  # one both give: once, last; site paths only
                         [("Write", True), ("Ask", False), ("Notes", False)])
        post = lambda mid: self.client.post("/api/home/messages/dismiss", json={"id": mid, "version": 1})
        self.assertEqual(post("example-other").status_code, 404)
        self.assertEqual(post("example-setup").status_code, 200)
        self.assertEqual(self.client.get("/api/home").json["messages"], [])
        self.sign_in(3)  # per person
        self.assertEqual(len(self.client.get("/api/home/messages").json["messages"]), 1)

    def test_profile_step_is_reachable_while_the_profile_is_incomplete(self):
        self.sign_in(2)
        with patch.dict(os.environ, LOGDB_PERSON_PROFILE="1"):
            self.assertEqual(self.client.get("/example").status_code, 302)  # every other page waits for the profile
            self.assertEqual(self.client.get("/example/step").status_code, 200)


class ModuleScopeTests(ModuleTests):
    """Admin scopes of modules (LOGDB_SCOPES): granted per person by an administrator, never by default."""

    def grant(self, uid, scope="example", by=1):
        self.sign_in(by)
        return self.client.post("/api/admin/module-scopes", json={"user_id": uid, "scope": scope})

    def nav(self, uid):
        self.sign_in(uid)
        return [e["href"] for e in self.client.get("/api/me").json["module_nav"]]

    def test_nobody_has_a_scope_by_default_not_even_an_administrator(self):
        self.sign_in(1)
        self.assertEqual(self.client.get("/api/example/scoped").status_code, 403)
        self.assertNotIn("/example/scoped", self.nav(1))

    def test_an_administrator_grants_and_removes_a_scope(self):
        self.assertEqual(self.grant(2, by=3).status_code, 403)      # not an administrator
        self.assertEqual(self.grant(2, scope="other").status_code, 400)
        self.assertEqual(self.grant(2).status_code, 200)
        self.sign_in(2)
        self.assertEqual(self.client.get("/api/example/scoped").status_code, 200)
        self.assertIn("/example/scoped", self.nav(2))
        listed = self.client.get("/api/admin/module-scopes")
        self.assertEqual(listed.status_code, 403)
        self.sign_in(1)
        listed = self.client.get("/api/admin/module-scopes").json
        self.assertEqual(listed["scopes"], [{"scope": "example", "module": "example_module"}])
        self.assertEqual([(g["username"], g["scope"]) for g in listed["grants"]], [("pic", "example")])
        self.assertEqual(self.client.delete("/api/admin/module-scopes/2/example").status_code, 200)
        self.sign_in(2)
        self.assertEqual(self.client.get("/api/example/scoped").status_code, 403)

    def test_the_person_whose_role_changes_is_mailed(self):
        mail_env = {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org",
                    "LOGDB_PUBLIC_URL": "https://logs.example.org"}
        self.con.execute("UPDATE users SET email='pic@example.org' WHERE id=2")
        self.con.commit()
        with patch.dict(os.environ, mail_env):
            self.grant(2)
            self.grant(2)  # already there: no second mail
            self.client.delete("/api/admin/module-scopes/2/example")
        rows = self.con.execute("SELECT user_id, kind, subject FROM mail_outbox ORDER BY id").fetchall()
        self.assertEqual([tuple(r) for r in rows], [(2, "module_roles", "You are now example admin"),
                                                    (2, "module_roles", "Your example admin role was removed")])

    def test_scope_users_lists_active_holders(self):
        self.grant(2)
        self.grant(3)
        self.con.execute("UPDATE users SET is_active=0 WHERE id=3")
        self.con.commit()
        module = next(m for m in self.ns["MODULES"].modules if m.name == "example_module")
        core = modules.Core(self.ns["MODULES"], module, dict(conn=lambda: self.con, write_lock=None, now=lambda: "now"))
        self.assertEqual([r["username"] for r in core.scope_users("example")], ["pic"])
        with self.assertRaises(modules.ModuleError):
            core.scope_users("nope")

    def test_approval_queue_lists_what_modules_wait_for(self):
        self.sign_in(1)
        self.assertEqual(self.client.get("/api/admin/module-pending").json["items"], [])  # no role, nothing
        self.grant(1)
        items = self.client.get("/api/admin/module-pending").json["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual({k: items[0][k] for k in ("key", "kind", "label", "plural", "what", "href", "hint",
                                                    "can_approve", "review", "user_id")},
                         {"key": "7", "kind": "example", "label": "Example", "plural": "Examples", "what": "Example 7",
                          "href": "/example/7", "hint": "Decided with a command", "can_approve": False, "review": None,
                          "user_id": 2})
        self.grant(3)
        self.sign_in(3)
        self.assertEqual(self.client.get("/api/admin/module-pending").status_code, 403)  # the queue is for administrators

    def test_audit_log_has_an_area_per_module_with_its_own_rows(self):
        from example_module import AUDIT
        AUDIT.clear()
        self.sign_in(1)
        for kind in ("plain", "own"):
            self.assertEqual(self.client.post(f"/api/example/admin/{kind}").status_code, 200)
        d = self.client.get("/api/admin/audit", query_string={"area": "example_module", "period": "all"}).json
        self.assertIn({"key": "example_module", "label": "Example"}, d["areas"])
        # the plain request in the module's area; the own one only as the module's row, not twice
        self.assertCountEqual([(e["source"], e["area"], e["action"], e.get("result")) for e in d["entries"]],
                              [("module", "example_module", "Synced", "refused"),
                               ("change", "example_module", "Change", None)])
        self.assertIn(1, [p["id"] for p in d["people"]])
        self.assertEqual(self.client.get("/api/admin/audit", query_string={"area": "modules", "period": "all"})
                         .json["total"], 0)
        self.assertEqual(self.client.get("/api/admin/audit", query_string={"q": "daily limit", "period": "all"})
                         .json["total"], 1)

    def test_queue_items_are_checked(self):
        from training import qualifications
        item = {"key": 1, "kind": "x", "label": "X", "person": "p", "what": "w", "href": "/x/1"}
        self.assertFalse(qualifications.module_queue_item(item)["can_approve"])
        self.assertFalse(qualifications.module_queue_item({**item, "can_approve": True})["can_approve"])  # no review URL
        self.assertTrue(qualifications.module_queue_item({**item, "can_approve": True, "review": "/api/x/1/review"})["can_approve"])
        for bad in ({"kind": "X1"}, {"href": "//evil.example/x"}, {"person": ""}, {"key": None}):
            self.assertIsNone(qualifications.module_queue_item({**item, **bad}), bad)

    def test_view_as_and_api_keys_get_no_scope(self):
        self.grant(1)
        self.grant(2)
        with patch.dict(os.environ, LOGDB_VIEW_AS="1"):
            self.sign_in(1)
            self.assertEqual(self.client.post("/api/view-as/2").status_code, 200)
            self.assertEqual(self.client.get("/api/example/scoped").status_code, 403)
            self.assertNotIn("/example/scoped", [e["href"] for e in self.client.get("/api/me").json["module_nav"]])
        key = self.key(2)
        self.assertEqual(self.client.get("/api/example/scoped", headers=key).status_code, 403)

    def test_view_as_an_administrator_cannot_grant(self):
        self.con.execute("UPDATE users SET is_admin=1 WHERE id=3")
        self.con.commit()
        with patch.dict(os.environ, LOGDB_VIEW_AS="1"):
            self.sign_in(1)
            self.assertEqual(self.client.post("/api/view-as/3").status_code, 200)
            self.assertEqual(self.client.post("/api/admin/module-scopes", json={"user_id": 3, "scope": "example"})
                             .status_code, 403)

    def test_people_lists_each_persons_roles_for_edit_account(self):
        self.grant(2)
        self.sign_in(1)
        d = self.client.get("/api/admin/people").json
        self.assertEqual(d["module_roles"], [{"scope": "example", "module": "example_module"}])
        self.assertEqual({u["id"]: u["module_roles"] for u in d["users"]}[2], ["example"])
        self.assertEqual({u["id"]: u["module_roles"] for u in d["users"]}[1], [])
        self.assertEqual(self.client.get("/admin/module-scopes").status_code, 404)  # no page of its own


class RegistryTests(unittest.TestCase):
    def setUp(self):
        modules.add_path(str(FIXTURES))

    def load(self, app, name="example_module"):
        return modules.Registry().load(app, [name], conn=lambda: None, write_lock=None, now=lambda: "now", require_session=lambda: None, require_admin=lambda: None, logbook_rows=lambda: [])

    def test_module_cannot_take_a_web_ui_path(self):
        app = Flask(__name__)
        app.add_url_rule("/example", "logbook", lambda: "")
        with self.assertRaisesRegex(modules.ModuleError, "/example"):
            self.load(app)

    def test_nav_visible_shows_an_entry_only_to_whom_it_accepts(self):
        registry = modules.Registry()
        module = modules.Module("roles", None)
        core = modules.Core(registry, module, dict(conn=lambda: None, write_lock=None, now=lambda: "now"))
        core.nav("/open", "Open")
        core.nav("/mine", "Mine", visible=lambda user, con: user["id"] == 7)
        core.nav("/broken", "Broken", visible=lambda user, con: 1 / 0)
        registry.modules.append(module)
        hrefs = lambda uid: [e["href"] for e in registry.nav(False, {"id": uid}, None)]
        self.assertEqual(hrefs(7), ["/open", "/mine"])
        with self.assertLogs("modules", "ERROR"):
            self.assertEqual(hrefs(8), ["/open"])
        with self.assertRaises(modules.ModuleError):
            core.nav("/x", "X", visible=True)

    def test_scopes_are_names_and_declared_once(self):
        package = type("P", (), {"LOGDB_SCOPES": "servers"})
        with self.assertRaisesRegex(modules.ModuleError, "LOGDB_SCOPES"):
            modules.declared_scopes(package, "p")
        registry = modules.Registry()
        registry.scopes["example"] = "other"
        with self.assertRaisesRegex(modules.ModuleError, "declared by module 'other'"):
            registry.load(Flask(__name__), ["example_module"], conn=lambda: None, write_lock=None, now=lambda: "now",
                          require_session=lambda: None, require_admin=lambda: None, logbook_rows=lambda: [])

    def test_key_scopes_belong_to_a_role_of_the_module(self):
        def declared(**attrs):
            return modules.declared_key_scopes(type("P", (), {"LOGDB_SCOPES": ["servers"], **attrs}), "p")
        self.assertEqual(declared(), {})
        self.assertEqual(declared(LOGDB_KEY_SCOPES={"servers:queue": "read the queue"}), {"servers:queue": "read the queue"})
        for wrong in (["servers:queue"], {"other:queue": "x"}, {"servers": "x"}, {"servers:queue": ""}, {5: "x"}):
            with self.subTest(wrong=wrong), self.assertRaises(modules.ModuleError):
                declared(LOGDB_KEY_SCOPES=wrong)
        core = modules.Core(modules.Registry(), modules.Module("p", None), dict(conn=None, write_lock=None, now=None))
        with self.assertRaisesRegex(modules.ModuleError, "LOGDB_KEY_SCOPES"):
            core.key_route("view", "servers:queue")

    def test_missing_module_stops_the_start_and_is_reported(self):
        with self.assertRaisesRegex(modules.ModuleError, "cannot import"):
            self.load(Flask(__name__), "no_such_module")
        self.assertEqual(len(modules.problems("example_module, no_such_module", str(FIXTURES))), 1)


if __name__ == "__main__":
    unittest.main()


class PageScriptTests(AgendaAppTests):
    def test_theme_js_lists_the_page_scripts_and_they_are_served(self):
        body = self.client.get("/theme.js").get_data(as_text=True)
        line = next(l for l in body.splitlines() if l.startswith("window.MODULE_SCRIPTS = "))
        scripts = json.loads(line[len("window.MODULE_SCRIPTS = "):].rstrip(";"))
        self.assertIn({"src": "/modules/agenda/people.js", "pages": ["/people"]}, scripts)
        for s in scripts:
            r = self.client.get(s["src"])
            self.assertEqual(r.status_code, 200, s["src"])
            r.close()
