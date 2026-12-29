"""Modules (LOGDB_MODULES): features kept apart from the base Web UI, loaded by name.

A module is a package with a register(core) function. Modules that ship with the Web UI are folders in this one
(webui/modules/<name>, such as agenda); other modules, for example from a private repository, are found in the
folders of LOGDB_MODULES_PATH or installed into the Python environment. A module gets a Core: the only part of the
Web UI it uses, so the access checks stay in one place. Rules, an example and the hooks are in TECHNICAL.md (Modules).

    LOGDB_API = 1                    # optional: the Core version the module was written for
    LOGDB_SCOPES = ["finance"]       # optional: admin scopes of the module (an administrator grants them per person)
    LOGDB_KEY_SCOPES = {"finance:orders": "see and decide orders"}  # optional: API key scopes for holders of the
                                     # admin scope before the colon, with what the key may do (Core.key_route)

    def register(core):
        bp = core.blueprint()        # routes of the module; its static/ folder is served at /modules/<name>/
        core.migration("1-budgets", "CREATE TABLE IF NOT EXISTS finance_budgets (id INTEGER PRIMARY KEY, ...)")
        core.nav("/finance", "Finance", admin=True)
        core.on("home", lambda con, user: {"finance": ...})   # a hook: add to a built-in page's data

        @bp.get("/finance")
        def finance_page():
            core.require_admin()
            return core.page("finance.html")
"""
import importlib
import importlib.util
import logging
import re
import sys
from pathlib import Path

from flask import Blueprint, abort, g, jsonify, request

from core import scopes as base_scopes

API_VERSION = 1
HERE = Path(__file__).resolve().parent
NAME = re.compile(r"^[a-z][a-z0-9_]*$")
KEY_SCOPE = re.compile(r"^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$")
PLACES = ("main", "directory")  # a tab in the menu, or an entry in Directory ▾

# Hooks: where a module adds to the base Web UI (Core.on). Each is called with the arguments shown; "dict" hooks
# return a dict that is merged into the base's answer (nested dicts one level deep), "list" hooks a list that is
# added to it, "call" hooks return nothing.
HOOKS = {
    "start": "call",          # (connect): at the start of the server, after the database is ready (background work)
    "check": "call",          # (con): before the server starts, after the schema steps; an exception stops the start
    "mail_round": "call",     # (con): every round of the mail thread (about a minute), e.g. reminders to queue
    "me": "dict",             # (): switches for the pages, added to /api/me (and read by the base, e.g. Locations)
    "home": "dict",           # (con, user): added to /api/home
    "home_messages": "list",  # (con, user): messages at the top of Home, closable per person (welcome.module_messages)
    "choice_tables": "list",  # (): (label, table) of tables that name an operator, category or authorisation (they
                              # count where one is used, and follow an authorisation's category)
    "home_cards": "list",     # (): Home cards, dict(key, after=card, off=off by default, options={Only mine: default})
    "place": "dict",          # (con, row, admin): added to each location in /api/places (row: the places row)
    "place_save": "dict",     # (con, body, place_id, row): columns of places to save with an edited location;
                              #   ValueError refuses the change (400) and undoes what the hook wrote
    "logbook": "dict",        # (con, rows): flight id of an entry -> (operator id, category, authorisation id) its
                              #   planned slot chose (operators.apply, categories.apply)
    "logbook_pics": "dict",   # (con, rows): flight id of an entry -> user id of the PIC of its planned slot
    "flight": "dict",         # (con, entry): added to a flight's page data (/api/flights/<id>)
    "server": "dict",         # (con): added to the Server tab of Statistics (/api/admin/server)
    "activity": "dict",       # (con, since): added to the Server tab's activity counts (its "waiting" dict merges)
    "approval_history": "list",  # (con, start): decided items for the People approval history (approval_history.py)
    "approval_queue": "list",    # (con, user): waiting items for the People approval queue that this administrator may
                                 #   see, each a dict (qualifications.module_queue_item); read-only unless can_approve
    "media": "dict",          # (m): added to what is shown of a video or photo (m: its attachment_media row)
    "media_flight": "dict",   # (con, m, origin, start): added to a video or photo on the flight page (/api/flights/<id>/
                              #   media); origin: onboard or ground; start: its effective start, or None
    "media_sync": "call",     # (con, m, changes): before a change of its time, origin, ... is saved; the hook may change
                              #   `changes`, the columns of attachment_media to save
    "media_changed": "call",  # (): videos or photos are new, or their time or origin changed (wake background work)
    "booking_provider": "list",  # (desk): where locations of Outdoor operations are booked, each a desk.Provider
                                 #   (agenda/providers.py); only called while the agenda is loaded
    "repository_tokens": "dict",  # (repositories): "owner/name" -> token that may read its commits, for those the
                              #   module has access to (firmware lookup; called from the parsing threads)
    "audit": "list",          # (con, since, person): the module's own rows of the Audit log (Core.audit_area first),
                              #   each a dict: at, who, who_id, action and where known seq, target, detail, result
                              #   (ok, refused or failed); since is a UTC time or None, person a user id or None
}


