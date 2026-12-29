"""Fleet: the Aircraft page, fleet aircraft (drones) and their details, projects over time, serial numbers, the CSV
import, aircraft requests, and the aliases and autopilot boards that match uploaded logs to an aircraft.

Uploaded-log `aircraft` rows stay apart from these fleet identities (AGENTS.md). app.py adds the routes (web.Routes).
"""
import csv
import hashlib
import os
from datetime import datetime, timedelta
import json
import math
import re
import sqlite3

from flask import Response, abort, g, jsonify, request

from core import db
from fleet import aircraft_shared
from fleet import recording_links
from fleet import servo_units
from fleet import technical_log
from logbook import historical
from core import mail
from core import retention
from core import storage
import web
from core.config import env_bool

routes = web.Routes()


def parse_unique_id(raw):
    uid = (raw or "").strip()
    if not uid or len(uid) > 40:
        return False
    return uid


DRONE_STATUSES = ("Ready", "Maintenance", "Development", "Discard")


def parse_status(raw):
    if raw in (None, ""):
        return None
    key = str(raw).strip().casefold()
    for s in DRONE_STATUSES:
        if s.casefold() == key:
            return s
    return False


def clip_text(raw, max_len):
    v = (raw or "").strip()
    return v[:max_len] if v else None


def match_inventory_project(con, label):
    label = (label or "").strip()
    if not label or label.casefold() in ("none", "n/a", "-"):
        return None, None
    row = con.execute("SELECT id, name FROM projects WHERE name=?", (label,)).fetchone()
    if row:
        return row["id"], row["name"]
    want = web.app_py.fold_ac(label)
    hits = [r for r in con.execute("SELECT id, name FROM projects") if web.app_py.fold_ac(r["name"]) == want]
    if len(hits) == 1:
        return hits[0]["id"], hits[0]["name"]
    return None, label


def find_import_drone(con, name, uid):
    row = con.execute("SELECT * FROM drones WHERE unique_id=?", (uid,)).fetchone()
    if row:
        return row
    row = con.execute("SELECT * FROM drones WHERE name=?", (name,)).fetchone()
    if row:
        return row
    # Only fuzzy-match aircraft that do not already have a fleet serial, so a short
    # name like Splash cannot swallow later rows such as Splash White.
    want = web.app_py.fold_ac(name)
    hits = []
    for d in con.execute("SELECT * FROM drones"):
        have_uid = (d["unique_id"] or "").upper()
        if have_uid.startswith("TUD"):
            continue
        have = web.app_py.fold_ac(d["name"])
        if have == want or (have and len(have) >= 8 and want.startswith(have)):
            hits.append(d)
    if len(hits) == 1:
        return hits[0]
    return None


def unique_import_name(con, name, uid, drone_id=None):
    if not web.app_py.name_taken(con, name, drone_id):
        return name
    alt = f"{name} ({uid})"
    if len(alt) > 80:
        alt = alt[:80]
    if not web.app_py.name_taken(con, alt, drone_id):
        return alt
    n = 2
    while True:
        alt = f"{name} ({uid}-{n})"[:80]
        if not web.app_py.name_taken(con, alt, drone_id):
            return alt
        n += 1


def apply_drone_fields(con, drone_id, fields, old_name=None):
    con.execute(
        "UPDATE drones SET name=?, unique_id=?, default_project_id=?, manager_id=?, current_user=?,"
        " status=?, bought_on=?, inventory_project=?, comments=? WHERE id=?",
        (fields["name"], fields["unique_id"], fields["default_project_id"], fields["manager_id"],
         fields["current_user"], fields["status"], fields["bought_on"], fields["inventory_project"],
         fields["comments"], drone_id))
    if old_name and old_name.casefold() != fields["name"].casefold() and not web.app_py.name_taken(con, old_name, drone_id):
        try:
            con.execute("INSERT INTO drone_aliases (drone_id, alias) VALUES (?,?)", (drone_id, old_name))
        except sqlite3.IntegrityError:
            pass


SERIAL_PREFIX, SERIAL_DIGITS = "TUD", 5


SERIAL_FIRST = 401  # numbers up to TUD00400 may belong to old aircraft that are no longer listed: never reuse them


def next_serial(con):
    """The lowest free TUDxxxxx serial from SERIAL_FIRST on, so gaps left by removed aircraft there are filled first."""
    used = {int(r[0][len(SERIAL_PREFIX):]) for r in con.execute(
        "SELECT unique_id FROM drones WHERE unique_id LIKE ?", (SERIAL_PREFIX + "%",))
        if re.fullmatch(SERIAL_PREFIX + r"\d{%d}" % SERIAL_DIGITS, r[0], re.IGNORECASE)}
    n = next(i for i in range(SERIAL_FIRST, SERIAL_FIRST + len(used) + 1) if i not in used)
    return f"{SERIAL_PREFIX}{n:0{SERIAL_DIGITS}d}"


def unique_id_taken(con, uid, drone_id=None):
    row = con.execute("SELECT id FROM drones WHERE unique_id=?", (uid,)).fetchone()
    return bool(row and row["id"] != drone_id)


def relink_all_aircraft(con):
    cache = {}
    for r in con.execute("SELECT id FROM logs").fetchall():
        web.app_py.link_log_aircraft(con, r["id"], cache=cache)


def current_drone_project_id(periods):
    open_ = [p for p in periods if not p.get("end_date")]
    if len(open_) == 1:
        return open_[0]["project_id"]
    if periods:
        return max(periods, key=lambda p: (p.get("end_date") or p["start_date"] or "", p["start_date"] or ""))["project_id"]
    return None


def validate_drone_periods(periods):
    """periods is a list of {project_id, start_date, end_date}. Returns an error string or None."""
    if not periods:
        return None
    cleaned = []
    for p in periods:
        pid = web.app_py.parse_project_id(p.get("project_id"))
        if not pid:
            return "each period needs a project"
        start = web.app_py.parse_date_override(p.get("start_date"))  # None: from the start (only the first period)
        end = web.app_py.parse_date_override(p.get("end_date")) if p.get("end_date") not in (None, "") else None
        if start is False or end is False:
            return "enter dates as YYYY-MM-DD"
        if end and start and end < start:
            return "until must be on or after from"
        cleaned.append({"project_id": pid, "start_date": start, "end_date": end})
    if sum(1 for p in cleaned if p["start_date"] is None) > 1:
        return "only the first period can be without a from date"
    cleaned.sort(key=lambda p: (p["start_date"] or "", p["end_date"] or "9999-12-31"))
    prev_end = None
    for p in cleaned:
        end = p["end_date"] or "9999-12-31"
        if prev_end and (p["start_date"] or "") <= prev_end:
            return "these dates overlap; one aircraft cannot be on two projects on the same day"
        prev_end = end
    return None


def replace_drone_periods(con, drone_id, periods):
    err = validate_drone_periods(periods)
    if err:
        return err
    cleaned = []
    for p in periods:
        start = web.app_py.parse_date_override(p.get("start_date"))
        end = web.app_py.parse_date_override(p.get("end_date")) if p.get("end_date") not in (None, "") else None
        cleaned.append({"project_id": int(p["project_id"]), "start_date": start, "end_date": end})
    con.execute("DELETE FROM drone_projects WHERE drone_id=?", (drone_id,))
    for p in cleaned:
        if not web.app_py.live_project(con, p["project_id"]):
            return "no such project"
        con.execute(
            "INSERT INTO drone_projects (drone_id, project_id, start_date, end_date) VALUES (?,?,?,?)",
            (drone_id, p["project_id"], p["start_date"], p["end_date"]))
    current = current_drone_project_id(cleaned)
    con.execute("UPDATE drones SET default_project_id=? WHERE id=?", (current, drone_id))
    web.app_py.redo_undated_projects(con, drone_id=drone_id)
    return None


