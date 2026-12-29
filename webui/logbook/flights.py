"""Flights: the flight page and its edits (project, crew, comment, goal, tags, aircraft, track origin, preflight),
flight links, path, weather, files and MATLAB exports.

app.py adds the routes (web.Routes).
"""
import json
import math
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import abort, g, jsonify, request

from core import db
from logbook import battery
from logbook import date_suggest
from logbook import historical
from logbook import home
from logbook import links
from logbook import tags
from logbook import weather
from fleet import configuration
from fleet import recording_links
from fleet import servo_units
from fleet import technical_log
from fleet import fleet, places
import web
from core.config import env

routes = web.Routes()


def local_zone():
    """The time zone of local times (LOGDB_TIME_ZONE): the agenda, and local times next to UTC times of flights."""
    try:
        return ZoneInfo(env("TIME_ZONE") or "Europe/Amsterdam")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


EARTH_RADIUS_M = 6378137.0


def track_origin(con, flight_id):
    """Where a track without GPS starts on the map: the location set on the flight, else its project's default
    location.
    {place_id, name, source: flight | project, lat, lon, project_place: {id, name} | None}, or None when neither is
    set."""
    row = con.execute(
        "SELECT f.track_origin_place_id AS flight, p.track_origin_place_id AS project FROM flights f"
        " LEFT JOIN projects p ON p.id = f.project_id WHERE f.id=?", (flight_id,)).fetchone()
    if row is None:
        return None
    found = {key: con.execute("SELECT id, name, shape FROM places WHERE id=?", (row[key],)).fetchone()
             for key in ("flight", "project") if row[key] is not None}
    source = next((key for key in ("flight", "project") if found.get(key) is not None), None)
    if source is None:
        return None
    place = found[source]
    lat, lon = home.place_centre(place["shape"])
    project = found.get("project")
    return dict(place_id=place["id"], name=place["name"], source=source, lat=lat, lon=lon,
                project_place=dict(id=project["id"], name=project["name"]) if project is not None else None)


def project_place(con, place_id):
    row = con.execute("SELECT id, name FROM places WHERE id=?", (place_id,)).fetchone() if place_id else None
    return dict(id=row["id"], name=row["name"]) if row else None


def origin_ids(con, flight_id):
    """(the flight's own track origin, its project's) place ids."""
    row = con.execute("SELECT f.track_origin_place_id AS flight, p.track_origin_place_id AS project FROM flights f"
                      " LEFT JOIN projects p ON p.id = f.project_id WHERE f.id=?", (flight_id,)).fetchone()
    return (row["flight"], row["project"]) if row else (None, None)


def has_local_track(path):
    """A path without any GPS position but with a local (north/east) position that has no map coordinates of its
    own (Paparazzi logs place theirs from the logged origin), e.g. motion capture or simulation."""
    if db.path_has_gps_position(path):
        return False
    return any(isinstance(((p.get("ins") or {}).get("position_ned_m") or {}).get("north"), (int, float))
               and not web.app_py.valid_gps_location((p.get("ins") or {}).get("lat"), (p.get("ins") or {}).get("lon"))
               for p in path)


def place_local_track(path, origin):
    """The path with the local north/east position placed at the origin's centre as `ins` lat/lon (flat earth; no
    rotation, so only a rough location). Only for tracks without GPS; `position` (GPS) stays empty, so places,
    distance and weather never use these coordinates. Returns a new list; the cached path is not changed."""
    if origin is None or not has_local_track(path):
        return path
    lat0, lon0 = math.radians(origin["lat"]), origin["lon"]
    out = []
    for p in path:
        ins = p.get("ins") or {}
        ned = ins.get("position_ned_m") or {}
        n, e = ned.get("north"), ned.get("east")
        if (web.app_py.valid_gps_location(ins.get("lat"), ins.get("lon")) or not isinstance(n, (int, float))
                or not isinstance(e, (int, float)) or not math.isfinite(n) or not math.isfinite(e)):
            out.append(p)
            continue
        lat = origin["lat"] + math.degrees(n / EARTH_RADIUS_M)
        lon = lon0 + math.degrees(e / (EARTH_RADIUS_M * math.cos(lat0)))
        out.append({**p, "ins": {**ins, "lat": round(lat, 8), "lon": round(lon, 8), "placed": True}})
    return out


