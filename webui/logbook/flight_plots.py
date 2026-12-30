"""Saved plots, and sets of them: charts that a project or an aircraft adds to the flight page.

A saved plot is a chart with a name: the keys of its series (as in links to a view: height, plot:motor_rpm,
msg:ESC.temperature), after its kind when it is not over time (xy, spectrum). A series can have a name of its own:
msg:ESC.temperature=Motor temperature. A filter comes before it: plot:motor_rpm~median0.2=Speed (value_filters.py; the
page adds -only when the logged line does not show behind it). It counts for the flights of a
project, of an aircraft, or of that aircraft in that project.
A default one opens with every such flight, and its messages are read right after an upload (prepare).
A set is all charts of the page together, with a name; the same rules count for it. Its charts are its own: changing or
deleting a saved plot leaves the set as it is. At most one set per project, aircraft or aircraft in a project is the
default: it opens in place of the standard charts and the default plots.

app.py adds the routes (web.Routes).
"""
import functools
import json
import logging
import re

from flask import abort, g, jsonify, request

import web
from core import db
from logbook import message_series

routes = web.Routes()

MAX_NAME = 60
MAX_SERIES = 12
MAX_CHARTS = 8  # as on the page (flight-chart-list.js)
KEY = re.compile(r"[^;,\"'<>&\x00-\x1f]{1,160}")  # also with a name: key=name
FIELD_KEY = re.compile(r"msg:(\w+)\.\w+")


class PlotError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------------------------------------------------------------
# Which plots a flight has
# ---------------------------------------------------------------------------------------------------------------------
def plots_for(con, project_id, drone_id):
    """The saved plots of a flight of this project with this aircraft, in the order they were made."""
    return [dict(r, series=json.loads(r["series"])) for r in con.execute(
        "SELECT * FROM flight_plots WHERE (project_id IS NULL OR project_id=?) AND (drone_id IS NULL OR drone_id=?)"
        " ORDER BY id", (project_id, drone_id))]


def sets_for(con, project_id, drone_id):
    """The sets of a flight of this project with this aircraft, in the order they were made."""
    return [dict(r, charts=json.loads(r["charts"])) for r in con.execute(
        "SELECT * FROM flight_plot_sets WHERE (project_id IS NULL OR project_id=?) AND (drone_id IS NULL OR drone_id=?)"
        " ORDER BY id", (project_id, drone_id))]


def default_set(sets):
    """The set that a flight opens with, or None: that of the aircraft in the project goes before that of the project,
    and that before the one of the aircraft."""
    return max((s for s in sets if s["is_default"]), default=None,
               key=lambda s: (s["project_id"] is not None, s["drone_id"] is not None))


def key_of(entry):
    """The key of a series that can have a name: key or key=name."""
    return entry.partition("=")[0]


def messages_of(series):
    """The messages that the series of a plot are made of; with every value (<message>.npz) for one with a filter."""
    sources = {"plot:" + plot["key"]: plot["sources"] for plot in message_series.PLOTS}
    out = set()
    for key in map(key_of, series):
        key, has_filter, _ = key.partition("~")
        field = FIELD_KEY.fullmatch(key)
        found = [field[1]] if field else [source["message"] for source in sources.get(key, ())]
        out.update(found)
        if has_filter:
            out.update(message + message_series.EVERY_VALUE for message in found)
    return out


def default_messages(con, project_id, drone_id):
    """The messages that the default plots and sets need."""
    saved = [p for p in plots_for(con, project_id, drone_id) if p["is_default"]]
    for plot_set in sets_for(con, project_id, drone_id):
        if plot_set["is_default"]:
            saved += plot_set["charts"]
    return set().union(*(messages_of(one["series"]) for one in saved))


def prepare(con, log_id):
    """After an upload: has the messages of the default plots read, so that the flight page shows them at once. Without
    default plots nothing is read until somebody opens a flight. Never fails: the page reads what is missing."""
    try:
        rows = con.execute(
            "SELECT DISTINCT l.sha256, l.size_bytes, l.log_type, l.data_path, l.log_path, a.drone_id,"
            " COALESCE(f.project_id, l.project_id) AS project_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
            " JOIN logs l ON l.id=a.log_id WHERE l.id=?", (log_id,)).fetchall()
        if not rows or web.app_py.matlab_unsupported(rows[0]):
            return
        wanted = set().union(*(default_messages(con, r["project_id"], r["drone_id"]) for r in rows))
        if wanted:
            message_series.read_ahead(dict(rows[0]), wanted)
    except Exception:  # noqa: BLE001 - the log itself is parsed and stored
        logging.getLogger(__name__).exception("could not read the default plots of log %s ahead", log_id)


