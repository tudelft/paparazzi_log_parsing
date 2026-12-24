"""Shared page assets: the scripts and style sheet every page loads, the favicon and logos, and /api/me (the signed-in
person and site settings each page starts from).

app.py adds the routes (web.Routes).
"""
import json
import os

from flask import Response, abort, g, jsonify, request, send_from_directory

from core import branding
from core import mail
from core import page_scripts
from accounts import profiles
import web
from accounts.accounts import user_public
from core.config import env_bool

routes = web.Routes()

# The files of static/ that make up /theme.js, in the order in which they run. They are sent as one script: every page
# (also of the modules) has only /theme.js in its HTML and waits for it before it is drawn, so one request keeps that
# short and leaves the pages as they are.
THEME_PARTS = (
    "base", "night", "remembered", "early-requests", "modules", "keep-awake", "chunked-upload", "times", "preflight",
    "operators", "categories", "qualification-types", "logs", "zip-menu", "zip-download", "media-viewer", "tags",
    "filter-choice", "flight-filters", "filter-panel", "pager", "view-state", "menu", "nav", "header-actions", "copy",
    "footer", "brand", "view-as", "start", "tabs", "profile", "columns", "header-fit", "dialog",
)
# The upload-*.js files that come before upload.js in /upload.js. One script too: it is loaded at the first upload, and
# then either all of it is there or the next click tries again (theme-header-actions.js).
UPLOAD_PARTS = ("files", "batches", "status", "sending", "recent", "questions", "other-files", "dialog")
# The model-editor-*.js files that come before model-editor.js in /model-editor.js, loaded when Edit model… is first
# opened (edit-aircraft-model.js).
MODEL_EDITOR_PARTS = ("state", "values", "dialog", "parts", "part-card", "part-fields", "panel", "files", "description",
                      "view", "flight", "saving")


@routes.get("/theme.css")
def theme_css():
    return send_from_directory(web.PAGES_DIR, "theme.css")


def joined_source(names):
    """These files of static/ as one script; the line above each part names its file."""
    source = []
    for name in names:
        with open(os.path.join(web.PAGES_DIR, name), encoding="utf-8") as f:
            source.append(f"// ==== {name}\n{f.read()}")
    return "\n".join(source)


def send_joined(names):
    """These files of static/ as the answer: one script."""
    resp = Response(joined_source(names), mimetype="text/javascript")
    resp.add_etag()  # as for /theme.js: 304 while unchanged
    return resp.make_conditional(request)


@routes.get("/theme.js")
def theme_js():
    """The scripts every page loads, after window.SITE: the configured site name, logos and footer text (see
    branding.py)."""
    site = json.dumps(branding.site()).replace("<", "\\u003c")
    scripts = json.dumps(web.MODULES.scripts()).replace("<", "\\u003c")  # page scripts of modules (theme-modules.js loads them)
    source = joined_source(f"theme-{part}.js" for part in THEME_PARTS)
    resp = Response(f"window.SITE = {site};\nwindow.MODULE_SCRIPTS = {scripts};\n{source}", mimetype="text/javascript")
    resp.add_etag()  # with Cache-Control: no-cache the browser asks again and gets 304 while unchanged
    return resp.make_conditional(request)


@routes.get("/page-scripts/<page>-<int:number>.js")
def page_script(page, number):
    """The script files of a page that follow each other in its HTML, as one script (web.send_page)."""
    source = page_scripts.group_source(web.PAGES_DIR, page, number)
    if source is None:
        abort(404)
    resp = Response(source, mimetype="text/javascript")
    resp.add_etag()  # as for /theme.js: 304 while unchanged
    return resp.make_conditional(request)


@routes.get("/matlab.js")
def matlab_js():
    return send_from_directory(web.PAGES_DIR, "matlab.js")


@routes.get("/indiflight.js")
def indiflight_js():
    return send_from_directory(web.PAGES_DIR, "indiflight.js")


@routes.get("/battery.js")
def battery_js():
    return send_from_directory(web.PAGES_DIR, "battery.js")


@routes.get("/area_editor.js")
def area_editor_js():
    return send_from_directory(web.PAGES_DIR, "area_editor.js")


@routes.get("/uas_zones.js")
def uas_zones_js():
    return send_from_directory(web.PAGES_DIR, "uas_zones.js")


@routes.get("/model3d.js")
def model3d_js():
    """Uploaded aircraft models in the 3D views (flight page, Edit aircraft)."""
    return send_from_directory(web.PAGES_DIR, "model3d.js")


@routes.get("/world3d.js")
def world3d_js():
    """The sky, ground and buildings of the flight page's 3D view."""
    return send_from_directory(web.PAGES_DIR, "world3d.js")


@routes.get("/flight-<part>.js")
def flight_js(part):
    """The parts of the flight page's own script; flight.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"flight-{part}.js")


@routes.get("/aircraft-<part>.js")
def aircraft_js(part):
    """The technical log, configuration and documents of an aircraft's page (aircraft-log.js and the others)."""
    return send_from_directory(web.PAGES_DIR, f"aircraft-{part}.js")