@routes.put("/api/flights/<int:flight_id>/project")
def set_flight_project(flight_id):
    raw = (request.get_json(silent=True) or {}).get("project_id")
    project_id = web.app_py.parse_project_id(raw)
    if project_id is False:
        return jsonify(error="no such project"), 400
    con = web.conn()
    msg, code = apply_flight_project(con, flight_id, project_id)
    if msg == "missing":
        abort(404)
    if msg:
        return jsonify(error=msg), code
    con.commit()
    name = con.execute("SELECT name FROM projects WHERE id=?", (project_id,)).fetchone() if project_id else None
    return jsonify(ok=True, project_id=project_id, project_name=name["name"] if name else None)


@routes.put("/api/flights/project")
def set_flights_project():
    """Set the project on several flights. null clears the project."""
    body = request.get_json(silent=True) or {}
    ids = body.get("flight_ids") or []
    try:
        ids = [int(x) for x in ids]
    except (TypeError, ValueError):
        return jsonify(error="choose flights"), 400
    if not ids:
        return jsonify(error="choose flights"), 400
    if "project_id" not in body:
        return jsonify(error="choose a project"), 400
    project_id = web.app_py.parse_project_id(body.get("project_id"))
    if project_id is False:
        return jsonify(error="no such project"), 400
    con = web.conn()
    for fid in ids:
        msg, code = apply_flight_project(con, fid, project_id)
        if msg == "missing":
            abort(404)
        if msg:
            return jsonify(error=msg), code
    con.commit()
    return jsonify(ok=True, updated=len(ids))


def parse_user_id(raw):
    if raw in (None, ""):
        return None
    if isinstance(raw, int) or (isinstance(raw, str) and str(raw).isdigit()):
        return int(raw)
    return False


def apply_flight_project(con, flight_id, project_id):
    row, err = web.app_py.visible_editable_flight(con, flight_id)
    if err == "missing":
        return "missing", 404
    if err == "forbidden":
        return "you cannot change the project of this flight", 403
    if project_id is not None and not web.app_py.live_project(con, project_id):
        return "no such project", 404
    if project_id is not None and not can_upload(con, project_id) and not g.user["is_admin"]:
        return "you cannot put flights in this project", 403
    con.execute("UPDATE flights SET project_id=?, project_source='manual' WHERE id=?", (project_id, flight_id))
    # a log without a project follows its flights when they are all in one project, so project members see the log
    con.execute(db.LOG_PROJECT_FROM_FLIGHTS + " AND id=?", (row["log_id"],))
    return None, None


def apply_flight_crew(con, flight_id, body):
    updates, params = [], []
    for role in web.app_py.ROLES:
        key = role + "_user_id"
        if key not in body:
            continue
        uid = parse_user_id(body.get(key))
        if uid is False:
            return "choose a person", 400
        if uid is not None and not con.execute("SELECT 1 FROM users WHERE id=? AND is_active=1", (uid,)).fetchone():
            return "no such user", 404
        updates.append(f"{role}_user_id=?")
        params.append(uid)
    if not updates:
        return "nothing to update", 400
    con.execute(f"UPDATE flights SET {', '.join(updates)} WHERE id=?", (*params, flight_id))
    return None, None


@routes.put("/api/flights/crew")
def set_flights_crew():
    """Set PIC/PAC/GCS on several flights. Omitted fields are left as they are; null clears an override."""
    body = request.get_json(silent=True) or {}
    ids = body.get("flight_ids") or []
    try:
        ids = [int(x) for x in ids]
    except (TypeError, ValueError):
        return jsonify(error="choose flights"), 400
    if not ids:
        return jsonify(error="choose flights"), 400
    patch = {k: body[k] for k in ("pic_user_id", "pac_user_id", "gcs_user_id") if k in body}
    if not patch:
        return jsonify(error="choose a PIC, PAC or GCS"), 400
    con = web.conn()
    for fid in ids:
        row, err = web.app_py.visible_editable_flight(con, fid)
        if err == "missing":
            abort(404)
        if err == "forbidden":
            return jsonify(error="you cannot edit names on one of these flights"), 403
        msg, code = apply_flight_crew(con, fid, patch)
        if msg:
            return jsonify(error=msg), code
    con.commit()
    return jsonify(ok=True, updated=len(ids))