def import_drone_project_period(con, drone_id, project_id, start):
    periods = web.app_py.drone_periods(con, drone_id)
    before = [dict(p) for p in periods if (p["start_date"] or "") < start]
    after = [dict(p) for p in periods if (p["start_date"] or "") > start]
    previous_day = (datetime.strptime(start, "%Y-%m-%d").date() - timedelta(days=1)).isoformat()
    for p in before:
        if not p["end_date"] or p["end_date"] >= start:
            p["end_date"] = previous_day
    next_start = min((p["start_date"] for p in after), default=None)
    end = ((datetime.strptime(next_start, "%Y-%m-%d").date() - timedelta(days=1)).isoformat()
           if next_start else None)
    err = replace_drone_periods(con, drone_id, [
        *before, {"project_id": project_id, "start_date": start, "end_date": end}, *after])
    if err:
        raise historical.RecordError(err)
    rows = con.execute(
        "SELECT f.id, f.takeoff_utc, l.start_utc AS log_start_utc, l.date_override"
        " FROM flights f JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
        " WHERE a.drone_id=? AND (f.project_source='timeline'"
        " OR (f.project_source IS NULL AND f.project_id IS NULL))", (drone_id,)).fetchall()
    for row in rows:
        day = web.app_py.flight_calendar_day(row["takeoff_utc"], row["log_start_utc"], row["date_override"])
        if day and day >= start and (end is None or day <= end):
            con.execute("UPDATE flights SET project_id=?, project_source='timeline' WHERE id=?",
                        (project_id, row["id"]))


def fill_drone_defaults(con, drone_id):
    """Fill unassigned flights from this aircraft's project timeline."""
    web.app_py.assign_open_flights(con)


@routes.get("/aircraft")
def aircraft_page():
    return web.send_page("aircraft.html")


def _group_unlinked_by_board(entries):
    """One Aircraft-page row per flight-controller id, even if airframe names differ."""
    leftover, by_board = [], {}
    for e in entries:
        bids = e.get("board_ids") or []
        if len(bids) != 1:
            leftover.append(e)
            continue
        by_board.setdefault(bids[0], []).append(e)
    out = leftover
    for bid, group in by_board.items():
        if len(group) == 1:
            e = dict(group[0])
            e.setdefault("names", [e["name"]])
            out.append(e)
            continue
        names, folders, cand, seen_c, autopilots = [], [], [], set(), []
        count = 0
        for e in sorted(group, key=lambda x: (-x["count"], x["name"].casefold())):
            names.append(e["name"])
            count += e["count"]
            autopilots += [f for f in e.get("autopilots") or [] if f not in autopilots]
            for folder in e["folders"]:
                if folder not in folders:
                    folders.append(folder)
            for c in e.get("candidates") or []:
                if c["id"] not in seen_c:
                    seen_c.add(c["id"])
                    cand.append(c)
        out.append({
            "name": names[0], "names": names, "count": count,
            "folders": folders, "board_ids": [bid], "candidates": cand, "autopilots": autopilots,
        })
    out.sort(key=lambda e: (-e["count"], e["name"].casefold()))
    return out


def fleet_payload(con, include_unlinked=False, project_ids=None, manager_id=None):
    """Fleet list. Unlinked log names and the project menu are only filled when include_unlinked is true.
    project_ids, if given, keeps only aircraft whose default or timeline project is in that set, plus the ones
    manager_id is the responsible person of (issue 225: everyone sees the drones they are responsible for), and
    leaves out the other projects of those aircraft."""
    drones, names = web.app_py.drone_name_map(con)
    if project_ids is None:
        rows = con.execute("SELECT * FROM drones ORDER BY name")
    else:
        q = ",".join("?" * len(project_ids))
        rows = con.execute(
            f"SELECT * FROM drones WHERE manager_id=? OR default_project_id IN ({q})"
            f" OR id IN (SELECT drone_id FROM drone_projects WHERE project_id IN ({q})) ORDER BY name",
            (manager_id, *project_ids, *project_ids))
    fleet = []
    flies = web.app_py.drone_autopilot_counts(con) if include_unlinked else {}
    for d in rows:
        item = web.app_py.drone_payload(con, d)
        if project_ids is not None:
            web.app_py.hide_other_projects(item, project_ids)
        item["can_edit"] = web.app_py.can_edit_drone_details(con, d)
        if include_unlinked:  # for the Link to aircraft list: the same autopilot first
            item["autopilots"] = sorted(flies.get(d["id"], {}))
        fleet.append(item)
    unlinked, projects = [], []
    if include_unlinked:
        seen = {}
        for a in con.execute(
                "SELECT a.name AS ac_name, l.name AS log_name, l.log_type FROM aircraft a "
                "JOIN logs l ON l.id = a.log_id WHERE a.drone_id IS NULL AND a.name IS NOT NULL "
                "AND TRIM(a.name) != ''"):
            ac_name = (a["ac_name"] or "").strip()
            if not ac_name or web.app_py.resolve_drone(names, drones, ac_name) is not None:
                continue
            key = ac_name.casefold()
            if key in names and names[key] is None:
                continue
            e = seen.setdefault(key, {"name": ac_name, "count": 0, "folders": [], "board_ids": [], "autopilots": []})
            e["count"] += 1
            if (family := web.app_py.log_autopilot(a["log_type"], a["log_name"])) and family not in e["autopilots"]:
                e["autopilots"].append(family)
            for folder in web.app_py.log_folder_labels(a["log_name"]):
                if folder not in e["folders"]:
                    e["folders"].append(folder)
            for tok in web.app_py.identity_tokens(ac_name):
                if tok not in e["board_ids"]:
                    e["board_ids"].append(tok)
        unlinked = []
        for e in seen.values():
            cand, seen_ids = [], set()
            for folder in e["folders"]:
                for d in web.app_py.matching_drones_for_folder(con, folder):
                    if d["id"] not in seen_ids:
                        seen_ids.add(d["id"])
                        cand.append({"id": d["id"], "name": d["name"]})
            e["candidates"] = cand
            unlinked.append(e)
        unlinked = _group_unlinked_by_board(unlinked)
        projects = [dict(id=p["id"], name=p["name"], archived=p["archived_at"] is not None)  # archived: not offered
                    for p in con.execute("SELECT id, name, archived_at FROM projects ORDER BY name")]
    ambiguous = []
    if include_unlinked:
        for row in con.execute("SELECT name FROM ambiguous_drone_names ORDER BY name"):
            recordings = []
            for r in con.execute(
                    "SELECT a.log_id,a.ac_id,a.drone_id,a.mcu_uid,a.simulation,b.drone_id AS board_drone_id,"
                    " l.name AS log_name, l.log_type,"
                    " EXISTS(SELECT 1 FROM log_aircraft_links x WHERE x.log_id=a.log_id AND x.ac_id=a.ac_id) AS manual"
                    " FROM aircraft a JOIN logs l ON l.id=a.log_id LEFT JOIN drone_boards b ON b.mcu_uid=a.mcu_uid"
                    " WHERE TRIM(a.name)=? COLLATE NOCASE ORDER BY l.name,a.ac_id", (row["name"],)):
                r = dict(r)
                r["autopilot"] = web.app_py.log_autopilot(r.pop("log_type"), r["log_name"])
                # A simulated run reports the PC's machine ID, which is not a board (see link_log_aircraft).
                if (json.loads(r.pop("simulation") or "{}") or {}).get("detected"):
                    r["mcu_uid"] = r["board_drone_id"] = None
                recordings.append(r)
            ambiguous.append(dict(name=row["name"], recordings=recordings,
                                  default_name=web.app_py.is_default_log_name(row["name"])))  # always shared
    excluded = web.app_py.board_payload(con, None) if include_unlinked else []
    return dict(drones=fleet, unlinked=unlinked, projects=projects, ambiguous=ambiguous, excluded_boards=excluded)


