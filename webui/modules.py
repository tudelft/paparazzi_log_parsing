"""Optional modules (LOGDB_MODULES): features kept in their own Python package, for example in a private repository.

A module is an importable package with a register(core) function. It gets a Core: the only part of the Web UI it
may use, so the access checks stay in one place. Rules, an example and the planned extension points are in
TECHNICAL.md (Modules).

    LOGDB_API = 1                    # optional: the Core version the module was written for

    def register(core):
        bp = core.blueprint()        # routes of the module; its static/ folder is served at /modules/<name>/
        core.migration("1-budgets", "CREATE TABLE IF NOT EXISTS finance_budgets (id INTEGER PRIMARY KEY, ...)")
        core.nav("/finance", "Finance", admin=True)

        @bp.get("/finance")
        def finance_page():
            core.require_admin()
            return core.page("finance.html")
"""
import importlib
import importlib.util
import re
import sys
from pathlib import Path

from flask import Blueprint, abort, g, jsonify

API_VERSION = 1
NAME = re.compile(r"^[a-z][a-z0-9_]*$")
PLACES = ("main", "directory")  # a tab in the menu, or an entry in Directory ▾


class ModuleError(Exception):
    pass


def configured(value):
    return [name.strip() for name in (value or "").split(",") if name.strip()]


def add_path(path):
    """LOGDB_MODULES_PATH: folders with module packages that are not installed (a checkout of a private repository)."""
    for folder in reversed(configured(path)):
        folder = str(Path(folder).expanduser().resolve())
        if folder not in sys.path:
            sys.path.insert(0, folder)


def problems(value, path):
    """Configuration errors for `config.py check`, without importing (running) the modules."""
    add_path(path)
    out = []
    for name in configured(value):
        try:
            found = importlib.util.find_spec(name) is not None
        except (ImportError, ValueError):
            found = False
        if not found:
            out.append(f"LOGDB_MODULES: module {name!r} not found (install it, or set LOGDB_MODULES_PATH)")
    return out


class Core:
    """What a module may use. Added to only in a backward-compatible way; a breaking change raises API_VERSION."""
    api_version = API_VERSION

    def __init__(self, module, conn, write_lock, now, require_session, require_admin):
        self._module = module
        self.name = module.name
        self.conn, self.write_lock, self.now = conn, write_lock, now
        self._require_session, self._require_admin = require_session, require_admin

    # --- who is asking (the person, also while an administrator views as them)
    @staticmethod
    def user():
        return g.user

    @staticmethod
    def is_admin():
        return bool(g.user["is_admin"])

    def require_session(self):
        """Refuse API keys (scripts): a signed-in browser only."""
        self._require_session()

    def require_admin(self):
        self._require_admin()

    # --- routes, pages, menu and tables
    def blueprint(self, api_keys=False):
        """The module's routes. API keys are refused on every route unless api_keys=True (then the key scopes apply:
        `read` for GET; a scoped key is refused every change, as for any route not listed in scopes.py)."""
        module = self._module
        if module.blueprint is not None:
            return module.blueprint
        static = Path(module.package.__file__).resolve().parent / "static"
        bp = Blueprint(module.name, module.package.__name__, static_folder=str(static) if static.is_dir() else None,
                       static_url_path=f"/modules/{module.name}")
        if not api_keys:
            @bp.before_request
            def browser_only():
                if g.get("via_key"):
                    return jsonify(error="API keys cannot use this; use a signed-in browser"), 403
                return None
        module.blueprint = bp
        return bp

    def page(self, filename):
        """An HTML page from the module's static/ folder."""
        bp = self._module.blueprint
        if bp is None or not bp.has_static_folder:
            abort(404)
        return bp.send_static_file(filename)

    def nav(self, href, label, place="main", admin=False):
        """A menu entry: a tab (main) or an entry under Directory ▾; admin=True shows it to administrators only.
        Hiding is not protection: the routes check access themselves."""
        if place not in PLACES:
            raise ModuleError(f"module {self.name}: nav place must be one of {PLACES}, not {place!r}")
        if not href.startswith("/") or href.startswith("//"):
            raise ModuleError(f"module {self.name}: nav href must be a path of this site, not {href!r}")
        self._module.nav.append(dict(href=href, label=str(label), place=place, admin=bool(admin)))

    def migration(self, step, change):
        """A schema change, run once per database in the order added (recorded in module_migrations): SQL text
        (one or more statements) or a function(con). Use tables of your own, named after the module; read the core
        tables, never change them. Never edit or remove a step that has been deployed: add a new one."""
        if any(step == done for done, _ in self._module.migrations):
            raise ModuleError(f"module {self.name}: migration {step!r} added twice")
        self._module.migrations.append((str(step), change))


class Module:
    def __init__(self, name, package):
        self.name, self.package = name, package
        self.blueprint, self.nav, self.migrations = None, [], []


class Registry:
    def __init__(self):
        self.modules = []

    def load(self, app, names, conn, write_lock, now, require_session, require_admin):
        """Import and register each module. A module that cannot load stops the start, with the reason: a missing
        feature should not go unnoticed."""
        for import_name in names:
            short = import_name.rsplit(".", 1)[-1]
            if not NAME.match(short) or any(m.name == short for m in self.modules):
                raise ModuleError(f"LOGDB_MODULES: invalid or repeated module name {import_name!r}")
            try:
                package = importlib.import_module(import_name)
            except Exception as exc:
                raise ModuleError(f"LOGDB_MODULES: cannot import {import_name!r}: {exc}") from exc
            wanted = getattr(package, "LOGDB_API", API_VERSION)
            if wanted != API_VERSION:
                raise ModuleError(f"module {import_name!r} was written for module API {wanted}; "
                                  f"this Web UI has {API_VERSION}")
            register = getattr(package, "register", None)
            if not callable(register):
                raise ModuleError(f"module {import_name!r} has no register(core) function")
            module = Module(short, package)
            register(Core(module, conn, write_lock, now, require_session, require_admin))
            if module.blueprint is not None:
                taken = {rule.rule for rule in app.url_map.iter_rules()}
                app.register_blueprint(module.blueprint)
                clash = sorted({rule.rule for rule in app.url_map.iter_rules()
                                if rule.endpoint.startswith(short + ".") and rule.rule in taken})
                if clash:
                    raise ModuleError(f"module {import_name!r} uses paths of the Web UI: {', '.join(clash)}")
            self.modules.append(module)
            app.logger.info("module %s loaded", import_name)
        return self

    def migrate(self, con, write_lock=None):
        """Run the steps not done yet in this database (also at every start: done steps are skipped)."""
        for module in self.modules:
            for step, change in module.migrations:
                if con.execute("SELECT 1 FROM module_migrations WHERE module=? AND step=?",
                               (module.name, step)).fetchone():
                    continue
                if write_lock is not None:
                    with write_lock:
                        run_step(con, module.name, step, change)
                else:
                    run_step(con, module.name, step, change)

    def nav(self, is_admin):
        return [dict(href=e["href"], label=e["label"], place=e["place"])
                for m in self.modules for e in m.nav if is_admin or not e["admin"]]


def run_step(con, module, step, change):
    if callable(change):
        change(con)
    else:
        con.executescript(change)
    con.execute("INSERT INTO module_migrations(module, step, done_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
                (module, step))
    con.commit()