@routes.put("/api/flights/<int:flight_id>/crew")
def set_flight_crew(flight_id):
    con = web.conn()
    row, err = web.app_py.visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot edit names on this flight"), 403
    msg, code = apply_flight_crew(con, flight_id, request.get_json(silent=True) or {})
    if msg:
        return jsonify(error=msg), code
    con.commit()
    return jsonify(ok=True)


@routes.post("/api/links")
def decide_flight_link():
    """Mark a paper record and the telemetry flights of one logbook entry as the same flight (same=true) or as
    different flights (same=false, which also undoes a link and keeps automatic linking from making it again).
    Needs edit rights on the paper record and on every flight."""
    web.session_required()
    body = request.get_json(silent=True) or {}
    record_id, flight_ids, same = body.get("record_id"), body.get("flight_ids"), body.get("same")
    if (type(record_id) is not int or type(same) is not bool or not isinstance(flight_ids, list)
            or not flight_ids or len(flight_ids) > 50 or any(type(f) is not int for f in flight_ids)):
        return jsonify(error="record_id, flight_ids (list) and same (true/false) are required"), 400
    con = web.conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = historical.visible(con, g.user, record_id)
            if not historical.can_edit(con, g.user, row["project_id"]):
                raise historical.RecordError("Edit access to the project is required to change this record.", 403)
            for flight_id in flight_ids:
                _, err = web.app_py.visible_editable_flight(con, flight_id)
                if err:
                    raise historical.RecordError("No such editable flight.", 404 if err == "missing" else 403)
            links.decide(con, record_id, flight_ids, same, "manual", g.user["id"], web.now())
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@routes.delete("/api/links")
def forget_flight_link():
    """Undo decisions between a paper record and flights: they return to automatic matching. Same rights as deciding."""
    web.session_required()
    body = request.get_json(silent=True) or {}
    record_id, flight_ids = body.get("record_id"), body.get("flight_ids")
    if (type(record_id) is not int or not isinstance(flight_ids, list) or not flight_ids or len(flight_ids) > 50
            or any(type(f) is not int for f in flight_ids)):
        return jsonify(error="record_id and flight_ids (list) are required"), 400
    con = web.conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = historical.visible(con, g.user, record_id)
            if not historical.can_edit(con, g.user, row["project_id"]):
                raise historical.RecordError("Edit access to the project is required to change this record.", 403)
            for flight_id in flight_ids:
                _, err = web.app_py.visible_editable_flight(con, flight_id)
                if err:
                    raise historical.RecordError("No such editable flight.", 404 if err == "missing" else 403)
            links.forget(con, record_id, flight_ids)
            links.auto_link(con, web.now())
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


COMMENT_MAX = 4000


@routes.put("/api/flights/<int:flight_id>/comment")
def set_flight_comment(flight_id):
    con = web.conn()
    row, err = web.app_py.visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot comment on this flight"), 403
    comment = ((request.get_json(silent=True) or {}).get("comment") or "").strip() or None
    if comment and len(comment) > COMMENT_MAX:
        return jsonify(error="comment is too long (max 4000 characters)"), 400
    con.execute("UPDATE flights SET comment=? WHERE id=?", (comment, flight_id))
    con.commit()
    return jsonify(ok=True, comment=comment)


GOAL_MAX = 300


@routes.put("/api/flights/<int:flight_id>/goal")
def set_flight_goal(flight_id):
    """Type the flight goal when the logged one is missing or wrong; empty returns to the logged goal. Same rights
    as the comment; kept across a re-parse."""
    con = web.conn()
    _, err = web.app_py.visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot change the goal of this flight"), 403
    raw = (request.get_json(silent=True) or {}).get("goal")
    if raw is not None and not isinstance(raw, str):
        return jsonify(error="goal must be text"), 400
    goal = " ".join((raw or "").split()) or None
    if goal and len(goal) > GOAL_MAX:
        return jsonify(error=f"goal is too long (max {GOAL_MAX} characters)"), 400
    con.execute("UPDATE flights SET goal_override=? WHERE id=?", (goal, flight_id))
    con.commit()
    return jsonify(ok=True, goal=goal)