@routes.get("/media-<part>.js")
def media_js(part):
    """Videos and photos of the flight page in step with the replay; media-sync.js names the parts."""
    return send_from_directory(web.PAGES_DIR, f"media-{part}.js")


@routes.get("/two-screens.js")
def two_screens_js():
    """The flight page over two screens, with a second window."""
    return send_from_directory(web.PAGES_DIR, "two-screens.js")


@routes.get("/model-editor.js")
def model_editor_js():
    """The 3D model dialog of Edit aircraft (model file, axes and moving parts): its parts and model-editor.js, as one
    script."""
    return send_joined([*(f"model-editor-{part}.js" for part in MODEL_EDITOR_PARTS), "model-editor.js"])


@routes.get("/edit-<part>.js")
def edit_js(part):
    """The parts of the Edit <item> dialogs of the list pages and the item pages; edit-dialogs.js names them."""
    return send_from_directory(web.PAGES_DIR, f"edit-{part}.js")


@routes.get("/messages-edit.js")
def messages_edit_js():
    """The dialogs that edit the welcome message and the notices, on Home (administrators)."""
    return send_from_directory(web.PAGES_DIR, "messages-edit.js")


@routes.get("/person-<part>.js")
def person_js(part):
    """The parts of the Edit person dialog of People and the person page (administrators); people.html and
    edit-person.js list them in order."""
    return send_from_directory(web.PAGES_DIR, f"person-{part}.js")


@routes.get("/logbook-<part>.js")
def logbook_js(part):
    """The parts of the Logbook; logbook.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"logbook-{part}.js")


@routes.get("/logs-<part>.js")
def logs_js(part):
    """The parts of the Logs page; index.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"logs-{part}.js")


@routes.get("/account-<part>.js")
def account_js(part):
    """The parts of My account; account.html loads them."""
    return send_from_directory(web.PAGES_DIR, f"account-{part}.js")


@routes.get("/home-<part>.js")
def home_js(part):
    """The parts of the Home page; home.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"home-{part}.js")


@routes.get("/fleet-<part>.js")
def fleet_js(part):
    """The parts of the Aircraft page; aircraft.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"fleet-{part}.js")


@routes.get("/locations-<part>.js")
def locations_js(part):
    """The parts of the Locations page; locations.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"locations-{part}.js")


@routes.get("/projects-<part>.js")
def projects_js(part):
    """The parts of the Projects page; projects.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"projects-{part}.js")


@routes.get("/documents-<part>.js")
def documents_js(part):
    """The parts of the Documents page; documents.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"documents-{part}.js")


@routes.get("/training-<part>.js")
def training_js(part):
    """The parts of the Training page; training.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"training-{part}.js")


@routes.get("/people-<part>.js")
def people_js(part):
    """The parts of the People page; people.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"people-{part}.js")


@routes.get("/table-columns.js")
def table_columns_js():
    """The Columns menu (which columns, in which order) of Logbook, Aircraft, People and the item pages."""
    return send_from_directory(web.PAGES_DIR, "table-columns.js")


@routes.get("/detail-<part>.js")
def detail_js(part):
    """The parts of the page of a person, aircraft, project or location; detail.html lists them in order."""
    return send_from_directory(web.PAGES_DIR, f"detail-{part}.js")


@routes.get("/upload.js")
def upload_js():
    """The Upload dialog: its parts and upload.js, as one script."""
    return send_joined([*(f"upload-{part}.js" for part in UPLOAD_PARTS), "upload.js"])


@routes.get("/preflight.js")
def preflight_js():
    return send_from_directory(web.PAGES_DIR, "preflight.js")


@routes.get("/unregistered.js")
def unregistered_js():
    return send_from_directory(web.PAGES_DIR, "unregistered.js")


@routes.get("/incomplete.js")
def incomplete_js():
    return send_from_directory(web.PAGES_DIR, "incomplete.js")


@routes.get("/download.js")
def download_js():
    return send_from_directory(web.PAGES_DIR, "download.js")


@routes.get("/favicon.svg")
def favicon():
    return send_from_directory(web.PAGES_DIR, "favicon.svg", mimetype="image/svg+xml")


@routes.get("/logos/<name>.svg")
def logo(name):
    return send_from_directory(os.path.join(web.PAGES_DIR, "logos"), name + ".svg", mimetype="image/svg+xml")


@routes.get("/api/me")
def me():
    return jsonify(user=user_public(g.user), webui_version=web.app_py.WEBUI_VERSION,
                   viewing_as_by=dict(id=g.real_user["id"], display_name=g.real_user["display_name"] or g.real_user["username"])
                   if g.get("real_user") else None, training=env_bool("TRAINING"),
                   **{"bookings": False, "operations": False, **web.MODULES.extend("me")},  # the agenda turns them on
                   documents=env_bool("DOCUMENTS"), safety=env_bool("SAFETY"),
                   logbook=web.app_py.has_logbook(web.conn()),  # Logbook tab or Projects (theme.js)
                   can_upload=web.app_py.can_upload_any(web.conn()), person_profile=profiles.enabled(), email=mail.enabled(),
                   module_nav=web.MODULES.nav(bool(g.user["is_admin"]), g.user, web.conn()))