class ModuleError(Exception):
    pass


def configured(value):
    return [name.strip() for name in (value or "").split(",") if name.strip()]


def built_in(name):
    """True for a module that ships with the Web UI (a folder in webui/modules)."""
    return bool(NAME.match(name)) and (HERE / name / "__init__.py").is_file()


def import_name(name):
    return f"{__name__}.{name}" if built_in(name) else name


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
        if built_in(name):
            continue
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

    def __init__(self, registry, module, base):
        self._registry, self._module = registry, module
        self.name = module.name
        self.conn, self.write_lock, self.now = base["conn"], base["write_lock"], base["now"]
        self._base = base

    def setting(self, name, default=None):
        """The module's own setting LOGDB_<MODULE>_<NAME> (e.g. core.setting("APP_ID") in the module github reads
        LOGDB_GITHUB_APP_ID), from the environment or the config file like every setting; `default` when unset.
        `config.py check` accepts these names for the loaded modules and never prints values whose name has SECRET,
        TOKEN, PASSWORD or KEY in it."""
        from core import config
        value = config.module_setting(self.name, name)
        return default if value is None else value

    def logbook_rows(self):
        """The logbook entries the signed-in user may see (the logbook's read model: flights and paper records)."""
        return self._base["logbook_rows"]()

    @property
    def storage_dir(self):
        """The folder of the stored logs and attachments (their `path` in the database is relative to it)."""
        return self._base["storage_dir"]

    @property
    def ffmpeg(self):
        """The ffmpeg command for reading videos; None when the server has none."""
        return self._base["ffmpeg"]()

    def flight_log(self, con, flight_id):
        """Where the log of a flight is and how its clock runs, for background work (app.flight_log). No access check."""
        return self._base["flight_log"](con, flight_id)

    def flight_files(self, flight_id):
        """The attachment rows (id, filename, size_bytes, uploaded_at, ...) of the files that show in a flight's Files
        tab for the signed-in user, without earlier versions; attachments.Error (404) when they cannot see it."""
        return self._base["flight_files"](flight_id)

    def read_file(self, row):
        """The content of such a file (bytes); None when it is missing. Look at its size_bytes first."""
        return self._base["read_file"](row)

    # --- who is asking (the person, also while an administrator views as them)
    @staticmethod
    def user():
        return g.user

    @staticmethod
    def is_admin():
        return bool(g.user["is_admin"])

    def require_session(self):
        """Refuse API keys (scripts): a signed-in browser only."""
        self._base["require_session"]()

    def require_admin(self):
        self._base["require_admin"]()

    # --- admin roles (scopes): LOGDB_SCOPES of a module, granted per person by an administrator (People); nobody has one
    #     by default, administrators included
    def has_scope(self, scope, user=None):
        """True when the person (default: who is asking) was granted this admin role (People, Edit account). Never while an administrator
        views the site as someone else, and never through an API key. Being an administrator gives no scope."""
        if scope not in self._registry.scopes:
            raise ModuleError(f"module {self.name}: scope {scope!r} is not declared in any module's LOGDB_SCOPES")
        if g.get("real_user") is not None or g.get("via_key"):
            return False
        user = g.get("user") if user is None else user
        if not user:
            return False
        return self.conn().execute("SELECT 1 FROM module_scopes WHERE user_id=? AND scope=?",
                                   (user["id"], scope)).fetchone() is not None

    def scope_users(self, scope):
        """The active people who hold this admin scope (e.g. to mail every github admin): rows with id, username,
        display_name, email. Read-only; a scope no module declares raises ModuleError."""
        if scope not in self._registry.scopes:
            raise ModuleError(f"module {self.name}: scope {scope!r} is not declared in any module's LOGDB_SCOPES")
        return self.conn().execute(
            "SELECT u.id, u.username, u.display_name, u.email FROM module_scopes s JOIN users u ON u.id=s.user_id"
            " WHERE s.scope=? AND u.is_active=1 AND u.is_external=0 ORDER BY u.username", (scope,)).fetchall()

    def require_scope(self, scope):
        """Refuse (403) everyone without this admin scope, and API keys."""
        self.require_session()
        if not self.has_scope(scope):
            abort(403)
        g.audit_admin = True  # a change in this request is recorded in the Audit log (audit.py)

    # --- routes, pages, menu and tables
    def blueprint(self, api_keys=False):
        """The module's routes. API keys are refused on every route unless api_keys=True (then the key scopes apply:
        `read` for GET; a scoped key is refused every change, as for any route not listed in scopes.py). A route named
        with key_route() is for keys with that one scope only, whatever api_keys is."""
        module = self._module
        if module.blueprint is not None:
            return module.blueprint
        static = Path(module.package.__file__).resolve().parent / "static"
        bp = Blueprint(module.name, module.package.__name__, static_folder=str(static) if static.is_dir() else None,
                       static_url_path=f"/modules/{module.name}")
        key_routes = self._registry.key_routes

        @bp.before_request
        def right_kind_of_sign_in():
            if request.endpoint in key_routes:  # which key: checked in app.require_login
                if not g.get("via_key"):
                    return jsonify(error="this is for scripts with an API key, not for a browser"), 403
            elif g.get("via_key") and not api_keys:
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

    def public(self, endpoint):
        """A route of the module reachable without signing in (it checks something else itself, such as a secret
        token in its path): the name of its view function."""
        self._module.public.add(f"{self.name}.{endpoint}")

    def key_route(self, endpoint, scope):
        """A route of the module for scripts: only an API key with this scope (one of the module's LOGDB_KEY_SCOPES)
        reaches it, no other key and no browser session. Every request checks that the key's person still has the
        admin role the scope belongs to; core.user() is that person. The name of its view function."""
        if self._registry.key_scopes.get(scope, {}).get("module") != self.name:
            raise ModuleError(f"module {self.name}: key scope {scope!r} is not in its LOGDB_KEY_SCOPES")
        self._registry.key_routes[f"{self.name}.{endpoint}"] = scope

    def profile_step(self, endpoint):
        """A page route of the module that is part of filling in the profile (e.g. the sign-in of a section of My
        profile, page hook profile.sections): reachable while the person's profile is still incomplete, when every
        other page waits for it. The name of its view function."""
        self._registry.profile_steps.add(f"{self.name}.{endpoint}")

    def own_step(self, endpoint):
        """A route of the module that is the person's own, such as one that gives a secret link: refused to an
        administrator who views as them (LOGDB_VIEW_AS). The name of its view function."""
        self._registry.own_steps.add(f"{self.name}.{endpoint}")

    def script(self, filename, pages):
        """A script of the module's static/ folder that base pages load before their own code (theme.js), on the pages
        whose path is one of `pages` or starts with one of them and "/" (e.g. ["/home", "/flight"]). It adds to a page
        through the page hooks of window.Modules (TECHNICAL.md, Modules)."""
        if self._module.blueprint is None or not self._module.blueprint.has_static_folder:
            raise ModuleError(f"module {self.name}: a script needs core.blueprint() and a static/ folder first")
        if not re.fullmatch(r"[\w.-]+\.js", filename):
            raise ModuleError(f"module {self.name}: a script is a .js file directly in static/, not {filename!r}")
        if not pages or any(not p.startswith("/") or p.startswith("//") for p in pages):
            raise ModuleError(f"module {self.name}: script pages are paths of this site, not {pages!r}")
        self._module.scripts.append(dict(src=f"/modules/{self.name}/{filename}", pages=list(pages)))

    def nav(self, href, label, place="main", admin=False, after=None, visible=None):
        """A menu entry: a tab (main) or an entry under Directory ▾; admin=True shows it to administrators only;
        visible(user, con) -> bool shows it only to the people it accepts (an error hides it); after: the href of the
        tab it follows (default: the end). Hiding is not protection: the routes check access themselves."""
        if visible is not None and not callable(visible):
            raise ModuleError(f"module {self.name}: nav visible must be a function(user, con), not {visible!r}")
        if place not in PLACES:
            raise ModuleError(f"module {self.name}: nav place must be one of {PLACES}, not {place!r}")
        if not href.startswith("/") or href.startswith("//"):
            raise ModuleError(f"module {self.name}: nav href must be a path of this site, not {href!r}")
        self._module.nav.append(dict(href=href, label=str(label), place=place, admin=bool(admin), after=after,
                                     visible=visible))

    def migration(self, step, change):
        """A schema change, run once per database in the order added (recorded in module_migrations): SQL text
        (one or more statements) or a function(con). Use tables of your own, named after the module; read the core
        tables, never change them. Never edit or remove a step that has been deployed: add a new one."""
        if any(step == done for done, _ in self._module.migrations):
            raise ModuleError(f"module {self.name}: migration {step!r} added twice")
        self._module.migrations.append((str(step), change))

    def logbook_unrelated(self, *tables, columns=None):
        """Tables of the module the logbook never reads: writes to them leave the logbook cache alone (any other table
        empties it, which is only slower). columns: {table: names} of its columns in tables the logbook does read."""
        self._base["logbook_unrelated"](tables, columns or {})

    def requires(self, name):
        """This module works with another module (e.g. the agenda), which must come before it in LOGDB_MODULES."""
        if not self._registry.loaded(name):
            raise ModuleError(f"module {self.name} needs the module {name}: put {name} before it in LOGDB_MODULES")

    def on(self, hook, fn):
        """Add to the base Web UI at one of the HOOKS (see there for the arguments and what to return)."""
        if hook not in HOOKS:
            raise ModuleError(f"module {self.name}: unknown hook {hook!r} (one of: {', '.join(HOOKS)})")
        self._registry.hooks.setdefault(hook, []).append((self.name, fn))

    def collect(self, hook, *args):
        """The joined lists the loaded modules add at a "list" hook, for a module that offers one to others."""
        return self._registry.collect(hook, *args)

    def audit_area(self, label):
        """An area of the Audit log for this module (its filter button, e.g. "GitHub"): the rows of its "audit" hook
        and the changes made with admin rights on its routes go there instead of under Modules."""
        self._registry.audit_areas[self.name] = label

    def audited(self):
        """The module wrote this request's change to its own audit rows: the Audit log does not add its plain row
        of the request too (a call outside a request, e.g. background work, does nothing)."""
        from flask import has_request_context
        if has_request_context():
            g.audit_recorded = True

    def mail_kind(self, kind, label, help_text, modes=("immediate", "daily", "off"), default="immediate",
                  admin=False, visible=None, after=None, group=None, short=None):
        """A kind of notification mail people choose how to receive (My account), listed after the kind `after`
        in its group: "flights", "bookings", "people" (qualifications and aircraft), "other" (default), "admin"
        (default for admin=True) or a name of the module's own. short: a few words shown after the label, with
        help_text on hover. visible(user, con) may hide it from someone. Mails of it are
        sent while the module is loaded."""
        from core import mail
        mail.add_kind(kind, (label, help_text, tuple(modes), default, bool(admin)), visible, after, group, short)

    def notify(self, user_id, kind, subject, text, path=None, key=None):
        """Queue a mail of one of the module's kinds (mail_kind) to one person, in the caller's transaction (commit it
        under write_lock). It follows their choice on My account; nothing is queued without mail set up, for an
        inactive account or without an address. key makes it once-only. True when queued."""
        from core import mail
        return mail.notify(self.conn(), user_id, kind, subject, text, path=path, key=key)