@routes.get("/api/drones")
def list_drones():
    """Fleet aircraft. Non-admins see aircraft of the projects they belong to and those they are responsible for."""
    con = web.conn()
    admin = bool(g.user["is_admin"])
    pids = None
    if not admin:
        pids = [r["project_id"] for r in con.execute(
            "SELECT project_id FROM project_members WHERE user_id=?", (g.user["id"],))]
    roles = {r["project_id"]: r["role"] for r in con.execute(
        "SELECT project_id, role FROM project_members WHERE user_id=?", (g.user["id"],))}
    request_projects = [] if admin else [dict(id=r["id"], name=r["name"]) for r in con.execute(
        "SELECT id, name FROM projects WHERE archived_at IS NULL ORDER BY name") if roles.get(r["id"]) in web.app_py.ADD_ROLES]
    return jsonify(**fleet_payload(con, include_unlinked=admin, project_ids=pids, manager_id=g.user["id"]),
                   hide_unlinked_aircraft=env_bool("HIDE_UNLINKED_AIRCRAFT"), next_serial=next_serial(con) if admin else None,
                   requests=drone_requests_payload(con), request_projects=request_projects)


def drone_requests_payload(con):
    """Pending aircraft requests this user may see: their own, those of projects they manage, all for admins."""
    out = []
    for r in con.execute(
            "SELECT r.*, p.name AS project_name, COALESCE(u.display_name, u.username) AS requested_by_name"
            " FROM drone_requests r JOIN projects p ON p.id=r.project_id JOIN users u ON u.id=r.requested_by"
            " ORDER BY r.created_at, r.id"):
        decide = web.app_py.manages_project(con, r["project_id"])
        if not decide and r["requested_by"] != g.user["id"]:
            continue
        out.append(dict(id=r["id"], name=r["name"], comments=r["comments"],
                        project_id=r["project_id"], project_name=r["project_name"], requested_by=r["requested_by"],
                        requested_by_name=r["requested_by_name"], created_at=r["created_at"], can_decide=decide))
    return out


def notify_request_deciders(con, project_id, subject, text):
    """New aircraft request: mail the project's managers and the administrators."""
    for r in con.execute("SELECT m.user_id FROM project_members m JOIN users u ON u.id=m.user_id"
                         " WHERE m.project_id=? AND m.role='manager' AND u.is_admin=0", (project_id,)).fetchall():
        mail.notify(con, r["user_id"], "requests", subject, text, "/aircraft")
    mail.notify_admins(con, subject, text, "/aircraft")


@routes.post("/api/drone-requests")
def request_drone():
    """A member who may add logs to a project asks for a new aircraft there; an admin or project manager decides.
    flight_ids: flights to link to it once approved, with the others on their autopilot board unless same_board is false.
    Nothing is reserved: the name is checked, and the serial generated, when it is approved."""
    web.session_required()
    body = request.get_json(silent=True) or {}
    con = web.conn()
    try:
        project_id = int(body.get("project_id"))
    except (TypeError, ValueError):
        return jsonify(error="choose a project"), 400
    project = con.execute("SELECT name FROM projects WHERE id=?", (project_id,)).fetchone()
    if project is None:
        return jsonify(error="no such project"), 404
    if web.app_py.role_on(con, project_id) not in web.app_py.ADD_ROLES:
        abort(403)
    name = (body.get("name") or "").strip()
    if not name or len(name) > 80:
        return jsonify(error="an aircraft name is required (max 80 characters)"), 400
    comments = clip_text(body.get("comments"), 400)
    try:
        wanted, same_board = recording_links.requested_flights(con, body)
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    cur = con.execute("INSERT INTO drone_requests (project_id, requested_by, name, comments, created_at)"
                      " VALUES (?,?,?,?,?)", (project_id, g.user["id"], name, comments, web.now()))
    recording_links.remember_request(con, cur.lastrowid, wanted, same_board)
    who = g.user["display_name"] or g.user["username"]
    notify_request_deciders(con, project_id, f"Aircraft request: {name} for {project['name']}",
                            f"{who} asks to add the aircraft {name} to the project "
                            f"{project['name']}." + (f"\n\n{comments}" if comments else "")
                            + "\n\nApprove or reject it on the Aircraft page.")
    con.commit()
    return jsonify(id=cur.lastrowid), 201


def drone_request_row(con, request_id):
    row = con.execute("SELECT r.*, p.name AS project_name FROM drone_requests r JOIN projects p ON p.id=r.project_id"
                      " WHERE r.id=?", (request_id,)).fetchone()
    if row is None:
        abort(404)
    return row


@routes.post("/api/drone-requests/<int:request_id>/approve")
def approve_drone_request(request_id):
    """Create the requested aircraft in its project (as an admin adding it would), linked to the requester as
    manager; it gets the next free serial. 409 when its name is taken by now."""
    web.session_required()
    con = web.conn()
    row = drone_request_row(con, request_id)
    if not web.app_py.manages_project(con, row["project_id"]):
        abort(403)
    try:
        drone_id, uid = create_drone(con, dict(name=row["name"], default_project_id=row["project_id"],
                                               comments=row["comments"],
                                               manager_id=row["requested_by"]))
    except DroneError as exc:
        con.rollback()
        if exc.status == 409:
            return jsonify(error=f"Cannot approve: {exc}. Reject the request with a note, or rename the existing "
                                 "aircraft first."), 409
        return jsonify(error=str(exc)), exc.status
    linked = recording_links.link_requested(con, request_id, drone_id)
    con.execute("DELETE FROM drone_requests WHERE id=?", (request_id,))
    mail.notify(con, row["requested_by"], "requests", f"Aircraft approved: {row['name']}",
                f"Your request to add {row['name']} to {row['project_name']} was approved. Its serial is {uid}."
                + (" The flight you requested it for is linked to it." if linked else ""),
                f"/aircraft/{drone_id}")
    con.commit()
    return jsonify(id=drone_id, unique_id=uid)


@routes.delete("/api/drone-requests/<int:request_id>")
def reject_drone_request(request_id):
    """Reject (admin or project manager; the requester gets a mail with the optional reason) or withdraw (the
    requester's own, no mail) a request. Either way it is removed."""
    web.session_required()
    con = web.conn()
    row = drone_request_row(con, request_id)
    decide = web.app_py.manages_project(con, row["project_id"])
    if not decide and row["requested_by"] != g.user["id"]:
        abort(403)
    reason = clip_text((request.get_json(silent=True) or {}).get("reason"), 400)
    con.execute("DELETE FROM drone_requests WHERE id=?", (request_id,))
    if decide and row["requested_by"] != g.user["id"]:
        mail.notify(con, row["requested_by"], "requests", f"Aircraft request rejected: {row['name']}",
                    f"Your request to add {row['name']} to {row['project_name']} was rejected."
                    + (f"\n\nReason: {reason}" if reason else ""), "/aircraft")
    con.commit()
    return jsonify(ok=True)


@routes.get("/api/admin/drones")
def admin_drones():
    """Fleet aircraft, aliases, unlinked names from logs, and projects for the default-project menu."""
    web.admin_required()
    con = web.conn()
    return jsonify(**fleet_payload(con, include_unlinked=True), next_serial=next_serial(con))