@routes.put("/api/flights/<int:flight_id>/location")
def set_flight_location(flight_id):
    """Set this flight's location by hand ({"place_id": id}; null = from GPS, or without GPS the project's default):
    its takeoff and landing location in the logbook, and where a track without GPS is drawn. Same rights as the goal;
    kept across a re-parse."""
    con = web.conn()
    _, err = web.app_py.visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot change the location of this flight"), 403
    place_id = web.app_py.parse_place_id(con, (request.get_json(silent=True) or {}).get("place_id"))
    if place_id is False or (place_id is not None and place_id not in
                             {p["id"] for p in web.app_py.origin_places(con, *origin_ids(con, flight_id))}):
        return jsonify(error="no such location"), 400  # also one this person may not see
    con.execute("UPDATE flights SET track_origin_place_id=? WHERE id=?", (place_id, flight_id))
    con.commit()
    return jsonify(ok=True)


@routes.get("/api/flights/location-choices")
def flight_location_choices():
    """The locations this person may set on flights (Change… in the logbook): [{id, name, indoor}]."""
    return jsonify(places=web.app_py.origin_places(web.conn()))


@routes.put("/api/flights/<int:flight_id>/tags")
def set_flight_tags(flight_id):
    """Set the tags of a logged flight ({"tags": [names]}; new names create tags, tags.py). Same rights as the goal;
    kept across a re-parse."""
    con = web.conn()
    _, err = web.app_py.visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot tag this flight"), 403
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            ids = tags.resolve(con, (request.get_json(silent=True) or {}).get("tags"), g.user["id"], web.now())
            tags.change(con, "flights", flight_id, replace=ids)
    except tags.TagError as exc:
        return jsonify(error=str(exc)), exc.status
    return jsonify(ok=True)


@routes.put("/api/flights/<int:flight_id>/preflight")
def set_flight_preflight(flight_id):
    """Confirm that the pre-flight inspection was completed for a logged flight without a checklist in its log
    ({"completed": true}, optionally with "special": the special conditions of the location, airspace or weather and
    their mitigation), or take the confirmation back (false). Same rights as the goal; kept across a re-parse."""
    con = web.conn()
    _, err = web.app_py.visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot confirm the pre-flight inspection of this flight"), 403
    body = request.get_json(silent=True) or {}
    completed = body.get("completed")
    if type(completed) is not bool:
        return jsonify(error="completed must be true or false"), 400
    try:
        special = historical.special_value(body.get("special"))
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status
    if completed:  # an earlier confirmation keeps who confirmed it and when; its note can be changed
        con.execute("UPDATE flights SET preflight_by=?, preflight_at=? WHERE id=? AND preflight_at IS NULL",
                    (g.user["id"], web.now(), flight_id))
        if "special" in body:
            con.execute("UPDATE flights SET preflight_special=? WHERE id=?", (special, flight_id))
    else:
        con.execute("UPDATE flights SET preflight_by=NULL, preflight_at=NULL, preflight_special=NULL WHERE id=?",
                    (flight_id,))
    con.commit()
    return jsonify(ok=True)


def drone_choices(con):
    """Fleet aircraft this user may link a recording to: all for admins, else those whose timeline or default project
    is one where the user may upload (so a recording is not moved into someone else's project)."""
    rows = con.execute("SELECT id, name, unique_id, status, default_project_id FROM drones ORDER BY name COLLATE NOCASE").fetchall()
    if g.user["is_admin"]:
        return [dict(id=r["id"], name=r["name"], unique_id=r["unique_id"], status=r["status"]) for r in rows]
    mine = {r[0] for r in con.execute("SELECT project_id FROM project_members WHERE user_id=? AND role IN ("
                                      + ",".join("?" * len(web.app_py.ADD_ROLES)) + ")", (g.user["id"], *web.app_py.ADD_ROLES))}
    periods = {}
    for r in con.execute("SELECT drone_id, project_id FROM drone_projects"):
        periods.setdefault(r[0], set()).add(r[1])
    return [dict(id=r["id"], name=r["name"], unique_id=r["unique_id"], status=r["status"]) for r in rows
            if (periods.get(r["id"], set()) | {r["default_project_id"]}) & mine]


@routes.get("/api/flights/<int:flight_id>/aircraft-choices")
def flight_aircraft_choices(flight_id):
    con = web.conn()
    _, err = web.app_py.visible_editable_flight(con, flight_id)
    if err:
        abort(404 if err == "missing" else 403)
    return jsonify(drones=drone_choices(con))