class Module:
    def __init__(self, name, package):
        self.name, self.package = name, package
        self.blueprint, self.nav, self.migrations, self.public, self.scripts = None, [], [], set(), []


class Registry:
    def __init__(self):
        self.modules, self.hooks, self.scopes, self.audit_areas = [], {}, {}, {}
        self.key_scopes = {}  # LOGDB_KEY_SCOPES: scope -> dict(module, role: the admin scope it needs, does: in words)
        self.key_routes = {}  # endpoint -> the key scope that reaches it (Core.key_route)
        self.profile_steps = set()  # endpoints reachable while a profile is incomplete (Core.profile_step)
        self.own_steps = set()  # endpoints refused while viewing as someone (Core.own_step)

    def loaded(self, name):
        return any(m.name == name for m in self.modules)

    def load(self, app, names, public_endpoints=None, **base):
        """Import and register each module. A module that cannot load stops the start, with the reason: a missing
        feature should not go unnoticed. base: what Core offers (conn, write_lock, now, require_session,
        require_admin, logbook_rows)."""
        for name in names:
            short = name.rsplit(".", 1)[-1]
            if not NAME.match(short) or self.loaded(short):
                raise ModuleError(f"LOGDB_MODULES: invalid or repeated module name {name!r}")
            try:
                package = importlib.import_module(import_name(name))
            except Exception as exc:
                raise ModuleError(f"LOGDB_MODULES: cannot import {name!r}: {exc}") from exc
            wanted = getattr(package, "LOGDB_API", API_VERSION)
            if wanted != API_VERSION:
                raise ModuleError(f"module {name!r} was written for module API {wanted}; this Web UI has {API_VERSION}")
            register = getattr(package, "register", None)
            if not callable(register):
                raise ModuleError(f"module {name!r} has no register(core) function")
            for scope in declared_scopes(package, name):
                if scope in self.scopes:
                    raise ModuleError(f"module {name!r}: scope {scope!r} is declared by module {self.scopes[scope]!r} too")
                self.scopes[scope] = short
            for scope, does in declared_key_scopes(package, name).items():
                self.key_scopes[scope] = dict(module=short, role=scope.split(":")[0], does=does)
            module = Module(short, package)
            register(Core(self, module, base))
            if module.blueprint is not None:
                taken = {rule.rule for rule in app.url_map.iter_rules()}
                app.register_blueprint(module.blueprint)
                clash = sorted({rule.rule for rule in app.url_map.iter_rules()
                                if rule.endpoint.startswith(short + ".") and rule.rule in taken})
                if clash:
                    raise ModuleError(f"module {name!r} uses paths of the Web UI: {', '.join(clash)}")
            missing = [e for e in self.key_routes if e.startswith(short + ".") and e not in app.view_functions]
            if missing:
                raise ModuleError(f"module {name!r}: key_route() names no route: {', '.join(missing)}")
            if module.public:
                if public_endpoints is None:
                    raise ModuleError(f"module {name!r}: public routes are not possible here")
                public_endpoints.update(module.public)
            self.modules.append(module)
            app.logger.info("module %s loaded", name)
        return self

    def may_have_key_scope(self, con, user_id, scope):
        """True when this person holds the admin role that a module's key scope belongs to."""
        declared = self.key_scopes.get(scope)
        return declared is not None and con.execute(
            "SELECT 1 FROM module_scopes WHERE user_id=? AND scope=?", (user_id, declared["role"])).fetchone() is not None

    def migrate(self, con, write_lock=None):
        """Run the steps not done yet in this database (also at every start: done steps are skipped); the number run."""
        ran = 0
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
                ran += 1
        return ran

    def nav(self, is_admin, user=None, con=None):
        """The menu entries for this person: admin entries for administrators only, and an entry with visible() only
        when it accepts them (user, con)."""
        return [dict(href=e["href"], label=e["label"], place=e["place"], **({"after": e["after"]} if e["after"] else {}))
                   for m in self.modules for e in m.nav
                if (is_admin or not e["admin"]) and (e["visible"] is None or shown(m.name, e, user, con))]

    def scripts(self):
        """The page scripts of the modules, for theme.js: [{src, pages}]."""
        return [s for m in self.modules for s in m.scripts]

    # --- calling the hooks
    def call(self, hook, *args):
        for _, fn in self.hooks.get(hook, ()):
            fn(*args)

    def extend(self, hook, *args):
        """The merged dicts of a "dict" hook."""
        out = {}
        for _, fn in self.hooks.get(hook, ()):
            for key, value in (fn(*args) or {}).items():
                if isinstance(value, dict) and isinstance(out.get(key), dict):
                    out[key] = {**out[key], **value}
                else:
                    out[key] = value
        return out

    def audit_rows(self, con, since, person):
        """The modules' own rows of the Audit log, each in its module's area; a failing module is logged and left out,
        so the log still opens."""
        from flask import current_app
        rows = []
        for name, fn in self.hooks.get("audit", ()):
            try:
                for row in fn(con, since, person) or ():
                    rows.append({"seq": 0, "target": None, "detail": None, "result": "ok", **row, "source": "module",
                                 "area": name, "as_user": None, "method": None})
            except Exception:  # noqa: BLE001
                current_app.logger.exception("audit log: rows of module %s", name)
        return rows

    def collect(self, hook, *args):
        """The joined lists of a "list" hook."""
        return [item for _, fn in self.hooks.get(hook, ()) for item in (fn(*args) or ())]