# ---------------------------------------------------------------------------------------------------------------------
# Who may change them
# ---------------------------------------------------------------------------------------------------------------------
def can_edit(con, project_id, drone_id):
    """Of a project: who may edit its flights. Of an aircraft alone: who may change the aircraft's details."""
    if project_id is not None:
        return web.app_py.role_on(con, project_id) in web.app_py.EDIT_ROLES
    drone = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    return drone is not None and web.app_py.can_edit_drone_details(con, drone)


def targets(con, row):
    """What this user may save a plot for, from a flight: [{project_id, drone_id, label}]."""
    project = con.execute("SELECT id, name FROM projects WHERE id=?", (row["project_id"],)).fetchone()
    drone = con.execute("SELECT id, name FROM drones WHERE id=?", (row["drone_id"],)).fetchone()
    out = []
    if project:
        out.append(dict(project_id=project["id"], drone_id=None, label=f"Project {project['name']}"))
    if project and drone:
        out.append(dict(project_id=project["id"], drone_id=drone["id"],
                        label=f"{drone['name']} in project {project['name']}"))
    if drone:
        out.append(dict(project_id=None, drone_id=drone["id"], label=f"Aircraft {drone['name']}"))
    return [t for t in out if can_edit(con, t["project_id"], t["drone_id"])]


def editable(con, table, row_id):
    """The plot or set (table: flight_plots or flight_plot_sets), or 404 (also when this user may not change it)."""
    row = con.execute(f"SELECT * FROM {table} WHERE id=?", (row_id,)).fetchone()
    if row is None or not can_edit(con, row["project_id"], row["drone_id"]):
        abort(404)
    return row


# ---------------------------------------------------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------------------------------------------------
def with_errors(view):
    """A route that answers a PlotError with its message."""
    @functools.wraps(view)
    def answer(**arguments):
        try:
            return view(**arguments)
        except PlotError as e:
            return jsonify(error=str(e)), e.status
    return answer


def json_body():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise PlotError("Send a JSON object.")
    return body


def name_of(body):
    name = " ".join(body["name"].split()) if isinstance(body.get("name"), str) else ""
    if not 0 < len(name) <= MAX_NAME:
        raise PlotError(f"Give a name of at most {MAX_NAME} characters.")
    return name


def body_fields(body):
    """(name, is_default) from the request."""
    is_default = body.get("is_default", False)
    if not isinstance(is_default, bool):
        raise PlotError("is_default is true or false.")
    return name_of(body), is_default


def series_of(body):
    series = body.get("series")
    if (not isinstance(series, list) or not 0 < len(series) <= MAX_SERIES
            or not all(isinstance(key, str) and KEY.fullmatch(key) for key in series)):
        raise PlotError(f"A plot has 1 to {MAX_SERIES} series.")
    once = {}
    for entry in series:
        once.setdefault(key_of(entry), entry)
    return list(once.values())


def charts_of(body):
    """The charts of a set: [{name, series}]; the name is "" for a chart without a title."""
    charts = body.get("charts")
    if (not isinstance(charts, list) or not 0 < len(charts) <= MAX_CHARTS
            or not all(isinstance(chart, dict) for chart in charts)):
        raise PlotError(f"A set has 1 to {MAX_CHARTS} charts.")
    return [dict(name=name_of(chart) if chart.get("name") else "", series=series_of(chart)) for chart in charts]


def payload(row, labels, content):
    """content: the column with what it shows, series or charts."""
    scope = (row["project_id"], row["drone_id"])
    return {"id": row["id"], "name": row["name"], content: row[content], "is_default": bool(row["is_default"]),
            "project_id": row["project_id"], "drone_id": row["drone_id"],
            "can_edit": scope in labels, "label": labels.get(scope)}


def target_of(con, row, body):
    """The (project_id, drone_id) to save for, or 403 when this user may not."""
    scope = (body.get("project_id"), body.get("drone_id"))
    if scope not in [(t["project_id"], t["drone_id"]) for t in targets(con, row)]:
        raise PlotError("You cannot save plots for this project or aircraft.", 403)
    return scope