@routes.put("/api/flights/<int:flight_id>/aircraft")
def set_flight_aircraft(flight_id):
    """Link the recording this flight is in (the log's aircraft) to a fleet aircraft, or clear that manual link
    (null) so the name decides again: the same per-log assignment as Aircraft Edit mode, for people who may edit
    the flight. It applies to every flight of that recording and survives a re-parse. Its autopilot board then links the
    unlinked recordings on that board too; not with same_board false."""
    web.session_required()
    con = web.conn()
    row, err = web.app_py.visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot change the aircraft of this flight"), 403
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or "drone_id" not in body:
        return jsonify(error="send drone_id (or null to clear the manual assignment)"), 400
    drone_id = body["drone_id"]
    if drone_id is not None and (type(drone_id) is not int
                                 or drone_id not in {d["id"] for d in drone_choices(con)}):
        return jsonify(error="choose a fleet aircraft of a project you may upload to"), 400
    same_board = body.get("same_board", True)
    if not isinstance(same_board, bool):
        return jsonify(error="same_board must be true or false"), 400
    ac_id = con.execute("SELECT a.ac_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?",
                        (flight_id,)).fetchone()["ac_id"]
    with con:
        recording_links.link(con, row["log_id"], ac_id, drone_id, same_board)
    return jsonify(ok=True)


def can_upload(con, project_id):
    if not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        return False
    return web.app_py.role_on(con, project_id) in web.app_py.ADD_ROLES


@routes.get("/flight/<int:flight_id>")
def flight_page(flight_id):
    return web.send_page("flight.html")


@routes.route("/api/flights/<int:flight_id>/weather", methods=["GET", "POST"])
def flight_weather(flight_id):
    entry = next((r for r in web.app_py.logbook_rows(copy=False) if any(s["flight_id"] == flight_id for s in r["sources"])), None)
    if entry is None:
        abort(404)
    if entry.get("takeoff_location_inferred"):
        return jsonify(error="Weather needs logged takeoff coordinates; the displayed location is inferred from landing."), 400
    try:
        return jsonify(weather=weather.lookup(web.conn(), entry, fetch=request.method == "POST"))
    except weather.WeatherError as exc:
        return jsonify(error=str(exc)), exc.status


def flight_order_key(entry):
    """Takeoff time (else the set date, else the log's start), then the log file name in natural order and the flight
    number in the log: the order of the previous/next flight on the flight page, as in the logbook."""
    when = entry.get("takeoff_utc") or (entry["date_override"] + "T00:00:00Z" if entry.get("date_override") else "") \
        or entry.get("log_start_utc") or ""
    return when, date_suggest.natural_order(entry.get("log_name") or ""), entry.get("idx") or 0, entry["flight_id"]


def neighbour_flights(rows, entry):
    """(previous, next) flight id in the entry's project among the logbook rows the user may see; (None, None)
    without a project. Paper records are not flight pages."""
    if entry.get("project_id") is None:
        return None, None
    same = sorted((r for r in rows if r.get("project_id") == entry["project_id"] and not r.get("manual_id")
                   and r.get("flight_id") is not None), key=flight_order_key)
    at = next((i for i, r in enumerate(same) if r["flight_id"] == entry["flight_id"]), None)
    if at is None:
        return None, None
    return (same[at - 1]["flight_id"] if at > 0 else None), (same[at + 1]["flight_id"] if at + 1 < len(same) else None)


def overlapping_flights(rows, entry):
    """Other flights in the air at the same time as this entry (takeoff to landing), among the logbook rows the user
    may see: e.g. formation flights or docking. Paper records and flights without a trusted clock are left out."""
    def span(r):
        start = web.app_py.utc_epoch(r.get("takeoff_utc")) if r.get("date_ok") else None
        if start is None:
            return None
        end = web.app_py.utc_epoch(r.get("landing_utc"))
        return start, max(end if end is not None else start + (r.get("duration_s") or 0), start)
    mine = span(entry)
    if mine is None:
        return []
    out = []
    for r in rows:
        theirs = None if r.get("manual_id") or r.get("flight_id") is None or r is entry else span(r)
        if theirs is None or r["flight_id"] == entry["flight_id"] or theirs[0] >= mine[1] or theirs[1] <= mine[0]:
            continue
        out.append({k: r.get(k) for k in ("flight_id", "aircraft", "drone_id", "takeoff_utc", "landing_utc",
                                          "duration_s", "project_name", "simulation", "indoor")})
    return sorted(out, key=lambda r: (r["takeoff_utc"] or "", r["flight_id"]))


