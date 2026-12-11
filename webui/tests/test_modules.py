import hashlib
import os
import unittest
from pathlib import Path
from unittest.mock import patch

from flask import Flask

import modules
import json

from .test_historical import AgendaAppTests, AppTests

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "modules"


class ModuleTests(AppTests):
    """LOGDB_MODULES loads modules (modules/__init__.py) next to the built-in features."""

    @classmethod
    def setUpClass(cls):
        with patch.dict(os.environ, LOGDB_MODULES="example_module", LOGDB_MODULES_PATH=str(FIXTURES)):
            super().setUpClass()

    def setUp(self):
        super().setUp()
        self.ns["MODULES"].migrate(self.con)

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
        self.assertEqual(len(self.client.get("/api/me").json["module_nav"]), 2)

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