class DroneError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def manager_fields(con, body, row=None):
    """The aircraft manager's account id from body: manager_id, or a manager name naming exactly one active,
    non-external account. Unchanged (row's) when neither is sent. A manager is always a person: free text, an unknown
    account or clearing a set manager raises DroneError."""
    current = row["manager_id"] if row else None
    if body.get("manager_id") not in (None, ""):
        try:
            uid = int(body["manager_id"])
        except (TypeError, ValueError):
            raise DroneError("no such person") from None
        if uid != current and not con.execute(
                "SELECT 1 FROM users WHERE id=? AND is_active=1 AND is_external=0", (uid,)).fetchone():
            raise DroneError("no such person")
        return uid
    name = (body.get("manager") or "").strip()
    if name:
        uid = db.user_by_name(con, name)
        if uid is None:
            raise DroneError(f"the manager must be a registered person; '{name}' is not exactly one account")
        return uid
    if current and ("manager" in body or "manager_id" in body):
        raise DroneError("an aircraft keeps its manager; pick another person instead")
    return current


def create_drone(con, body):
    """Add a fleet aircraft (admin form, or an approved request); relinks logs. Raises DroneError. Caller commits."""
    name = (body.get("name") or "").strip()
    if not name or len(name) > 80:
        raise DroneError("an aircraft name is required (max 80 characters)")
    # without a serial the aircraft gets the next free one
    uid = parse_unique_id(body.get("unique_id")) if (body.get("unique_id") or "").strip() else next_serial(con)
    if uid is False:
        raise DroneError("the unique ID can have at most 40 characters")
    project_id = web.app_py.parse_project_id(body.get("default_project_id"))
    if project_id is False:
        raise DroneError("no such project")
    if web.app_py.name_taken(con, name):
        raise DroneError("that name is already used by an aircraft or alias", 409)
    if unique_id_taken(con, uid):
        raise DroneError("that ID is already used by another aircraft", 409)
    if project_id is not None and not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        raise DroneError("no such project", 404)
    status = parse_status(body.get("status")) if "status" in body else None
    if status is False:
        raise DroneError("status must be Ready, Maintenance, Development or Discard")
    manager_id = manager_fields(con, body)
    if manager_id is None:
        raise DroneError("choose the aircraft's manager (a registered person)")
    try:
        cur = con.execute(
            "INSERT INTO drones (name, unique_id, default_project_id, manager_id, current_user, status,"
            " bought_on, inventory_project, comments, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (name, uid, project_id, manager_id, clip_text(body.get("current_user"), 80),
             status, clip_text(body.get("bought_on"), 20), clip_text(body.get("inventory_project"), 80),
             clip_text(body.get("comments"), 400), web.now()))
    except sqlite3.IntegrityError:
        raise DroneError("that ID is already used by another aircraft", 409) from None
    relink_all_aircraft(con)
    web.app_py.seed_drone_period(con, cur.lastrowid, project_id)  # from the start: earlier logs of this aircraft count too
    fill_drone_defaults(con, cur.lastrowid)
    return cur.lastrowid, uid


@routes.post("/api/admin/drones")
def admin_add_drone():
    web.admin_required()
    con = web.conn()
    try:
        drone_id, uid = create_drone(con, request.get_json(silent=True) or {})
    except DroneError as exc:
        con.rollback()
        return jsonify(error=str(exc)), exc.status
    con.commit()
    return jsonify(id=drone_id, unique_id=uid)


# What a project manager (or the aircraft's linked manager) may change; name, serial, projects stay with admins.
DRONE_DETAIL_FIELDS = {"status", "current_user", "comments", "manager", "manager_id", "model_3d", "model_axes"}


DRONE_MODELS_3D = ("quad", "plane", "custom")  # the aircraft drawn in a flight's 3D view; custom: its uploaded model
MODEL_FORMATS = {"glb": "model/gltf-binary", "stl": "model/stl", "obj": "model/obj"}
MODEL_MAX_BYTES = 10 << 20
MODEL_AXES = re.compile(r"[+-][xyz],[+-][xyz]")  # nose,up


def parse_model_axes(value):
    """ "+z,+y" (nose, then up; two different axes), or None when not valid."""
    value = (value or "").strip().lower() if isinstance(value, str) else ""
    return value if MODEL_AXES.fullmatch(value) and value[1] != value[4] else None


def model_format(name, data):
    """The format of an uploaded 3D model (glb, stl or obj), from its extension, checked against its content."""
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext == "glb":
        return ext if data[:4] == b"glTF" else None
    if ext == "stl":
        binary = len(data) >= 84 and len(data) == 84 + 50 * int.from_bytes(data[80:84], "little")
        return ext if binary or (data[:5].lower() == b"solid" and b"facet" in data[:4096]) else None
    if ext == "obj":
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            return None
        # [^\S\n]: spaces within the line only; \s would search a file of empty lines again from each of them
        return ext if all(re.search(rf"^[^\S\n]*{letter}\s", text, re.M) for letter in "vf") else None
    return None


MODEL_TOTAL_BYTES = 30 << 20   # the model and its part files together
MODEL_PARTS_MAX = 40
PART_CURVE_MAX = 20  # points of a tilt part's angle curve
MODEL_FILE_NAME = re.compile(r"[0-9a-f]{64}\.(glb|stl|obj)")
PART_AXES = re.compile(r"(local)?[+-][xyz]")


def model_files(d):
    """The stored files of an aircraft's model: the model and its part files."""
    parts = json.loads(d["model_parts"] or "[]") if d and d["model_parts"] else []
    return {rel for rel in [d["model_file"] if d else None, *(p.get("file") for p in parts)] if rel}


def drop_model_files(con, rels, drone_id):
    """Remove stored model files no aircraft or location uses any more (files are named by content, so they can
    share one)."""
    for rel in rels:
        used = con.execute("SELECT 1 FROM drones WHERE id<>? AND (model_file=? OR instr(model_parts, ?) > 0)",
                           (drone_id, rel, rel)).fetchone()
        mine = con.execute("SELECT 1 FROM drones WHERE id=? AND (model_file=? OR instr(model_parts, ?) > 0)",
                           (drone_id, rel, rel)).fetchone()
        place = con.execute("SELECT 1 FROM places WHERE model_file=?", (rel,)).fetchone()
        if not used and not mine and not place:
            (web.STORAGE_DIR / rel).unlink(missing_ok=True)


def _store(data, fmt):
    """Store a model file by its content; returns its path under LOG_DIR."""
    rel = f"models/{hashlib.sha256(data).hexdigest()}.{fmt}"
    path = web.STORAGE_DIR / rel
    if not path.is_file():
        path.parent.mkdir(parents=True, exist_ok=True)
        web.app_py.write_atomic(path, data)
    return rel


def _number(value, limit=1e7):
    if value is None or value == "":
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or abs(value) > limit:
        raise ValueError("a part has a value that is not a number")
    return float(value)