def place_model(con, entry, origin):
    """The 3D model of the location the flight landed at (else took off from, else whose centre its track without GPS
    is drawn around), or None."""
    for place_id in (entry.get("landing_place_id"), entry.get("takeoff_place_id"), (origin or {}).get("place_id")):
        if place_id is not None:
            model = places.model_payload(con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone())
            if model:
                return model
    return None


@routes.get("/api/flights/<int:flight_id>/detail")
def flight_detail(flight_id):
    """Everything for the flight page: the logbook entry (merged sources), this log's path, flight plan, moved
    waypoints, setting changes and messages."""
    rows = web.app_py.logbook_rows(copy=False)
    entry = next((dict(r) for r in rows if any(s["flight_id"] == flight_id for s in r["sources"])), None)
    if entry is None:
        abort(404)
    previous_flight_id, next_flight_id = neighbour_flights(rows, entry)
    con = web.conn()
    row = con.execute(
        "SELECT f.takeoff_time_s, f.landing_time_s, f.takeoff_utc, f.path_idx, l.paths_file, a.id AS aircraft_pk, a.name, a.ac_id,"
        " a.autopilot_versions, a.info_messages, a.info_messages_gz, a.preflight_checks, a.config_gz, l.id AS log_id, l.log_type,"
        " l.name AS log_name, l.log_path, l.start_utc AS log_start_utc, l.start_utc, l.timing, l.date_override"
        + (", f.path_gz" if web.app_py.HAVE_PATH_GZ else "") +
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id WHERE f.id=?",
        (flight_id,)).fetchone()
    changes = [dict(r) for r in con.execute(
        "SELECT time_s, utc, idx, var, from_value, to_value, in_flight FROM setting_changes"
        " WHERE aircraft_id=? ORDER BY time_s", (row["aircraft_pk"],))]
    config = db.unpack(row["config_gz"]) or {}
    days = web.app_py.clock_shift_days(row["log_start_utc"], row["date_override"])
    path = web.app_py.flight_path(row["paths_file"], row["path_idx"], days, row["path_gz"] if web.app_py.HAVE_PATH_GZ else None)
    path = servo_units.path_in_pprz(path, row["log_path"], row["config_gz"])
    web.app_py.apply_clock_to_obj(changes, days)
    takeoff = web.app_py.utc_epoch(web.app_py.shift_iso(row["takeoff_utc"], days))
    own = dict(takeoff_time_s=row["takeoff_time_s"], landing_time_s=row["landing_time_s"],
               base=takeoff - row["takeoff_time_s"] if takeoff is not None and row["takeoff_time_s"] is not None else None)
    path, messages, changes, from_other = web.app_py.combine_other_logs(
        con, own, path, db.info_messages(row), changes,
        [s["flight_id"] for s in entry["sources"] if s["flight_id"] != flight_id])
    name_setting_values(changes, config.get("settings"))
    invalid_reports = config.get("invalid_setting_reports") or []
    web.app_py.apply_clock_to_obj(invalid_reports, days)
    waypoint_moves = web.app_py.apply_clock_to_obj(config.get("waypoint_moves") or [], days)  # parser 1.22.0
    versions, from_gcs = web.app_py.with_gcs_autopilot_fallback(json.loads(row["autopilot_versions"] or "[]"), row["log_path"])
    origin = None
    if has_local_track(path):  # no GPS, only a local position: drawn from the flight's or project's location
        origin = track_origin(con, flight_id)
        path = place_local_track(path, origin)
        origin = origin or {}  # a track without GPS, drawn nowhere yet
    own, project = origin_ids(con, flight_id)
    drone = con.execute("SELECT * FROM drones WHERE id=?", (entry["drone_id"],)).fetchone() if entry.get("drone_id") else None
    location = dict(place_id=own, project_place=project_place(con, project), local_track=origin is not None,
                    places=web.app_py.origin_places(con, own, project)) if entry.get("can_edit_comment") else None
    return web.app_py.gzip_json(jsonify(
        track_origin=origin, location=location,
        entry=entry, flight_id=flight_id, log_id=row["log_id"], log_type=web.app_py._type_of(dict(row)),
        **{"operation": None, "time_zone": local_zone().key, **web.MODULES.extend("flight", con, entry)},
        previous_flight_id=previous_flight_id, next_flight_id=next_flight_id,
        overlapping_flights=overlapping_flights(rows, entry),
        aircraft_model_3d=drone["model_3d"] if drone else None,
        aircraft_model_file=fleet.model_payload(drone),
        place_model=place_model(con, entry, origin),
        technical_log=technical_log.of_flight(con, entry),
        configuration=configuration.of_flight(
            con, entry, [r for r in rows if entry.get("drone_id") and r.get("drone_id") == entry["drone_id"]]),
        aircraft_pk=row["aircraft_pk"],
        timing=web.app_py.log_timing(row),
        takeoff_time_s=row["takeoff_time_s"], landing_time_s=row["landing_time_s"],
        path=path, flight_plan=config.get("flight_plan"),
        battery=battery.airframe_battery((config.get("xml") or {}).get("airframe")),
        setting_changes=changes, invalid_setting_reports=invalid_reports, waypoint_moves=waypoint_moves,
        nav_origins=config.get("nav_origins") or [],  # parser 1.24.0
        info_messages=messages, path_points_from_other_log=from_other,
        preflight_checks=json.loads(row["preflight_checks"] or "[]"),
        autopilot_versions=versions, autopilot_versions_from_gcs=from_gcs))