def keep_one_default(con, set_id):
    """Takes the default off the other sets for the same project and aircraft, when this set is the default."""
    con.execute("UPDATE flight_plot_sets SET is_default=0 WHERE id!=:id AND EXISTS (SELECT 1 FROM flight_plot_sets s"
                " WHERE s.id=:id AND s.is_default AND s.project_id IS flight_plot_sets.project_id"
                " AND s.drone_id IS flight_plot_sets.drone_id)", dict(id=set_id))


@routes.get("/api/flights/<int:flight_id>/plots")
def list_flight_plots(flight_id):
    """The saved plots and sets of this flight, the set to open with (default_set, an id) and what the user may save one
    for (targets)."""
    con = web.conn()
    row = message_series.flight_log(flight_id)
    allowed = targets(con, row)
    labels = {(t["project_id"], t["drone_id"]): t["label"] for t in allowed}
    plots, sets = (found(con, row["project_id"], row["drone_id"]) for found in (plots_for, sets_for))
    opens = default_set(sets)
    return jsonify(plots=[payload(p, labels, "series") for p in plots],
                   sets=[payload(s, labels, "charts") for s in sets], default_set=opens and opens["id"],
                   targets=allowed)


def add_saved(flight_id, table, column, content_of):
    """Saves a plot or a set from a flight; column: series or charts, which content_of(body) gives."""
    con = web.conn()
    row = message_series.flight_log(flight_id)
    body = json_body()
    scope = target_of(con, row, body)
    name, is_default = body_fields(body)
    content = json.dumps(content_of(body))
    with db.write_lock, con:
        row_id = con.execute(
            f"INSERT INTO {table}(project_id, drone_id, name, {column}, is_default, created_by, created_at)"
            " VALUES (?,?,?,?,?,?,?)",
            (*scope, name, content, is_default, g.user["id"], web.now())).lastrowid
        if table == "flight_plot_sets":
            keep_one_default(con, row_id)
    return jsonify(id=row_id), 201


@routes.post("/api/flights/<int:flight_id>/plots")
@with_errors
def add_flight_plot(flight_id):
    """Save a chart: {name, series, project_id, drone_id, is_default}; the project and aircraft are one of the
    targets of this flight."""
    return add_saved(flight_id, "flight_plots", "series", series_of)


@routes.put("/api/flight-plots/<int:plot_id>")
@with_errors
def update_flight_plot(plot_id):
    """Change the name and is_default of a plot, and its series when they are given."""
    con = web.conn()
    old = editable(con, "flight_plots", plot_id)
    body = json_body()
    fields = body_fields(body)
    series = json.dumps(series_of(body)) if "series" in body else old["series"]
    with db.write_lock, con:
        con.execute("UPDATE flight_plots SET name=?, is_default=?, series=? WHERE id=?", (*fields, series, plot_id))
    return jsonify(ok=True)


@routes.delete("/api/flight-plots/<int:plot_id>")
def delete_flight_plot(plot_id):
    con = web.conn()
    editable(con, "flight_plots", plot_id)
    with db.write_lock, con:
        con.execute("DELETE FROM flight_plots WHERE id=?", (plot_id,))
    return jsonify(ok=True)


@routes.post("/api/flights/<int:flight_id>/plot-sets")
@with_errors
def add_flight_plot_set(flight_id):
    """Save the charts of the page as a set: as a plot, with charts [{name, series}] instead of series."""
    return add_saved(flight_id, "flight_plot_sets", "charts", charts_of)


@routes.put("/api/flight-plot-sets/<int:set_id>")
@with_errors
def update_flight_plot_set(set_id):
    """Change the name and is_default of a set, and its charts when they are given."""
    con = web.conn()
    old = editable(con, "flight_plot_sets", set_id)
    body = json_body()
    fields = body_fields(body)
    charts = json.dumps(charts_of(body)) if "charts" in body else old["charts"]
    with db.write_lock, con:
        con.execute("UPDATE flight_plot_sets SET name=?, is_default=?, charts=? WHERE id=?",
                    (*fields, charts, set_id))
        keep_one_default(con, set_id)
    return jsonify(ok=True)


@routes.delete("/api/flight-plot-sets/<int:set_id>")
def delete_flight_plot_set(set_id):
    con = web.conn()
    editable(con, "flight_plot_sets", set_id)
    with db.write_lock, con:
        con.execute("DELETE FROM flight_plot_sets WHERE id=?", (set_id,))
    return jsonify(ok=True)
