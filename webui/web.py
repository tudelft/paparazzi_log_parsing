"""What app.py and the parts split off from it share: paths, the database connection, the time and the access checks.

app.py calls init() once it knows its settings. The parts use these through this module (web.conn(), web.PAGES_DIR),
not with `from web import conn`, so they always reach what init() set: tests point conn at their own database.

Helpers that are still in app.py are reached as web.app_py.<name>: looked up when used, so tests that replace one in
app.py's namespace reach the parts too. They become plain imports once they move to a module of their own.

A part lists its routes with a Routes object and app.py adds them with part.register(app). Unlike a Flask Blueprint,
the endpoints keep their plain names (login, create_key): the public pages, API key scopes, view-as limits and the
Audit log go by those names.
"""
import re
from pathlib import Path

from flask import Response, abort, g
from flask.sessions import SecureCookieSessionInterface

from core import db, page_scripts

HERE = Path(__file__).resolve().parent
PAGES_DIR = HERE / "static"
DATA_DIR = None     # LOGDB_WEB_DATA: database, staged uploads, caches
STORAGE_DIR = None  # logs and attachments (config.log_dir(), may be on a share)
DB_PATH = None      # the SQLite database (in DATA_DIR)
MODULES = None      # the loaded modules (modules.Registry); app.py sets it once they are loaded
now = db.utc_now
_connect = None
app_py = None       # app.py's names (AppNames), set by init()


class AppNames:
    """The top-level names of app.py, read when used (web.app_py.logbook_rows())."""

    def __init__(self, names):
        self._names = names

    def __getattr__(self, name):
        try:
            return self._names[name]
        except KeyError:
            raise AttributeError(f"app.py has no {name}") from None


def init(connect, data_dir, storage_dir, db_path, app_names):
    global _connect, DATA_DIR, STORAGE_DIR, DB_PATH, app_py
    _connect, DATA_DIR, STORAGE_DIR, DB_PATH = connect, data_dir, storage_dir, db_path
    app_py = AppNames(app_names)


def conn():
    """The database connection of this thread (db.connect)."""
    return _connect()


def send_page(name):
    """A page of static/, with its script files joined (core/page_scripts.py)."""
    return Response(page_scripts.page_html(PAGES_DIR, name), mimetype="text/html")


def session_required():
    """Keys can upload and read, but cannot manage keys or the account."""
    if g.via_key:
        abort(403)


def admin_required():
    if not g.user["is_admin"]:
        abort(403)
    g.audit_admin = True  # a change in this request is recorded in the Audit log (audit.py)


class Routes:
    """The routes of one part: @routes.get("/path") like @app.get; register(app) adds them to the app."""

    def __init__(self):
        self.rules = []

    def route(self, rule, **options):
        def add(view):
            self.rules.append((rule, view, options))
            return view
        return add

    def get(self, rule, **options):
        return self.route(rule, methods=["GET"], **options)

    def post(self, rule, **options):
        return self.route(rule, methods=["POST"], **options)

    def put(self, rule, **options):
        return self.route(rule, methods=["PUT"], **options)

    def delete(self, rule, **options):
        return self.route(rule, methods=["DELETE"], **options)

    def register(self, app):
        for rule, view, options in self.rules:
            app.add_url_rule(rule, view.__name__, view, **options)


class SessionInterface(SecureCookieSessionInterface):
    """The app's signed-cookie session, except on answers that browsers keep (Cache-Control with max-age, immutable
    or no-cache with a validator, and not no-store: scripts, styles, thumbnails, models, map tiles): those neither
    refresh the session cookie nor vary by it. The cookie is refreshed on nearly every answer, so with Vary: Cookie a
    browser could never reuse its copy and would download every file again on every page. A request that changed the
    session (sign-in, sign-out) always saves it; pages and API answers refresh it as before."""

    def save_session(self, app, session, response):
        cc = response.headers.get("Cache-Control", "")
        kept = "no-store" not in cc and ("immutable" in cc or "no-cache" in cc
                                         or any(int(m) > 0 for m in re.findall(r"max-age=(\d+)", cc)))
        if kept and not session.modified and response.status_code in (200, 206, 304):
            return
        super().save_session(app, session, response)