def name_setting_values(changes, settings):
    """Names of the values of settings that have them (values="KILL|FAILSAFE|...", parser 1.21.0) as from_name and
    to_name of each change, by the setting's var (also for changes merged from the flight's other log)."""
    named = {s["var"]: s for s in settings or [] if s.get("var") and s.get("values") and s.get("min") is not None}
    for change in changes:
        setting = named.get(change.get("var"))
        if setting:
            change["from_name"] = setting_value_name(setting, change.get("from_value"))
            change["to_name"] = setting_value_name(setting, change.get("to_value"))


def setting_value_name(setting, value):
    """The name of a setting's value (values are the names of min, min + 1, ...), or None."""
    try:
        k = float(value) - float(setting["min"])
    except (TypeError, ValueError):
        return None
    names = setting["values"]
    return names[int(k)] if k == int(k) and 0 <= k < len(names) else None


@routes.get("/api/flights/<int:flight_id>/path")
def get_path(flight_id):
    where, params = web.app_py.flight_own_clause()
    row = web.conn().execute(
        "SELECT f.path_idx, l.paths_file, l.log_path, a.config_gz, l.start_utc, l.date_override"
        + (", f.path_gz" if web.app_py.HAVE_PATH_GZ else "") +
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
        f" JOIN logs l ON l.id = a.log_id WHERE f.id=? AND {where}", (flight_id, *params)).fetchone()
    if row is None:
        abort(404)
    path = web.app_py.flight_path(row["paths_file"], row["path_idx"], web.app_py.clock_shift_days(row["start_utc"], row["date_override"]),
                       row["path_gz"] if web.app_py.HAVE_PATH_GZ else None)
    path = servo_units.path_in_pprz(path, row["log_path"], row["config_gz"])
    if has_local_track(path):
        path = place_local_track(path, track_origin(web.conn(), flight_id))
    return web.app_py.gzip_json(jsonify(path))


@routes.post("/api/flights/<int:flight_id>/matlab")
def request_flight_matlab_export(flight_id):
    """Export one flight by its logbook number (``/flight/<id>``) from that recording's own log, for scripts such as
    MATLAB's pprz_fetch. ``{"check": true}`` (or form/query ``check=1``) only reports the job id and status, so a
    client can keep a local copy until the export would change."""
    matlab_export = web.app_py.matlab_module()
    con = web.conn()
    found = con.execute("SELECT a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?",
                        (flight_id,)).fetchone()
    if found is None:
        abort(404)
    row = web.app_py.visible_log(con, found["log_id"], web.app_py.MATLAB_LOG_COLUMNS)
    if problem := web.app_py.matlab_unsupported(row):
        return jsonify(error=problem), 409
    all_flights = web.app_py.matlab_flights(con, row["id"])
    flights = [f for f in all_flights if f["id"] == flight_id]
    if not flights:
        return jsonify(error="This flight has no takeoff time to export."), 409
    check = (request.get_json(silent=True) or {}).get("check") is True or request.values.get("check") == "1"
    try:
        job = web.app_py.submit_log_export(matlab_export, con, row, "flight", flights, all_flights, check=check)
    except matlab_export.ExportError as error:
        return jsonify(error=str(error)), 503
    out = dict(web.app_py.matlab_job_json(job), log_id=row["id"], flight_id=flight_id)
    return jsonify(out), 200 if check else 202