def declared_scopes(package, name):
    scopes = getattr(package, "LOGDB_SCOPES", ())
    if isinstance(scopes, str) or not all(isinstance(s, str) and NAME.match(s) for s in scopes):
        raise ModuleError(f"module {name!r}: LOGDB_SCOPES must be a list of names like 'servers', not {scopes!r}")
    return list(scopes)


def declared_key_scopes(package, name):
    """LOGDB_KEY_SCOPES of a module: {"<one of its LOGDB_SCOPES>:<name>": what a key with it may do, in words}."""
    declared, roles = getattr(package, "LOGDB_KEY_SCOPES", {}), declared_scopes(package, name)
    if not isinstance(declared, dict):
        raise ModuleError(f"module {name!r}: LOGDB_KEY_SCOPES must be a dict of scope to description")
    for scope, does in declared.items():
        if not isinstance(scope, str) or not KEY_SCOPE.match(scope) or scope.split(":")[0] not in roles:
            raise ModuleError(f"module {name!r}: key scope {scope!r} must be '<one of its LOGDB_SCOPES>:<name>'")
        if scope in base_scopes.SCOPES:
            raise ModuleError(f"module {name!r}: key scope {scope!r} is one of the Web UI's own")
        if not isinstance(does, str) or not does.strip():
            raise ModuleError(f"module {name!r}: key scope {scope!r} needs a description of what the key may do")
    return declared


def shown(module, entry, user, con):
    try:
        return bool(entry["visible"](user, con))
    except Exception:  # noqa: BLE001 - a failing check hides the entry instead of breaking every page
        logging.getLogger(__name__).exception("module %s: nav visible() for %s failed", module, entry["href"])
        return False


def run_step(con, module, step, change):
    if callable(change):
        change(con)
    else:
        con.executescript(change)
    con.execute("INSERT INTO module_migrations(module, step, done_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
                (module, step))
    con.commit()
