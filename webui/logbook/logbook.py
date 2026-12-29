"""Logbook: the logbook list and its bulk edits, logs without flights, and the detail pages' data (/api/detail).

app.py adds the routes (web.Routes).
"""
from datetime import datetime
import json
import re

from flask import abort, current_app, g, jsonify, request

from catalogs import categories
from catalogs import choices
from core import countries
from core import db
from logbook import flights
from fleet import ground_risk
from logbook import historical
from logbook import links
from catalogs import operators
from training import qualifications
from logbook import tags
import web
from accounts.accounts import sign_in_label, view_as_target
from core.config import env_bool

routes = web.Routes()


@routes.get("/")
@routes.get("/logbook")
def logbook_page():
    return web.send_page("logbook.html")


@routes.get("/people/<int:item_id>")
@routes.get("/aircraft/<int:item_id>")
@routes.get("/projects/<int:item_id>")
@routes.get("/locations/<int:item_id>")
def detail_page(item_id):
    return web.send_page("detail.html")


def flight_pic_id(con, flight_id, resolve):
    """The person who is PIC of a logged flight: set by hand, else matched from the name in the log (or the uploader)."""
    r = con.execute("SELECT f.pic_user_id, a.pic, l.uploaded_by FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                    " JOIN logs l ON l.id=a.log_id WHERE f.id=?", (flight_id,)).fetchone()
    if r is None:
        return None
    if r["pic_user_id"]:
        return r["pic_user_id"]
    person = resolve("pic", r["pic"], r["uploaded_by"])
    return person["id"] if person else None


@routes.put("/api/logbook/records")
def update_logbook_records():
    """Atomically edit mixed logbook sources, or hide/restore them without deleting data. An admin's API key may
    only set the operator, category and authorisation, for scripted bulk annotation."""
    body = request.get_json(silent=True)
    if not (g.via_key and g.user["is_admin"] and isinstance(body, dict)
            and set(body) <= {"record_keys", "operator_id", "category", "authorisation_id"}):
        web.session_required()
    if not isinstance(body, dict):
        return jsonify(error="Send a JSON object."), 400
    keys = body.get("record_keys")
    if not isinstance(keys, list) or not keys or len(keys) > 5000:
        return jsonify(error="Select between 1 and 5000 source records."), 400
    targets = set()
    for key in keys:
        if not isinstance(key, str) or not re.fullmatch(r"(log|paper):[1-9][0-9]{0,18}", key):
            return jsonify(error="Invalid record key."), 400
        kind, identity = key.split(":")
        if int(identity) > 2**63 - 1:
            return jsonify(error="Invalid record key."), 400
        targets.add((kind, int(identity)))
    changes = {k: body[k] for k in ("project_id", "pic_user_id", "pac_user_id", "gcs_user_id", "operator_id", "hidden",
                                    "verdict", "preflight", "tags_add", "tags_remove", "place_id") if k in body}
    if "category" in body or "authorisation_id" in body:
        changes["category"] = {k: body.get(k) for k in ("category", "authorisation_id")}
    if not changes:
        return jsonify(error="Choose fields to change."), 400
    if ("hidden" in changes or any(kind == "paper" for kind, _ in targets)) and not g.user["is_admin"]:
        return jsonify(error="Administrator access is required."), 403
    if "hidden" in changes and type(changes["hidden"]) is not bool:
        return jsonify(error="Hidden must be true or false."), 400
    if "preflight" in changes and type(changes["preflight"]) is not bool:
        return jsonify(error="Pre-flight inspection must be true or false."), 400
    if "verdict" in changes and changes["verdict"] not in ("flight", "ground", None):
        return jsonify(error="The classification must be flight, ground or null (automatic)."), 400
    if "verdict" in changes and any(kind == "paper" for kind, _ in targets):
        return jsonify(error="Paper records are always flights; only logged flights can be classified."), 400
    con = web.conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            try:  # tags: new names create tags; removed ones are ids (tags.py)
                if "tags_add" in changes:
                    changes["tags_add"] = tags.resolve(con, changes["tags_add"], g.user["id"], web.now())
                if "tags_remove" in changes:
                    changes["tags_remove"] = tags.known_ids(con, changes["tags_remove"])
            except tags.TagError as exc:
                raise historical.RecordError(str(exc), exc.status) from None
            tag_change = {"add": changes.pop("tags_add", ()), "remove": changes.pop("tags_remove", ())}
            for key in ("pic_user_id", "pac_user_id", "gcs_user_id"):
                if key not in changes:
                    continue
                uid = flights.parse_user_id(changes[key])
                if uid is False or (uid is not None and not 1 <= uid <= 2**63 - 1):
                    raise historical.RecordError("Choose an active person.")
                if uid is not None and not con.execute(
                        "SELECT 1 FROM users WHERE id=? AND is_active=1", (uid,)).fetchone():
                    raise historical.RecordError("Choose an active person.")
                changes[key] = uid
            if "project_id" in changes:
                pid = web.app_py.parse_project_id(changes["project_id"])
                if pid is False or (pid is not None and not 1 <= pid <= 2**63 - 1):
                    raise historical.RecordError("Choose an existing project.")
                if pid is not None and not web.app_py.live_project(con, pid):
                    raise historical.RecordError("Choose an existing project.")
                changes["project_id"] = pid
            if "place_id" in changes:  # null: from GPS, or without GPS the project's default location
                place_id = web.app_py.parse_place_id(con, changes["place_id"])
                if place_id is False or (place_id is not None and place_id not in
                                         {p["id"] for p in web.app_py.origin_places(con)}):
                    raise historical.RecordError("Choose an existing location.")
                changes["place_id"] = place_id
            if "operator_id" in changes:  # null: back to the operator of the project, place or our own
                changes["operator_id"] = operators.parse_id(con, changes["operator_id"])
                if changes["operator_id"] is False:
                    raise historical.RecordError("Choose an existing operator.")
            if "category" in changes:  # both empty: back to the category of the project, place or date
                try:
                    changes["category"] = categories.parse(con, changes["category"])
                except categories.CategoryError as exc:
                    raise historical.RecordError(str(exc)) from None
            # who may choose this operator or category (choices.py): the person editing and each entry's PIC
            choice = {}
            if "operator_id" in changes:
                choice["operator_id"] = changes["operator_id"]
            if "category" in changes:
                choice["category"], choice["authorisation_id"] = changes["category"]
            resolve = web.app_py.person_resolver(con) if choice else None

            def may_choose(pic_id):
                try:
                    choices.check(con, g.user, pic_id, **choice)
                except choices.ChoiceError as exc:
                    raise historical.RecordError(str(exc), exc.status) from None
            log_flights = set()
            for kind, identity in sorted(targets):
                if kind == "paper":
                    row = historical.visible(con, g.user, identity)
                    values = {key: row[key] for key in historical.FIELDS}
                    values.update({key: value for key, value in changes.items() if key not in ("hidden", "category", "preflight")})
                    if "preflight" in changes:
                        values["preflight"] = 1 if changes["preflight"] else None
                    if "category" in changes:
                        values["category"], values["authorisation_id"] = changes["category"]
                    if values["pic_user_id"] is None or values["project_id"] is None:
                        raise historical.RecordError("Paper records require a PIC and project; choose Keep or a person/project.")
                    if choice:
                        may_choose(values["pic_user_id"])
                    if any(key != "hidden" for key in changes):
                        historical.store(con, values, g.user["id"], web.now(), identity)
                    if tag_change["add"] or tag_change["remove"]:
                        tags.change(con, "flight_records", identity, **tag_change)
                    if "hidden" in changes:
                        con.execute("UPDATE flight_records SET hidden=? WHERE id=?", (int(changes["hidden"]), identity))
                else:
                    _, err = web.app_py.visible_editable_flight(con, identity)
                    if err:
                        raise historical.RecordError("No such editable flight.", 404 if err == "missing" else 403)
                    if choice:
                        may_choose(changes["pic_user_id"] if "pic_user_id" in changes else flight_pic_id(con, identity, resolve))
                    if "project_id" in changes:
                        msg, code = flights.apply_flight_project(con, identity, changes["project_id"])
                        if msg:
                            raise historical.RecordError(msg, code)
                    if any(key.endswith("_user_id") for key in changes):
                        msg, code = flights.apply_flight_crew(con, identity, changes)
                        if msg:
                            raise historical.RecordError(msg, code)
                    if "place_id" in changes:
                        con.execute("UPDATE flights SET track_origin_place_id=? WHERE id=?", (changes["place_id"], identity))
                    if "operator_id" in changes:
                        con.execute("UPDATE flights SET operator_id=? WHERE id=?", (changes["operator_id"], identity))
                        log_flights.add(identity)
                    if "category" in changes:
                        con.execute("UPDATE flights SET category=?, authorisation_id=? WHERE id=?",
                                    (*changes["category"], identity))
                        log_flights.add(identity)
                    if "hidden" in changes:
                        con.execute("UPDATE flights SET hidden=? WHERE id=?", (int(changes["hidden"]), identity))
                    if "verdict" in changes:
                        con.execute("UPDATE flights SET verdict_override=? WHERE id=?", (changes["verdict"], identity))
                    if tag_change["add"] or tag_change["remove"]:
                        tags.change(con, "flights", identity, **tag_change)
                    if "preflight" in changes:
                        if changes["preflight"]:  # an earlier confirmation keeps who confirmed it and when
                            con.execute("UPDATE flights SET preflight_by=?, preflight_at=? WHERE id=? AND preflight_at IS NULL",
                                        (g.user["id"], web.now(), identity))
                        else:
                            con.execute("UPDATE flights SET preflight_by=NULL, preflight_at=NULL, preflight_special=NULL"
                                        " WHERE id=?", (identity,))
            if log_flights:  # the paper records linked to an entry carry its operator and category too
                for record_id in linked_records(con, log_flights):
                    if "operator_id" in changes:
                        con.execute("UPDATE flight_records SET operator_id=? WHERE id=?", (changes["operator_id"], record_id))
                    if "category" in changes:
                        con.execute("UPDATE flight_records SET category=?, authorisation_id=? WHERE id=?",
                                    (*changes["category"], record_id))
            links.auto_link(con, web.now())
        return jsonify(ok=True, updated=len(targets))
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


def linked_records(con, flight_ids):
    """The paper records linked as the same flight as one of these, of the projects where this user may edit."""
    found = {k["record_id"] for k in links.resolved(con) if k["same"] and k["flight_id"] in flight_ids}
    return [record_id for record_id in sorted(found) if historical.can_edit(con, g.user, con.execute(
        "SELECT project_id FROM flight_records WHERE id=?", (record_id,)).fetchone()["project_id"])]


@routes.get("/api/logbook")
def logbook():
    """Visible telemetry flights and paper records (including daily totals), newest first."""
    hidden = request.args.get("hidden") == "1"
    if hidden:
        web.session_required()
        if not g.user["is_admin"]:
            abort(403)
    # ?unlinked=1: the filter Missing ▾ lists flights without a fleet aircraft also when the Logbook hides them
    hide_unlinked = env_bool("HIDE_UNLINKED_AIRCRAFT") and not (request.args.get("unlinked") == "1" and g.user["is_admin"])
    compact = request.args.get("compact") == "1"

    def rows():
        out = web.app_py.logbook_rows(hidden=hidden, hide_unlinked=hide_unlinked, copy=False)
        return [compact_logbook_row(row) for row in out] if compact else out

    response = web.app_py.logbook_response(web.app_py.logbook_key(hidden, hide_unlinked), ("body", compact), rows)
    response.headers["Cache-Control"] = "private, no-store"
    return response


LOGBOOK_OVERVIEW_KEYS = (
    "record_key", "source_type", "flight_id", "manual_id", "log_id", "flight_count",
    "record_kind", "reference", "takeoff_utc", "landing_utc", "duration_s",
    "distance_m", "from_takeoff_m", "max_from_takeoff_m", "aircraft", "aircraft_uid", "drone_id",
    "project_id", "project_name", "takeoff_place", "takeoff_place_short", "takeoff_place_id", "takeoff_lat", "takeoff_lon",
    "landing_place", "landing_place_short", "landing_place_id", "landing_lat", "landing_lon", "location_source",
    "pic", "pac", "gcs", "goal", "comment", "verdict", "verdict_auto", "verdict_override", "indoor", "optitrack", "external_positioning", "link_warning",
    "date_ok", "date_override", "date_estimated", "hidden", "can_edit_record", "can_edit_crew",
    "source_selection_reason",
    "can_edit_project", "can_edit_date", "linked_records", "conflicts", "possible_duplicates",
    "operator_id", "operator_name", "operator_registration", "operator_own", "operator_source", "operator_check",
    "category", "category_label", "category_source", "category_check", "pic_check", "authorisation_id", "authorisation_name",
    "preflight", "preflight_by", "preflight_at", "preflight_special", "tags", "tags_hidden", "unregistered",
)


def compact_logbook_row(row):
    """Fields used by the web overview, including full-result CSV and edit operations."""
    out = {key: row[key] for key in LOGBOOK_OVERVIEW_KEYS if key in row}
    simulation = row.get("simulation")
    if "simulation" in row:
        out["simulation"] = {"detected": simulation["detected"]} if simulation is not None else None
    for role in web.app_py.ROLES:
        person = row.get(role + "_user")
        out[role + "_user"] = ({key: person[key] for key in ("id", "display_name", "source") if key in person}
                               if person is not None else None)
    out["sources"] = [{key: source[key] for key in ("flight_id", "log_id", "log_type")}
                      for source in row["sources"]]
    return out


@routes.get("/api/logbook/files")
def logbook_files():
    """The current files (no earlier versions) of the flights (linked to the flight or to its log) and paper records
    this user may see, for the logbook's search and Files filter: {"flights": {flight id: [[name, category], ...]},
    "paper": {record id: [...]}, "categories": [...]}. Separate from /api/logbook, whose cache ignores attachments."""
    con = web.conn()
    where, params = web.app_py.flight_own_clause()
    flights, paper = {}, {}
    for r in con.execute(
            "SELECT DISTINCT f.id AS fid, a.id AS aid, a.filename, a.category FROM flights f"
            " JOIN aircraft ac ON ac.id=f.aircraft_id JOIN logs l ON l.id=ac.log_id"
            " JOIN attachment_links x ON (x.flight_id=f.id OR x.log_id=l.id) AND x.superseded_by IS NULL"
            f" JOIN attachments a ON a.id=x.attachment_id WHERE {where} ORDER BY f.id, a.filename", params):
        flights.setdefault(r["fid"], []).append([r["filename"], r["category"]])
    mine, mine_params = ("1=1", ()) if g.user["is_admin"] else (
        "r.project_id IN (SELECT project_id FROM project_members WHERE user_id=?)", (g.user["id"],))
    for r in con.execute(
            "SELECT DISTINCT r.id AS rid, a.id AS aid, a.filename, a.category FROM flight_records r"
            " JOIN attachment_links x ON x.record_id=r.id AND x.superseded_by IS NULL"
            f" JOIN attachments a ON a.id=x.attachment_id WHERE {mine} ORDER BY r.id, a.filename", mine_params):
        paper.setdefault(r["rid"], []).append([r["filename"], r["category"]])
    return jsonify(flights=flights, paper=paper, categories=current_app.config.get("ATTACHMENT_CATEGORIES", []))


# ---------------------------------------------------------------------------------------------------------------------
# Overview pages for one person, aircraft, project or location
# ---------------------------------------------------------------------------------------------------------------------
DETAIL_KINDS = ("people", "aircraft", "projects", "locations")


DETAIL_FLIGHT_KEYS = (
    "flight_id", "takeoff_utc", "landing_utc", "duration_s", "distance_m", "max_from_takeoff_m", "landed",
    "aircraft", "aircraft_uid", "drone_id", "project_id", "project_name", "takeoff_lat", "takeoff_lon",
    "takeoff_place", "takeoff_place_short", "takeoff_place_id", "landing_place", "landing_place_short", "landing_place_id",
    "indoor", "verdict", "date_ok", "date_override", "date_estimated",
    "pic", "pac", "gcs", "pic_user", "pac_user", "gcs_user", "goal", "comment", "simulation",
    "takeoff_voltage_v", "landing_voltage_v", "manual_id", "source_type", "flight_count", "record_kind",
    "operator_id", "operator_name", "operator_registration", "operator_own", "operator_source",
    "category", "category_label", "category_source", "category_check", "pic_check", "authorisation_id", "authorisation_name",
    "tags", "tags_hidden")


def my_project_ids(con, user_id):
    return {r["project_id"] for r in con.execute("SELECT project_id FROM project_members WHERE user_id=?", (user_id,))}


def flight_matches(kind, item_id, f):
    if kind == "people":
        return any((f.get(role + "_user") or {}).get("id") == item_id for role in web.app_py.ROLES)
    if kind == "aircraft":
        return f.get("drone_id") == item_id
    if kind == "projects":
        return f.get("project_id") == item_id
    return item_id in (f.get("takeoff_place_id"), f.get("landing_place_id"))


def detail_person(con, uid, admin, mine):
    u = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if u is None:
        return None
    projects = [dict(id=r["id"], name=r["name"], role=r["role"]) for r in con.execute(
        "SELECT p.id, p.name, m.role FROM project_members m JOIN projects p ON p.id = m.project_id"
        " WHERE m.user_id=? ORDER BY p.name", (uid,)) if admin or r["id"] in mine]
    default = con.execute("SELECT id, name FROM projects WHERE id=?", (u["default_project_id"],)).fetchone()
    aliases = [r["alias"] for r in con.execute(
        "SELECT alias FROM user_aliases WHERE user_id=? ORDER BY alias", (uid,))]
    names, seen_names = [], set()
    for extra in (u["display_name"], *aliases):
        if extra and extra.casefold() not in seen_names:
            names.append(extra)
            seen_names.add(extra.casefold())
    out = dict(id=uid, name=u["display_name"] or u["username"], username=u["username"],
               self=uid == g.user["id"], is_active=bool(u["is_active"]), projects=projects,
               sign_in="External crew" if u["is_external"] else None,
               default_project=dict(default) if default and (admin or default["id"] in mine) else None,
               aliases=aliases, names=names)
    if admin or uid == g.user["id"]:
        # how someone signs in and whether they are an administrator is for themselves and administrators only
        out.update(email=u["email"], created_at=u["created_at"], last_login=u["last_login"],
                   is_admin=bool(u["is_admin"]), provider=u["provider"] or "local",
                   has_sso=bool(u["subject"]),  # a TU Delft sign-in, also on an account made locally (as on People)
                   sign_in=sign_in_label(u), pending=(u["provider"] or "") == "log")
    if qualifications.can_see_quals(con, g.user, uid):
        out["qualifications"] = qualifications.current_payload(con, g.user, uid)
        out["names"] = names
    out["responsible_for"] = responsible_for(con, uid, admin, mine)
    out["can_view_as"] = view_as_target(con, g.get("real_user") or g.user, uid) is not None
    return out


def responsible_for(con, uid, admin, mine):
    """The drones uid is the responsible person (manager) of, as far as the viewer may see them: all for admins
    and for the person themself, otherwise those of the viewer's projects (default or timeline project)."""
    rows = con.execute("SELECT id, name, unique_id, status, default_project_id FROM drones WHERE manager_id=?"
                       " ORDER BY name COLLATE NOCASE", (uid,)).fetchall()
    out = []
    for d in rows:
        if not (admin or uid == g.user["id"]):
            pids = {r[0] for r in con.execute("SELECT project_id FROM drone_projects WHERE drone_id=?", (d["id"],))}
            if not ({d["default_project_id"], *pids} & mine):
                continue
        out.append(dict(id=d["id"], name=d["name"], unique_id=d["unique_id"], status=d["status"]))
    return out


def detail_aircraft(con, drone_id, admin, mine):
    d = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if d is None:
        return None
    out = web.app_py.drone_payload(con, d)
    out.pop("log_count")
    out.pop("record_count")
    if not admin:
        web.app_py.hide_other_projects(out, mine)
    out["logged_names"] = sorted({r["name"] for r in con.execute(
        "SELECT a.name, l.name AS log_name FROM aircraft a JOIN logs l ON l.id=a.log_id"
        " WHERE a.drone_id=? AND a.name IS NOT NULL", (drone_id,)) if not web.app_py.is_file_name(r["name"], r["log_name"])})
    out["ac_ids"] = [r["ac_id"] for r in con.execute(
        "SELECT DISTINCT ac_id FROM aircraft WHERE drone_id=? AND ac_id IS NOT NULL ORDER BY ac_id", (drone_id,))]
    out["can_edit"] = web.app_py.can_edit_drone_details(con, d)  # Edit aircraft on the aircraft page
    return out


def detail_project(con, pid):
    p = con.execute("SELECT * FROM projects WHERE id=?", (pid,)).fetchone()
    if p is None:
        return None
    members = [dict(id=m["user_id"], name=m["display_name"] or m["username"], role=m["role"]) for m in con.execute(
        "SELECT m.user_id, m.role, u.username, u.display_name FROM project_members m JOIN users u ON u.id = m.user_id"
        " WHERE m.project_id=? ORDER BY COALESCE(u.display_name, u.username)", (pid,))]
    drones = [dict(r) for r in con.execute(
        "SELECT DISTINCT d.id, d.name, d.unique_id, d.status FROM drones d"
        " LEFT JOIN drone_projects dp ON dp.drone_id = d.id"
        " WHERE d.default_project_id=? OR dp.project_id=? ORDER BY d.name", (pid, pid))]
    return dict(id=pid, name=p["name"], created_at=p["created_at"], description=p["description"],
                archived=p["archived_at"] is not None, archived_at=p["archived_at"], members=members, drones=drones,
                role=web.app_py.role_on(con, pid))


def detail_location(con, place_id, admin):
    """The location with what the Locations list shows of it (as /api/places), for its page's details and map."""
    r = con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone()
    if r is None:
        return None
    area = json.loads(r["flight_area"]) if r["flight_area"] else None
    return dict(id=place_id, name=r["name"], short_name=r["short_name"], indoor=bool(r["indoor"]), shape=json.loads(r["shape"]),
                country=r["country"], country_name=countries.COUNTRIES.get(r["country"]),
                operator_id=r["operator_id"], category=r["category"], authorisation_id=r["authorisation_id"],
                bookable=bool(r["bookable"]), max_height_m=r["max_height_m"], flight_area=area,
                flight_area_inside=ground_risk.assess(area, r["max_height_m"], json.loads(r["shape"]))["inside"],
                operations=bool(web.MODULES.extend("me").get("operations")),
                **web.MODULES.extend("place", con, r, admin))  # e.g. the agenda's booking settings


def detail_logs(con, kind, item_id, log_ids):
    """Visible log files behind the flights, plus the files directly tied to this item."""
    where, params = web.app_py.own_clause("l.")
    extra = {"people": "(l.uploaded_by = ? OR l.id IN (SELECT log_id FROM log_uploaders WHERE user_id = ?))",
             "projects": "l.project_id = ?",
             "aircraft": "l.id IN (SELECT log_id FROM aircraft WHERE drone_id = ?)"}.get(kind)
    ids = sorted(log_ids)
    cond = f"l.id IN ({','.join('?' * len(ids))})" if ids else "0"
    args = list(ids)
    if extra:
        cond = f"({cond} OR {extra})"
        args.extend([item_id] * extra.count("?"))
    rows = con.execute(
        "SELECT l.*, p.name AS project_name,"
        " (SELECT COALESCE(display_name, username) FROM users u WHERE u.id = l.uploaded_by) AS uploaded_by_name,"
        " (SELECT group_concat(COALESCE(u.display_name, u.username), ', ') FROM log_uploaders x"
        " JOIN users u ON u.id = x.user_id WHERE x.log_id = l.id) AS co_uploaders,"
        " (SELECT group_concat(DISTINCT COALESCE(d.name, a.name, '?')) FROM aircraft a"
        " LEFT JOIN drones d ON d.id = a.drone_id WHERE a.log_id = l.id) AS aircraft_names,"
        " (SELECT COUNT(*) FROM flights f JOIN aircraft a ON a.id = f.aircraft_id WHERE a.log_id = l.id) AS num_flights"
        f" FROM logs l LEFT JOIN projects p ON p.id = l.project_id WHERE ({where}) AND {cond}"
        " ORDER BY COALESCE(l.start_utc, l.uploaded_at) DESC", (*params, *args)).fetchall()
    keep = ("id", "name", "log_type", "status", "size_bytes", "uploaded_at", "uploaded_by_name", "co_uploaders", "project_id",
            "project_name", "start_utc", "duration_s", "date_ok", "date_override", "date_estimated", "has_log", "aircraft_names", "num_flights")
    out = [{k: d.get(k) for k in keep} for d in map(web.app_py.log_dict, rows)]
    log_tags = tags.of_logs(con, [d["id"] for d in out])  # Flight filters hide a log without flights by its tags
    for d in out:
        d["tags"], d["tags_hidden"] = log_tags.get(d["id"], ([], []))
    return out


@routes.get("/api/detail/<kind>/<int:item_id>")
def detail(kind, item_id):
    """Overview of one person, aircraft, project or location: its details, the flights and log files the
    current user may see (same rules as the logbook), from which the page builds the totals.

    Non-admins get 404 for items they have no access to: projects they are not in, and people, aircraft and
    locations that do not appear on any flight they can see (people sharing a project, aircraft whose default
    project they are in, and aircraft they are the responsible person of are also allowed)."""
    if kind not in DETAIL_KINDS:
        abort(404)
    con = web.conn()
    admin = bool(g.user["is_admin"])
    mine = my_project_ids(con, g.user["id"])
    if kind == "projects" and not admin and item_id not in mine:
        abort(404)
    item = {"people": lambda: detail_person(con, item_id, admin, mine),
            "aircraft": lambda: detail_aircraft(con, item_id, admin, mine),
            "projects": lambda: detail_project(con, item_id),
            "locations": lambda: detail_location(con, item_id, admin)}[kind]()
    if item is None:
        abort(404)
    flights = [f for f in web.app_py.logbook_rows(hide_unlinked=kind in ("people", "locations") and env_bool("HIDE_UNLINKED_AIRCRAFT"), copy=False)
               if flight_matches(kind, item_id, f)]
    log_ids = {s["log_id"] for f in flights for s in f["sources"]}
    logs = detail_logs(con, kind, item_id, log_ids)
    if not admin and not flights:
        allowed = (kind == "projects" and item_id in mine) or (
            kind == "people" and (item_id == g.user["id"] or my_project_ids(con, item_id) & mine))
        if kind == "aircraft":
            drone_pids = {p["project_id"] for p in item.get("projects") or []}
            if item.get("default_project_id"):
                drone_pids.add(item["default_project_id"])
            allowed = bool(drone_pids & mine) or bool(logs) or item.get("manager_id") == g.user["id"]
        if not allowed:
            abort(404)
    out = []
    for f in flights:
        d = {k: f.get(k) for k in DETAIL_FLIGHT_KEYS}
        d["log_ids"] = sorted({s["log_id"] for s in f["sources"]})
        out.append(d)
    return jsonify(kind=kind, item=item, flights=out, logs=logs, all=admin)


@routes.get("/api/logbook/logs-without-flights")
def logs_without_flights():
    """Parsed logs that produced no flight, for "Logs without flights" in the Logbook's flight filters: the logs this
    user may see on the Logs page (and ?project=), parsed without error, with no flight. Optional from/to (YYYY-MM-DD,
    on the log's date: the set date, else its start when that clock is plausible), unknown_dates=0 to leave out logs
    without a usable date, and q (in the log name, aircraft names or project name)."""
    dates = {}
    for key in ("from", "to"):
        value = request.args.get(key, "")
        if value:
            try:
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                    raise ValueError
                datetime.strptime(value, "%Y-%m-%d")
            except ValueError:
                return jsonify(error=f"Invalid {key} date; use YYYY-MM-DD."), 400
        dates[key] = value
    unknown_dates = request.args.get("unknown_dates") != "0"
    search = request.args.get("q", "").strip().lower()
    where, params = web.app_py.list_clause("l.")
    con = web.conn()
    rows = con.execute(
        "SELECT l.*, p.name AS project_name,"
        " (SELECT COALESCE(u.display_name, u.username) FROM users u WHERE u.id = l.uploaded_by) AS uploaded_by_name,"
        " (SELECT group_concat(DISTINCT COALESCE(d.name, a.name, '?')) FROM aircraft a"
        "  LEFT JOIN drones d ON d.id = a.drone_id WHERE a.log_id = l.id) AS aircraft_names"
        " FROM logs l LEFT JOIN projects p ON p.id = l.project_id WHERE (" + where + ") AND l.status='done'"
        " AND NOT EXISTS (SELECT 1 FROM flights f JOIN aircraft a ON a.id = f.aircraft_id WHERE a.log_id = l.id)"
        " ORDER BY l.id DESC", params).fetchall()
    out = []
    for r in rows:
        d = web.app_py.log_dict(r)
        day = ((d.get("start_utc") or d.get("date_override") or "") if d["date_ok"] else "")[:10]
        if day:
            if (dates["from"] and day < dates["from"]) or (dates["to"] and day > dates["to"]):
                continue
        elif not unknown_dates:
            continue
        if search and search not in " ".join(str(d.get(k) or "") for k in ("name", "aircraft_names", "project_name")).lower():
            continue
        out.append({k: d.get(k) for k in (
            "id", "name", "log_type", "project_id", "project_name", "start_utc", "end_utc", "duration_s", "date_ok",
            "date_override", "date_estimated", "uploaded_at", "uploaded_by_name", "aircraft_names", "has_log",
            "size_bytes", "outdated", "parser_version")}
            | {"can_edit_date": web.app_py.can_set_log_date(con, r),
               "can_reparse": web.app_py.can_reparse_log(con, r), "can_edit_project": bool(g.user["is_admin"])})
    log_tags = tags.of_logs(con, [d["id"] for d in out])  # its upload tags (it has no flights): Flight filters hide it
    for d in out:
        d["tags"], d["tags_hidden"] = log_tags.get(d["id"], ([], []))
    return jsonify(logs=out)