def parse_model_parts(raw, uploads):
    """The moving parts of a model, checked: each a named object of the model file (node) or an uploaded part file,
    moved by one actuator: tilt (the angle follows the value through min, neutral, max, or a curve of [value, angle]
    points) or spin (speed with the value). on: the index of the part it is attached to (moves with), or None.
    uploads: the part files of this request by key -> (rel, name)."""
    try:
        parts = json.loads(raw or "[]")
    except ValueError:
        raise ValueError("the parts are not valid JSON") from None
    if not isinstance(parts, list) or len(parts) > MODEL_PARTS_MAX:
        raise ValueError(f"at most {MODEL_PARTS_MAX} parts")
    out = []
    for p in parts:
        if not isinstance(p, dict):
            raise ValueError("a part is not valid")
        part = {}
        if p.get("upload") is not None:
            if p["upload"] not in uploads:
                raise ValueError("a part file is missing")
            part["file"], part["file_name"] = uploads[p["upload"]]
        elif p.get("file"):
            if not isinstance(p["file"], str) or not MODEL_FILE_NAME.fullmatch(p["file"].removeprefix("models/")):
                raise ValueError("a part file is not valid")
            part["file"], part["file_name"] = "models/" + p["file"].removeprefix("models/"), str(p.get("file_name") or "")[:120]
        elif isinstance(p.get("node"), str) and p["node"].strip():
            part["node"] = p["node"].strip()[:200]
        else:
            raise ValueError("choose the object or file of each part")
        actuator = p.get("actuator")
        part["actuator"] = actuator.strip()[:80] if isinstance(actuator, str) else ""
        part["motion"] = p.get("motion") if p.get("motion") in ("tilt", "spin") else "tilt"
        axis = p.get("axis") if isinstance(p.get("axis"), str) else "+x"
        if not PART_AXES.fullmatch(axis):
            raise ValueError("a part has an axis that is not valid")
        part["axis"] = axis
        pivot = p.get("pivot")
        if pivot is not None:
            if not isinstance(pivot, list) or len(pivot) != 3:
                raise ValueError("a part's pivot needs x, y and z")
            pivot = [_number(v) for v in pivot]
            if None in pivot:
                raise ValueError("a part's pivot needs x, y and z")
        part["pivot"] = pivot
        for key in ("min", "neutral", "max"):
            part[key] = _number(p.get(key))
        for key in ("angle_min", "angle_max"):
            part[key] = _number(p.get(key), 3600)
        part["curve"] = _curve(p.get("curve")) if part["motion"] == "tilt" else None
        on = p.get("on")
        if on is not None and (isinstance(on, bool) or not isinstance(on, int) or not 0 <= on < len(parts)
                               or on == len(out)):
            raise ValueError("a part moves with a part that is not there")
        part["on"] = on
        out.append(part)
    for i in range(len(out)):  # no part moves with itself through others
        seen, j = {i}, out[i]["on"]
        while j is not None:
            if j in seen:
                raise ValueError("parts cannot move with each other in a circle")
            seen.add(j)
            j = out[j]["on"]
    return out


def _curve(raw):
    """A tilt part's angle curve: 2 to PART_CURVE_MAX [value, angle] points, by value (straight between them)."""
    if raw is None or raw == []:
        return None
    if not isinstance(raw, list) or not 2 <= len(raw) <= PART_CURVE_MAX \
            or not all(isinstance(pt, list) and len(pt) == 2 for pt in raw):
        raise ValueError(f"a curve needs 2 to {PART_CURVE_MAX} points of value and angle")
    points = sorted([_number(v), _number(a, 3600)] for v, a in raw)
    if any(None in pt for pt in points) or len({v for v, _ in points}) < len(points):
        raise ValueError("a curve needs a value and angle in each point, each value once")
    return points


def model_payload(d):
    """What a 3D view needs to load an aircraft's uploaded model and move its parts, or None."""
    if not d or not d["model_file"]:
        return None
    rel = d["model_file"]
    parts = json.loads(d["model_parts"] or "[]") if "model_parts" in d.keys() else []
    for p in parts:
        if p.get("file"):
            p["url"] = f"/api/drones/{d['id']}/model/{p['file'].rsplit('/', 1)[-1]}"
            p["format"] = p["file"].rsplit(".", 1)[-1]
    return dict(url=f"/api/drones/{d['id']}/model?v={rel.rsplit('/', 1)[-1][:12]}",
                format=rel.rsplit(".", 1)[-1], axes=d["model_axes"] or "+z,+y", name=d["model_file_name"],
                parts=parts)


def read_model_upload(upload, budget):
    """(data, format) of an uploaded model file, within the bytes left of budget; raises ValueError."""
    data = upload.stream.read(min(MODEL_MAX_BYTES, budget) + 1)
    if len(data) > MODEL_MAX_BYTES:
        raise ValueError(f"{upload.filename} is larger than 10 MB")
    if len(data) > budget:
        raise ValueError("the model and its parts are larger than 30 MB together")
    fmt = model_format(upload.filename, data)
    if fmt is None:
        raise ValueError(f"{upload.filename} is not a 3D model this server reads: upload a .glb, .stl or .obj file")
    return data, fmt


@routes.post("/api/drones/<int:drone_id>/model")
def upload_drone_model(drone_id):
    """Save the aircraft's own 3D model: a new model file (GLB, STL or OBJ, at most 10 MB; optional when it has one),
    its axes and its moving parts (JSON; a part file is sent as part:<key> and named in the part by upload: <key>).
    A new model file makes it the aircraft's 3D model."""
    web.session_required()
    con = web.conn()
    row = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if row is None:
        return jsonify(error="no such aircraft"), 404
    if not web.app_py.can_edit_drone_details(con, row):
        abort(403)
    upload = request.files.get("file")
    if (upload is None or not upload.filename) and not row["model_file"]:
        return jsonify(error="choose a 3D model file (.glb, .stl or .obj)"), 400
    budget, uploads = MODEL_TOTAL_BYTES, {}
    try:
        files = {}
        if upload is not None and upload.filename:
            data, fmt = read_model_upload(upload, budget)
            budget -= len(data)
            files["file"] = (data, fmt, os.path.basename(upload.filename.replace("\\", "/"))[:120])
        for key, part in request.files.items():
            if key.startswith("part:") and part.filename:
                data, fmt = read_model_upload(part, budget)
                budget -= len(data)
                files[key] = (data, fmt, os.path.basename(part.filename.replace("\\", "/"))[:120])
        fmt = files["file"][1] if "file" in files else row["model_file"].rsplit(".", 1)[-1]
        axes = parse_model_axes(request.form.get("axes") or row["model_axes"] or ("+z,+y" if fmt == "glb" else "+x,+z"))
        if axes is None:
            raise ValueError("choose two different axes for the nose and up")
        uploads = {key[5:]: (_store(data, f), name) for key, (data, f, name) in files.items() if key != "file"}
        parts = (parse_model_parts(request.form.get("parts"), uploads) if "parts" in request.form
                 else json.loads(row["model_parts"] or "[]"))
    except ValueError as exc:
        drop_model_files(con, [r for r, _ in uploads.values()], drone_id)
        return jsonify(error=str(exc)), 400
    rel, name = row["model_file"], row["model_file_name"]
    if "file" in files:
        rel, name = _store(files["file"][0], files["file"][1]), files["file"][2]
    con.execute("UPDATE drones SET model_3d=CASE WHEN ? THEN 'custom' ELSE model_3d END, model_file=?, model_file_name=?,"
                " model_axes=?, model_parts=? WHERE id=?",
                ("file" in files, rel, name, axes, json.dumps(parts) if parts else None, drone_id))
    drop_model_files(con, model_files(row), drone_id)
    drop_model_files(con, [r for r, _ in uploads.values()], drone_id)  # sent but not used by a part
    con.commit()
    return jsonify(ok=True, model=model_payload(con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()))


@routes.delete("/api/drones/<int:drone_id>/model")
def delete_drone_model(drone_id):
    """Remove the aircraft's uploaded 3D model and its parts; when it was the 3D model, the model is guessed per
    flight again."""
    web.session_required()
    con = web.conn()
    row = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if row is None:
        return jsonify(error="no such aircraft"), 404
    if not web.app_py.can_edit_drone_details(con, row):
        abort(403)
    con.execute("UPDATE drones SET model_file=NULL, model_file_name=NULL, model_axes=NULL, model_parts=NULL,"
                " model_3d=CASE model_3d WHEN 'custom' THEN NULL ELSE model_3d END WHERE id=?", (drone_id,))
    drop_model_files(con, model_files(row), drone_id)
    con.commit()
    return jsonify(ok=True)


