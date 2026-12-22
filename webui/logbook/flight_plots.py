"""Saved plots: charts that a project or an aircraft adds to the flight page.

A saved plot is a chart with a name: the keys of its series (as in links to a view: height, plot:motor_rpm,
msg:ESC.temperature), after its kind when it is not over time (xy, spectrum). It counts for the flights of a
project, of an aircraft, or of that aircraft in that project.
A default one opens with every such flight, and its messages are read right after an upload (prepare). The values of
the messages in a members-only plot are kept from who is not in the project, also under "Any message…"; the raw log
and the MATLAB export are not limited.

app.py adds the routes (web.Routes).
"""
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
KEY = re.compile(r"[^;,\"'<>&\x00-\x1f]{1,100}")
FIELD_KEY = re.compile(r"msg:(\w+)\.(\w+)")


class PlotError(ValueError):
    pass


# ---------------------------------------------------------------------------------------------------------------------
# Which plots a flight has
# ---------------------------------------------------------------------------------------------------------------------
def plots_for(con, project_id, drone_id):
    """The saved plots of a flight of this project with this aircraft, in the order they were made."""
    return [dict(r, series=json.loads(r["series"])) for r in con.execute(
        "SELECT * FROM flight_plots WHERE (project_id IS NULL OR project_id=?) AND (drone_id IS NULL OR drone_id=?)"
        " ORDER BY id", (project_id, drone_id))]


def message_fields(series):
    """{(message, field)} that the series of a plot are made of."""
    sources = {"plot:" + plot["key"]: plot["sources"] for plot in message_series.PLOTS}
    out = set()
    for key in series:
        field = FIELD_KEY.fullmatch(key)
        if field:
            out.add(field.groups())
        for source in sources.get(key, ()):
            out.update((source["message"], name) for name in source["fields"])
    return out


def is_member(con, project_id):
    return web.app_py.role_on(con, project_id) is not None


def hidden_fields(con, row):
    """{(message, field)} that this user may not see of a flight: those in the members-only plots of its project."""
    if row["project_id"] is None or is_member(con, row["project_id"]):
        return set()
    return set().union(*(message_fields(p["series"]) for p in plots_for(con, row["project_id"], row["drone_id"])
                         if p["members_only"]))


def default_messages(con, project_id, drone_id):
    """The messages that the default plots need."""
    return {message for p in plots_for(con, project_id, drone_id) if p["is_default"]
            for message, _ in message_fields(p["series"])}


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
    """Of a project: its managers and administrators. Of an aircraft alone: who may change the aircraft's details."""
    if project_id is not None:
        return web.app_py.manages_project(con, project_id)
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


def editable_plot(con, plot_id):
    """The plot, or 404 (also when this user may not change it)."""
    row = con.execute("SELECT * FROM flight_plots WHERE id=?", (plot_id,)).fetchone()
    if row is None or not can_edit(con, row["project_id"], row["drone_id"]):
        abort(404)
    return row


# ---------------------------------------------------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------------------------------------------------
def body_fields(project_id):
    """(name, is_default, members_only) from the request."""
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise PlotError("Send a JSON object.")
    name = " ".join(body["name"].split()) if isinstance(body.get("name"), str) else ""
    if not 0 < len(name) <= MAX_NAME:
        raise PlotError(f"Give a name of at most {MAX_NAME} characters.")
    is_default, members_only = body.get("is_default", False), body.get("members_only", False)
    if not isinstance(is_default, bool) or not isinstance(members_only, bool):
        raise PlotError("is_default and members_only are true or false.")
    if members_only and project_id is None:
        raise PlotError("Only a plot of a project can be for its members only.")
    return name, is_default, members_only


def series_of(body):
    series = body.get("series")
    if (not isinstance(series, list) or not 0 < len(series) <= MAX_SERIES
            or not all(isinstance(key, str) and KEY.fullmatch(key) for key in series)):
        raise PlotError(f"A plot has 1 to {MAX_SERIES} series.")
    return list(dict.fromkeys(series))


def payload(con, plot, labels):
    scope = (plot["project_id"], plot["drone_id"])
    return dict(id=plot["id"], name=plot["name"], series=plot["series"], is_default=bool(plot["is_default"]),
                members_only=bool(plot["members_only"]), project_id=plot["project_id"], drone_id=plot["drone_id"],
                can_edit=scope in labels, label=labels.get(scope))


@routes.get("/api/flights/<int:flight_id>/plots")
def list_flight_plots(flight_id):
    """The saved plots of this flight that the user may see, and what they may save one for (targets)."""
    con = web.conn()
    row = message_series.flight_log(flight_id)
    allowed = targets(con, row)
    labels = {(t["project_id"], t["drone_id"]): t["label"] for t in allowed}
    member = is_member(con, row["project_id"])
    plots = [payload(con, p, labels) for p in plots_for(con, row["project_id"], row["drone_id"])
             if member or not p["members_only"]]
    return jsonify(plots=plots, targets=allowed)


@routes.post("/api/flights/<int:flight_id>/plots")
def add_flight_plot(flight_id):
    """Save a chart: {name, series, project_id, drone_id, is_default, members_only}; the project and aircraft are one of
    the targets of this flight."""
    con = web.conn()
    row = message_series.flight_log(flight_id)
    body = request.get_json(silent=True) or {}
    try:
        if not isinstance(body, dict):
            raise PlotError("Send a JSON object.")
        scope = (body.get("project_id"), body.get("drone_id"))
        if scope not in {(t["project_id"], t["drone_id"]) for t in targets(con, row)}:
            return jsonify(error="You cannot save plots for this project or aircraft."), 403
        name, is_default, members_only = body_fields(scope[0])
        series = series_of(body)
    except PlotError as e:
        return jsonify(error=str(e)), 400
    with db.write_lock, con:
        plot_id = con.execute(
            "INSERT INTO flight_plots(project_id, drone_id, name, series, is_default, members_only, created_by,"
            " created_at) VALUES (?,?,?,?,?,?,?,?)",
            (*scope, name, json.dumps(series), is_default, members_only, g.user["id"], web.now())).lastrowid
    return jsonify(id=plot_id), 201


@routes.put("/api/flight-plots/<int:plot_id>")
def update_flight_plot(plot_id):
    """Change the name, is_default and members_only of a plot."""
    con = web.conn()
    plot = editable_plot(con, plot_id)
    try:
        fields = body_fields(plot["project_id"])
    except PlotError as e:
        return jsonify(error=str(e)), 400
    with db.write_lock, con:
        con.execute("UPDATE flight_plots SET name=?, is_default=?, members_only=? WHERE id=?", (*fields, plot_id))
    return jsonify(ok=True)


@routes.delete("/api/flight-plots/<int:plot_id>")
def delete_flight_plot(plot_id):
    con = web.conn()
    editable_plot(con, plot_id)
    with db.write_lock, con:
        con.execute("DELETE FROM flight_plots WHERE id=?", (plot_id,))
    return jsonify(ok=True)