@routes.post("/api/flights/matlab")
def request_flights_matlab_export():
    """Export flights by their logbook numbers, one file per log, for scripts such as MATLAB's pprz_fetch.
    ``flight_ids`` (a list, or "1,3,4" as a form field) and ``scope``: ``selected`` (default) the given flights of
    each log, ``all`` every flight of those logs (not those judged ground, except the ones asked for), ``log`` the
    whole log of each. ``check`` only reports the job ids and their status, as /api/flights/<id>/matlab."""
    matlab_export = web.app_py.matlab_module()
    body = request.get_json(silent=True) or request.values
    raw = body.get("flight_ids")
    try:
        raw = [raw] if isinstance(raw, int) else raw.split(",") if isinstance(raw, str) else raw or []
        ids = [int(x) for x in raw if str(x).strip()]
    except (TypeError, ValueError):
        return jsonify(error="flight_ids must be flight numbers"), 400
    ids = list(dict.fromkeys(ids))
    scope = body.get("scope") or "selected"
    if not ids or len(ids) > 1000 or scope not in ("selected", "all", "log"):
        return jsonify(error="send 1 to 1000 flight_ids and scope selected, all or log"), 400
    check = body.get("check") in (True, "1", "true")
    con = web.conn()
    by_log = {}
    for fid in ids:
        found = con.execute("SELECT a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?",
                            (fid,)).fetchone()
        if found is None:
            return jsonify(error=f"no flight {fid}"), 404
        by_log.setdefault(found["log_id"], []).append(fid)
    exports = []
    for log_id, wanted in by_log.items():
        row = web.app_py.visible_log(con, log_id, web.app_py.MATLAB_LOG_COLUMNS)  # 404 for a log this user may not see
        if problem := web.app_py.matlab_unsupported(row):
            return jsonify(error=f"flight {wanted[0]}: {problem}"), 409
        all_flights = web.app_py.matlab_flights(con, log_id)
        flights = [f for f in all_flights if f["id"] in wanted or scope == "all" and f["verdict"] != "ground"]
        if scope != "log" and not flights:
            return jsonify(error=f"flight {wanted[0]} has no takeoff time to export"), 409
        try:
            job = web.app_py.submit_log_export(matlab_export, con, row, "log" if scope == "log" else "flights", flights,
                                    all_flights, check=check)
        except matlab_export.ExportError as error:
            return jsonify(error=str(error)), 503
        exports.append(dict(web.app_py.matlab_job_json(job), log_id=log_id, flight_ids=wanted, scope=scope))
    return jsonify(exports=exports), 200 if check else 202


@routes.get("/api/flights/<int:flight_id>/files")
def flight_files(flight_id):
    """The log a flight was recorded in and its original files (as /api/logs/<log>/download/<kind> names them),
    for clients that keep a local copy: ``sha256`` is the hash of the data file."""
    con = web.conn()
    found = con.execute("SELECT a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?",
                        (flight_id,)).fetchone()
    if found is None:
        abort(404)
    row = web.app_py.visible_log(con, found["log_id"], "id, name, sha256, log_type, data_path, log_path, size_bytes")
    files = [dict(kind=kind, name=web.app_py.safe_filename(Path(rel).name[:-3] if rel.endswith(".gz") else Path(rel).name),
                  url=f"/api/logs/{row['id']}/download/{kind}")
             for kind, rel in (("data", row["data_path"]), ("log", row["log_path"])) if rel]
    return jsonify(flight_id=flight_id, log_id=row["id"], name=row["name"], sha256=row["sha256"],
                   log_type=row["log_type"], size_bytes=row["size_bytes"], files=files)