@routes.get("/api/drones/<int:drone_id>/model")
@routes.get("/api/drones/<int:drone_id>/model/<name>")
def get_drone_model(drone_id, name=None):
    """The aircraft's uploaded 3D model, or one of its part files, for the 3D view of its flights (any signed-in
    browser)."""
    web.session_required()
    row = web.conn().execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if row is None or not row["model_file"]:
        abort(404)
    rel = row["model_file"]
    if name is not None:
        rel = "models/" + name
        if not MODEL_FILE_NAME.fullmatch(name) or rel not in model_files(row):
            abort(404)
    if not (web.STORAGE_DIR / rel).is_file():
        abort(404)
    response = storage.send_stored(web.STORAGE_DIR / rel, False, MODEL_FORMATS[rel.rsplit(".", 1)[-1]])
    if request.args.get("v") or name:  # the URL names the content
        response.headers["Cache-Control"] = "private, max-age=31536000, immutable"
    return response


@routes.get("/api/drones/<int:drone_id>/actuators")
def drone_actuators(drone_id):
    """For the 3D model editor: the servos of the aircraft's newest logged airframe (Paparazzi; with their limits in
    pprz units, as starting values) and its newest flights that this user may see, to test the moving parts with."""
    web.session_required()
    con = web.conn()
    row = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if row is None:
        return jsonify(error="no such aircraft"), 404
    if not web.app_py.can_edit_drone_details(con, row):
        abort(403)
    servos = []
    for (config,) in con.execute(
            "SELECT a.config_gz FROM aircraft a JOIN logs l ON l.id = a.log_id WHERE a.drone_id=?"
            " AND a.config_gz IS NOT NULL ORDER BY COALESCE(l.start_utc, l.uploaded_at) DESC LIMIT 5", (drone_id,)):
        servos = servo_units.servos_of(config)
        if servos:
            break
    where, params = web.app_py.flight_own_clause()
    flights = [dict(id=r["id"], takeoff_utc=r["takeoff_utc"]) for r in con.execute(
        "SELECT f.id, f.takeoff_utc FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
        f" JOIN logs l ON l.id = a.log_id WHERE a.drone_id=? AND {where}"
        " ORDER BY f.takeoff_utc DESC LIMIT 20", (drone_id, *params))]
    return jsonify(servos=[servo_units.pprz_limits(servo) for servo in servos], flights=flights)


@routes.post("/api/drones/<int:drone_id>/model-parts-in-pprz")
def model_parts_in_pprz(drone_id):
    """The moving parts of a description file from before these had pprz units, corrected as the saved ones were
    (servo_units.correct_saved_parts). Saves nothing."""
    web.session_required()
    con = web.conn()
    row = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if row is None:
        return jsonify(error="no such aircraft"), 404
    if not web.app_py.can_edit_drone_details(con, row):
        abort(403)
    parts = (request.get_json(silent=True) or {}).get("parts")
    if not isinstance(parts, list) or len(parts) > MODEL_PARTS_MAX:
        return jsonify(error=f"at most {MODEL_PARTS_MAX} parts"), 400
    return jsonify(parts=servo_units.parts_in_pprz(parts, servo_units.airframes_of(con, drone_id)))


@routes.put("/api/admin/drones/<int:drone_id>")
@routes.put("/api/drones/<int:drone_id>")
def admin_update_drone(drone_id):
    """Change an aircraft. Admins change everything; project managers and its linked manager only the details."""
    body = request.get_json(silent=True) or {}
    con = web.conn()
    row = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if row is None:
        return jsonify(error="no such aircraft"), 404
    if not g.user["is_admin"]:
        if not web.app_py.can_edit_drone_details(con, row):
            abort(403)
        if set(body) - DRONE_DETAIL_FIELDS:
            return jsonify(error="only administrators change the name, serial or project of an aircraft"), 403
    name = row["name"]
    if "name" in body:
        name = (body.get("name") or "").strip()
        if not name or len(name) > 80:
            return jsonify(error="an aircraft name is required (max 80 characters)"), 400
        if web.app_py.name_taken(con, name, drone_id):
            return jsonify(error="that name is already used by an aircraft or alias"), 409
    uid = row["unique_id"]
    if "unique_id" in body:
        uid = parse_unique_id(body.get("unique_id"))
        if uid is False:
            return jsonify(error="a unique ID is required (max 40 characters)"), 400
        if unique_id_taken(con, uid, drone_id):
            return jsonify(error="that ID is already used by another aircraft"), 409
    project_id = row["default_project_id"]
    if "default_project_id" in body:
        project_id = web.app_py.parse_project_id(body.get("default_project_id"))
        if project_id is False:
            return jsonify(error="no such project"), 400
        if project_id is not None and not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
            return jsonify(error="no such project"), 404
    status = row["status"]
    if "status" in body:
        status = parse_status(body.get("status"))
        if status is False:
            return jsonify(error="status must be Ready, Maintenance, Development or Discard"), 400
        try:
            technical_log.check_ready(con, drone_id, row["status"], status)
        except aircraft_shared.AircraftError as exc:
            return jsonify(error=str(exc)), exc.status
    try:
        manager_id = manager_fields(con, body, row)
    except DroneError as exc:
        return jsonify(error=str(exc)), exc.status
    current_user = clip_text(body.get("current_user"), 80) if "current_user" in body else row["current_user"]
    bought_on = clip_text(body.get("bought_on"), 20) if "bought_on" in body else row["bought_on"]
    inventory_project = clip_text(body.get("inventory_project"), 80) if "inventory_project" in body else row["inventory_project"]
    comments = clip_text(body.get("comments"), 400) if "comments" in body else row["comments"]
    model_3d = row["model_3d"]
    if "model_3d" in body:
        model_3d = body.get("model_3d") or None
        if model_3d not in (None, *DRONE_MODELS_3D):
            return jsonify(error="the 3D model must be quad, plane, custom or empty (guessed per flight)"), 400
        if model_3d == "custom" and not row["model_file"]:
            return jsonify(error="upload a 3D model first"), 400
    model_axes = row["model_axes"]
    if "model_axes" in body:
        model_axes = parse_model_axes(body.get("model_axes"))
        if model_axes is None or not row["model_file"]:
            return jsonify(error="choose two different axes for the nose and up of the uploaded model"), 400
    old_name = row["name"]
    try:
        if name.casefold() != (old_name or "").casefold():
            con.execute("DELETE FROM drone_aliases WHERE drone_id=? AND alias=?", (drone_id, name))
        con.execute(
            "UPDATE drones SET name=?, unique_id=?, default_project_id=?, manager_id=?, current_user=?,"
            " status=?, bought_on=?, inventory_project=?, comments=?, model_3d=?, model_axes=? WHERE id=?",
            (name, uid, project_id, manager_id, current_user, status, bought_on, inventory_project, comments,
             model_3d, model_axes, drone_id))
        if name.casefold() != (old_name or "").casefold() and old_name and not web.app_py.name_taken(con, old_name, drone_id):
            try:
                con.execute("INSERT INTO drone_aliases (drone_id, alias) VALUES (?,?)", (drone_id, old_name))
            except sqlite3.IntegrityError:
                pass
    except sqlite3.IntegrityError:
        con.rollback()
        return jsonify(error="that name or ID is already used by another aircraft"), 409
    technical_log.record_status(con, drone_id, row["status"], status)
    # Logs only need relinking when a name they are matched by changed (the name, its alias or the serial);
    # a manager, status or comment change touches no flight.
    renamed = name.casefold() != (old_name or "").casefold() or (uid or "") != (row["unique_id"] or "")
    if renamed:
        relink_all_aircraft(con)
    if "default_project_id" in body:
        web.app_py.seed_drone_period(con, drone_id, project_id, web.app_py.parse_loose_date(bought_on))
    if renamed or "default_project_id" in body:
        fill_drone_defaults(con, drone_id)
    con.commit()
    return jsonify(ok=True)


@routes.put("/api/admin/drones/<int:drone_id>/projects")
def admin_set_drone_projects(drone_id):
    """Replace this aircraft's project timeline. Empty until is the current project."""
    web.admin_required()
    body = request.get_json(silent=True) or {}
    periods = body.get("periods")
    if not isinstance(periods, list):
        return jsonify(error="send a list of periods"), 400
    con = web.conn()
    if not con.execute("SELECT 1 FROM drones WHERE id=?", (drone_id,)).fetchone():
        return jsonify(error="no such aircraft"), 404
    err = replace_drone_periods(con, drone_id, periods)
    if err:
        return jsonify(error=err), 400
    fill_drone_defaults(con, drone_id)
    con.commit()
    return jsonify(ok=True, projects=web.app_py.drone_periods(con, drone_id))


@routes.post("/api/admin/drones/import")
def admin_import_drones():
    """Create or update fleet aircraft from the organisation CSV (AC Nice Name, Serial Unique, …)."""
    web.admin_required()
    con = web.conn()
    created = updated = skipped = 0
    try:
        headers, rows = web.app_py.read_catalog_csv()
        def col(*names):
            return next((name.casefold() for name in names if name.casefold() in headers), None)
        name_k = col("AC Nice Name", "name")
        uid_k = col("Serial Unique", "unique_id", "serial")
        if not name_k or not uid_k:
            raise historical.RecordError("CSV needs columns AC Nice Name and Serial Unique.")
        mgr_k = col("Manager (Post Holder)", "manager")
        user_k = col("Current User", "current_user")
        status_k = col("Status")
        bought_k = col("Date Bought", "bought_on")
        proj_k = col("Project", "inventory_project")
        effective_k = col("project_effective_date", "Project Effective Date")
        cmt_k = col("Comments", "comments")
        seen = set()
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            for line, rec in rows:
                name, uid = rec[name_k], rec[uid_k]
                if not name or not uid:
                    raise historical.RecordError(f"Row {line}: aircraft name and serial are required.")
                if len(name) > 80 or len(uid) > 40:
                    raise historical.RecordError(f"Row {line}: name must be at most 80 characters and serial at most 40.")
                if uid.casefold() in seen:
                    raise historical.RecordError(f"Row {line}: duplicate aircraft serial '{uid}'.")
                seen.add(uid.casefold())
                existing = find_import_drone(con, name, uid)
                if unique_id_taken(con, uid, existing["id"] if existing else None):
                    raise historical.RecordError(f"Row {line}: serial '{uid}' is already used.")
                project_label = rec.get(proj_k) or ""
                proj_id, proj_label = match_inventory_project(con, project_label)
                if project_label and not proj_id:
                    raise historical.RecordError(f"Row {line}: unknown or ambiguous project '{project_label}'. Import projects first.")
                effective = rec.get(effective_k) or ""
                if effective and (web.app_py.parse_date_override(effective) is False or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", effective)):
                    raise historical.RecordError(f"Row {line}: project_effective_date must be YYYY-MM-DD.")
                if existing and proj_id and proj_id != existing["default_project_id"] and not effective:
                    raise historical.RecordError(f"Row {line}: changing the project requires project_effective_date (YYYY-MM-DD).")
                if effective and not proj_id:
                    raise historical.RecordError(f"Row {line}: project_effective_date requires a project.")
                status = parse_status(rec.get(status_k) if status_k else None)
                if status is False:
                    status = clip_text(rec.get(status_k), 40)
                fields = {
                    "name": unique_import_name(con, name, uid, existing["id"] if existing else None), "unique_id": uid,
                    "default_project_id": proj_id if proj_id else (existing["default_project_id"] if existing else None),
                    "inventory_project": proj_label if project_label else (existing["inventory_project"] if existing else None),
                }
                # the manager is a person: a name naming exactly one account; required for a new aircraft, and a
                # blank one keeps an existing aircraft's manager
                manager = (rec.get(mgr_k) or "").strip() if mgr_k else ""
                fields["manager_id"] = db.user_by_name(con, manager) if manager else (
                    existing["manager_id"] if existing else None)
                if manager and fields["manager_id"] is None:
                    raise historical.RecordError(f"Row {line}: manager '{manager}' is not exactly one registered person.")
                if not existing and fields["manager_id"] is None:
                    raise historical.RecordError(f"Row {line}: a new aircraft needs a Manager (Post Holder), a registered person.")
                for field, key, limit in (("current_user", user_k, 80),
                                          ("bought_on", bought_k, 20), ("comments", cmt_k, 400)):
                    fields[field] = clip_text(rec.get(key), limit) if key else (existing[field] if existing else None)
                fields["status"] = status if status_k else (existing["status"] if existing else None)
                if existing:
                    try:
                        technical_log.check_ready(con, existing["id"], existing["status"], fields["status"])
                    except aircraft_shared.AircraftError as exc:
                        raise historical.RecordError(f"Row {line}: {exc}") from None
                    apply_drone_fields(con, existing["id"], fields, existing["name"])
                    technical_log.record_status(con, existing["id"], existing["status"], fields["status"])
                    drone_id = existing["id"]
                    updated += 1
                else:
                    cur = con.execute(
                        "INSERT INTO drones (name, unique_id, default_project_id, manager_id, current_user,"
                        " status, bought_on, inventory_project, comments, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (fields["name"], uid, fields["default_project_id"], fields["manager_id"],
                         fields["current_user"], fields["status"], fields["bought_on"], fields["inventory_project"],
                         fields["comments"], web.now()))
                    drone_id = cur.lastrowid
                    created += 1
                if effective:
                    import_drone_project_period(con, drone_id, proj_id, effective)
                else:
                    web.app_py.seed_drone_period(con, drone_id, fields["default_project_id"], web.app_py.parse_loose_date(fields["bought_on"]))
            relink_all_aircraft(con)
            web.app_py.assign_open_flights(con)
        return jsonify(created=created, updated=updated, skipped=skipped, errors=[])
    except (historical.RecordError, csv.Error, sqlite3.IntegrityError) as exc:
        return jsonify(error=str(exc)), 400


@routes.get("/api/admin/drones/template")
def aircraft_csv_template():
    web.admin_required()
    return Response("AC Nice Name,Serial Unique,Manager (Post Holder),Project,project_effective_date\n"
                    "Example aircraft,EXAMPLE-001,Example person,Example project,2024-01-01\n", mimetype="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="aircraft.csv"'})


@routes.delete("/api/admin/drones/<int:drone_id>")
def admin_delete_drone(drone_id):
    """Delete an aircraft that never flew: no log, flight or paper record links to it (else 409: discard it, status
    Discard, which keeps it and its flights). A copy of it with its aliases, boards and projects is kept in
    deleted_records (Audit log), with who deleted it and when."""
    web.admin_required()
    con = web.conn()
    row = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if row is None:
        return jsonify(error="no such aircraft"), 404
    logs = con.execute("SELECT COUNT(DISTINCT log_id) FROM aircraft WHERE drone_id=?", (drone_id,)).fetchone()[0]
    records = con.execute("SELECT COUNT(*) FROM flight_records WHERE drone_id=?", (drone_id,)).fetchone()[0]
    entries = technical_log.kept_entries(con, drone_id)
    if logs or records or entries:
        return jsonify(error=f"{row['name']} has " + " and ".join(filter(None, (
            f"{entries} technical log entr{'ies' if entries != 1 else 'y'}" if entries else "",
            f"{logs} linked log{'s' * (logs != 1)}" if logs else "",
            f"{records} paper record{'s' * (records != 1)}" if records else ""))) +
            ": discard it instead (status Discard), which keeps it and its flights.", logs=logs, records=records), 409
    body = request.get_json(silent=True)
    reason = body.get("reason") if isinstance(body, dict) else None
    reason = (reason.strip()[:retention.REASON_MAX] if isinstance(reason, str) else "") or "Aircraft deleted (no flights)"
    rows = lambda table: [dict(r) for r in con.execute(f"SELECT * FROM {table} WHERE drone_id=? ORDER BY rowid",  # noqa: E731
                                                       (drone_id,))]
    snapshot = dict(drone=dict(row), aliases=rows("drone_aliases"), boards=rows("drone_boards"),
                    projects=rows("drone_projects"), technical_log=rows("technical_log"), parts=rows("drone_parts"),
                    part_order=rows("drone_part_order"),
                    configurations=rows("drone_configurations"),
                    documents=rows("drone_documents"))
    files = [r[0] for r in con.execute(
        "SELECT f.stored_path FROM technical_log_files f JOIN technical_log e ON e.id=f.entry_id WHERE e.drone_id=?",
        (drone_id,))] + [document["stored_path"] for document in snapshot["documents"]]
    if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operation_drones'").fetchone():
        snapshot["operations"] = rows("operation_drones")  # agenda module: the teams that fly it
    label = f"Aircraft {row['name']}" + (f" ({row['unique_id']})" if row["unique_id"] else "")
    with con:
        retention.record_deletion(con, "aircraft", drone_id, label, snapshot, reason, g.user, web.now())
        con.execute("DELETE FROM drones WHERE id=?", (drone_id,))
        drop_model_files(con, model_files(row), drone_id)
    aircraft_shared.drop_files(files)
    return jsonify(ok=True)


@routes.post("/api/admin/drone-aliases")
def admin_add_drone_alias():
    web.admin_required()
    body = request.get_json(silent=True) or {}
    alias = (body.get("alias") or "").strip()
    if not alias or len(alias) > 80:
        return jsonify(error="alias must be 1-80 characters"), 400
    try:
        drone_id = int(body.get("drone_id"))
    except (TypeError, ValueError):
        return jsonify(error="choose an aircraft"), 400
    con = web.conn()
    if not con.execute("SELECT 1 FROM drones WHERE id=?", (drone_id,)).fetchone():
        return jsonify(error="no such aircraft"), 404
    if web.app_py.is_default_log_name(alias):
        return jsonify(error=f"{alias} is an autopilot's default name, shared by every drone where it was never "
                             "changed; link the board ID of its logs instead (Shared names)."), 409
    if web.app_py.name_taken(con, alias, drone_id):
        return jsonify(error="that name is already used by an aircraft or alias"), 409
    try:
        con.execute("INSERT INTO drone_aliases (drone_id, alias) VALUES (?,?)", (drone_id, alias))
    except sqlite3.IntegrityError:
        return jsonify(error="that name is already used by an aircraft or alias"), 409
    web.app_py.remember_drone_log_identity(con, drone_id, alias)
    relink_all_aircraft(con)
    fill_drone_defaults(con, drone_id)
    con.commit()
    return jsonify(ok=True)


@routes.route("/api/admin/ambiguous-drone-names", methods=["POST", "DELETE"])
def admin_ambiguous_drone_name():
    web.session_required()
    web.admin_required()
    body = request.get_json(silent=True)
    name = body.get("name") if isinstance(body, dict) else None
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        return jsonify(error="name must be 1-80 characters"), 400
    name = name.strip()
    con = web.conn()
    if request.method == "POST":
        if con.execute("SELECT 1 FROM drones WHERE name=? OR unique_id=?", (name, name)).fetchone():
            return jsonify(error="A fleet name or serial cannot be marked ambiguous; use the generic logged name."), 409
        with con:
            con.execute("INSERT OR IGNORE INTO ambiguous_drone_names(name) VALUES(?)", (name,))
            con.execute("DELETE FROM drone_aliases WHERE alias=?", (name,))
            for row in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE TRIM(name)=? COLLATE NOCASE", (name,)):
                web.app_py.link_log_aircraft(con, row["log_id"], logged_name=name)
    else:
        if web.app_py.is_default_log_name(name):
            return jsonify(error=f"{name} is an autopilot's default name and stays shared; link the boards of its "
                                 "logs instead."), 409
        with con:
            con.execute("DELETE FROM ambiguous_drone_names WHERE name=?", (name,))
            for row in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE TRIM(name)=? COLLATE NOCASE", (name,)):
                web.app_py.link_log_aircraft(con, row["log_id"], logged_name=name)
    return jsonify(ok=True)


@routes.delete("/api/admin/drone-aliases")
def admin_delete_drone_alias():
    web.admin_required()
    alias = ((request.get_json(silent=True) or {}).get("alias") or "").strip()
    if not alias or len(alias) > 80:
        return jsonify(error="alias must be 1-80 characters"), 400
    con = web.conn()
    con.execute("DELETE FROM drone_aliases WHERE alias=?", (alias,))
    key = alias.casefold()
    affected = [(r["log_id"], r["name"]) for r in con.execute("SELECT DISTINCT log_id, name FROM aircraft")
                if key == (r["name"] or "").strip().casefold()
                or any(key == token.casefold() for token in web.app_py.identity_tokens(r["name"]))]
    for log_id, name in affected:
        web.app_py.link_log_aircraft(con, log_id, logged_name=name, remember_identity=False)
    con.commit()
    return jsonify(ok=True)


@routes.put("/api/admin/drone-boards")
def admin_link_drone_board():
    """Link an autopilot board ID to a fleet aircraft: every recording on that board follows it, now and in later
    uploads. Hand assignments of single recordings on the board are replaced; a clear name still wins."""
    web.admin_required()
    body = request.get_json(silent=True) or {}
    uid = (body.get("mcu_uid") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{2,128}", uid):
        return jsonify(error="send the board ID as hex"), 400
    con = web.conn()
    drone_id = body.get("drone_id")
    if not isinstance(drone_id, int) or not con.execute("SELECT 1 FROM drones WHERE id=?", (drone_id,)).fetchone():
        return jsonify(error="unknown aircraft"), 400
    con.execute("INSERT INTO drone_boards (mcu_uid, drone_id, source, created_at) VALUES (?,?,'manual',?)"
                " ON CONFLICT(mcu_uid) DO UPDATE SET drone_id=excluded.drone_id, source='manual'", (uid, drone_id, web.now()))
    con.execute("DELETE FROM log_aircraft_links WHERE (log_id, ac_id) IN"
                " (SELECT log_id, ac_id FROM aircraft WHERE mcu_uid=?)", (uid,))
    cache = {}
    for r in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE mcu_uid=?", (uid,)).fetchall():
        web.app_py.link_log_aircraft(con, r["log_id"], remember_identity=False, cache=cache)
    con.commit()
    return jsonify(ok=True)


@routes.delete("/api/admin/drone-boards")
@routes.post("/api/admin/drone-boards/allow")
def admin_drone_board():
    """Exclude an autopilot board ID from aircraft matching (DELETE), or let it be learned again (allow)."""
    web.admin_required()
    uid = ((request.get_json(silent=True) or {}).get("mcu_uid") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{2,128}", uid):
        return jsonify(error="send the board ID as hex"), 400
    con = web.conn()
    if request.method == "DELETE":
        con.execute("INSERT INTO drone_boards (mcu_uid, drone_id, source, created_at) VALUES (?,NULL,'manual',?)"
                    " ON CONFLICT(mcu_uid) DO UPDATE SET drone_id=NULL, source='manual'", (uid, web.now()))
    else:
        con.execute("DELETE FROM drone_boards WHERE mcu_uid=? AND drone_id IS NULL", (uid,))
    cache = {}
    for r in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE mcu_uid=?", (uid,)).fetchall():
        web.app_py.link_log_aircraft(con, r["log_id"], remember_identity=False, cache=cache)
    con.commit()
    return jsonify(ok=True)
