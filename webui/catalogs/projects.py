"""Projects: the Projects page, project members and their roles, managers, track origins and the CSV import.

app.py adds the routes (web.Routes).
"""
import csv
import sqlite3

from flask import Response, abort, g, jsonify, request, send_from_directory

from catalogs import categories
from core import db
from logbook import historical
from catalogs import operators
from training import qualifications
import web

routes = web.Routes()


@routes.get("/projects")
def projects_page():
    return send_from_directory(web.PAGES_DIR, "projects.html")


ACCESS_ROLES = {"view": "See logs", "add": "Add logs", "edit": "See, add and edit", "full": "See, add, edit and delete",
                "manager": "Full, plus members and aircraft requests"}


DESCRIPTION_MAX = 300  # a line or two: what the project is, e.g. for projects without flights


def about(row):
    """A project's description and whether it is archived (archived_at: when). Archived projects keep their flights,
    logs and members but are left out of the project pickers; modules (e.g. GitHub teams) can read the flag too."""
    return {"description": row["description"], "archived": row["archived_at"] is not None,
            "archived_at": row["archived_at"]}


def project_log_summary(con, project_id):
    """The number of logs of a project and its newest log time (start, else upload time; None without logs)."""
    r = con.execute("SELECT COUNT(*) AS n, MAX(COALESCE(start_utc, uploaded_at)) AS last FROM logs WHERE project_id=?",
                    (project_id,)).fetchone()
    return r["n"], r["last"]


@routes.get("/api/projects")
def list_projects():
    """Projects this user can open. Admins get every project."""
    con = web.conn()
    if g.user["is_admin"]:
        rows = con.execute("SELECT id, name, description, archived_at, operator_id, category, authorisation_id,"
                           " track_origin_place_id, 'full' AS role"
                           " FROM projects"
                           " ORDER BY name").fetchall()
    else:
        rows = con.execute(
            "SELECT p.id, p.name, p.description, p.archived_at, p.operator_id, p.category, p.authorisation_id,"
            " p.track_origin_place_id, m.role"
            " FROM projects p"
            " JOIN project_members m ON m.project_id = p.id"
            " WHERE m.user_id=? ORDER BY p.name", (g.user["id"],)).fetchall()
    out = []
    for r in rows:
        n, last_log = project_log_summary(con, r["id"])
        members = [dict(user_id=m["user_id"], username=m["username"],
                        display_name=m["display_name"] or m["username"], role=m["role"])
                   for m in con.execute(
                       "SELECT m.user_id, m.role, u.username, u.display_name FROM project_members m"
                       " JOIN users u ON u.id = m.user_id WHERE m.project_id=? ORDER BY u.username", (r["id"],))]
        out.append({"id": r["id"], "name": r["name"], **about(r), "role": r["role"], "log_count": n,
                    "last_log_utc": last_log,
                    "can_add": r["role"] in web.app_py.ADD_ROLES,
                    "can_edit": r["role"] in web.app_py.EDIT_ROLES or bool(g.user["is_admin"]), "can_delete": r["role"] in web.app_py.FULL_ROLES or bool(g.user["is_admin"]),
                    "can_manage": bool(g.user["is_admin"]) or r["role"] == "manager", "members": members,
                    # the operator and category its flights fall under (shown on the Projects page)
                    "operator_id": r["operator_id"], "category": r["category"],
                    "authorisation_id": r["authorisation_id"],
                    # where its tracks without GPS (local position only) start on the map
                    "track_origin_place_id": r["track_origin_place_id"],
                    "track_origin_name": place_name(con, r["track_origin_place_id"])})
    return jsonify(out)


@routes.post("/api/admin/projects")
def admin_add_project():
    web.admin_required()
    name = ((request.get_json(silent=True) or {}).get("name") or "").strip()
    if not name or len(name) > 80:
        return jsonify(error="a project name is required (max 80 characters)"), 400
    con = web.conn()
    try:
        cur = con.execute("INSERT INTO projects (name, created_at) VALUES (?,?)", (name, web.now()))
        con.commit()
    except sqlite3.IntegrityError:
        return jsonify(error="a project with that name already exists"), 409
    return jsonify(id=cur.lastrowid)


@routes.get("/api/admin/projects/template")
def project_csv_template():
    web.admin_required()
    return Response("project,person,role\nExample project,Example Pilot,add\n", mimetype="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="projects.csv"'})


@routes.post("/api/admin/projects/import")
def admin_import_projects():
    web.admin_required()
    con = web.conn()
    try:
        headers, rows = web.app_py.read_catalog_csv()
        if "project" not in headers or "person" not in headers or set(headers) - {"project", "person", "role"}:
            raise historical.RecordError("CSV columns must be project,person,role (role is optional).")
        names = qualifications.crew_keys(con)
        active = {r["id"] for r in con.execute("SELECT id FROM users WHERE is_active=1")}
        external = {r["id"] for r in con.execute("SELECT id FROM users WHERE is_external=1")}
        projects = {}
        for line, row in rows:
            name, person = row["project"], row["person"]
            if not name or len(name) > 80:
                raise historical.RecordError(f"Row {line}: project name is required (max 80 characters).")
            project = projects.setdefault(name.casefold(), {"name": name, "members": {}})
            role = row.get("role") or "add"
            if role not in ACCESS_ROLES:
                raise historical.RecordError(f"Row {line}: role must be view, add, full or manager.")
            if not person:
                if row.get("role"):
                    raise historical.RecordError(f"Row {line}: a role needs a person.")
                continue
            uid = names.get(person.casefold())
            if uid is None or uid not in active:
                raise historical.RecordError(f"Row {line}: unknown or ambiguous person '{person}'. Use a unique display name or alias.")
            if uid in external:
                raise historical.RecordError(f"Row {line}: '{person}' is external and cannot be a project member.")
            if uid in project["members"] and project["members"][uid] != role:
                raise historical.RecordError(f"Row {line}: conflicting roles for '{person}'.")
            project["members"][uid] = role
        created = updated = 0
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            for project in projects.values():
                existing = con.execute("SELECT id FROM projects WHERE name=?", (project["name"],)).fetchone()
                if existing:
                    pid = existing["id"]
                    updated += 1
                else:
                    pid = con.execute("INSERT INTO projects(name,created_at) VALUES(?,?)",
                                      (project["name"], web.now())).lastrowid
                    created += 1
                con.execute("DELETE FROM project_members WHERE project_id=?", (pid,))
                con.executemany("INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,?)",
                                [(pid, uid, role) for uid, role in project["members"].items()])
        return jsonify(created=created, updated=updated)
    except (historical.RecordError, csv.Error) as exc:
        return jsonify(error=str(exc)), 400


@routes.put("/api/admin/projects/<int:project_id>")
def admin_update_project(project_id):
    """Rename a project, set its description (empty = none) or archive it (archived: true/false), or set the operator its flights are flown under (operator_id; null = none), their
    default category (category and/or authorisation_id; both empty = none) or the location where its tracks without
    GPS start on the map (track_origin_place_id; null = none)."""
    web.admin_required()
    body = request.get_json(silent=True) or {}
    con = web.conn()
    row = con.execute("SELECT name FROM projects WHERE id=?", (project_id,)).fetchone()
    if row is None:
        return jsonify(error="no such project"), 404
    name = (body["name"] if "name" in body else row["name"]) or ""
    name = name.strip() if isinstance(name, str) else ""
    if not name or len(name) > 80:
        return jsonify(error="a project name is required (max 80 characters)"), 400
    operator_id = None
    if "operator_id" in body:
        operator_id = operators.parse_id(con, body["operator_id"])
        if operator_id is False:
            return jsonify(error="no such operator"), 400
    if "track_origin_place_id" in body:
        origin = web.app_py.parse_place_id(con, body["track_origin_place_id"])
        if origin is False:
            return jsonify(error="no such location"), 400
    if "description" in body:
        description = body["description"]
        if description is not None and not isinstance(description, str):
            return jsonify(error="the description must be text"), 400
        description = (description or "").strip() or None
        if description and len(description) > DESCRIPTION_MAX:
            return jsonify(error=f"keep the description short (max {DESCRIPTION_MAX} characters)"), 400
    if "archived" in body and not isinstance(body["archived"], bool):
        return jsonify(error="archived must be true or false"), 400
    if "category" in body or "authorisation_id" in body:
        try:
            category = categories.parse(con, body)
        except categories.CategoryError as exc:
            return jsonify(error=str(exc)), exc.status
    try:
        if name != row["name"]:
            con.execute("UPDATE projects SET name=? WHERE id=?", (name, project_id))
        if "description" in body:
            con.execute("UPDATE projects SET description=? WHERE id=?", (description, project_id))
        if "archived" in body:  # keeps the first archive time while it stays archived
            con.execute("UPDATE projects SET archived_at=CASE WHEN ? THEN COALESCE(archived_at, ?) END WHERE id=?",
                        (body["archived"], web.now(), project_id))
        if "operator_id" in body:
            con.execute("UPDATE projects SET operator_id=? WHERE id=?", (operator_id, project_id))
        if "category" in body or "authorisation_id" in body:
            con.execute("UPDATE projects SET category=?, authorisation_id=? WHERE id=?", (*category, project_id))
        if "track_origin_place_id" in body:
            con.execute("UPDATE projects SET track_origin_place_id=? WHERE id=?", (origin, project_id))
        con.commit()
    except sqlite3.IntegrityError:
        con.rollback()
        return jsonify(error="a project with that name already exists"), 409
    return jsonify(ok=True)


@routes.delete("/api/admin/projects/<int:project_id>")
def admin_delete_project(project_id):
    web.admin_required()
    con = web.conn()
    if not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        return jsonify(error="no such project"), 404
    if con.execute("SELECT 1 FROM flight_records WHERE project_id=?", (project_id,)).fetchone():
        return jsonify(error="This project has historical records. Reassign or remove those records first."), 409
    con.execute("UPDATE logs SET project_id=NULL WHERE project_id=?", (project_id,))
    con.execute("UPDATE flights SET project_id=NULL WHERE project_id=?", (project_id,))
    con.execute("UPDATE drones SET default_project_id=NULL WHERE default_project_id=?", (project_id,))
    con.execute("UPDATE users SET default_project_id=NULL WHERE default_project_id=?", (project_id,))
    con.execute("DELETE FROM drone_projects WHERE project_id=?", (project_id,))
    con.execute("DELETE FROM drone_requests WHERE project_id=?", (project_id,))
    con.execute("DELETE FROM project_members WHERE project_id=?", (project_id,))
    con.execute("DELETE FROM projects WHERE id=?", (project_id,))
    con.commit()
    return jsonify(ok=True)


@routes.get("/api/admin/projects")
def admin_project_detail():
    web.admin_required()
    con = web.conn()
    projects = []
    for p in con.execute("SELECT * FROM projects ORDER BY name"):
        members = [dict(user_id=m["user_id"], username=m["username"], display_name=m["display_name"] or m["username"],
                        role=m["role"]) for m in con.execute(
            "SELECT m.user_id, m.role, u.username, u.display_name FROM project_members m"
            " JOIN users u ON u.id = m.user_id WHERE m.project_id=? ORDER BY u.username", (p["id"],))]
        n, last_log = project_log_summary(con, p["id"])
        projects.append({"id": p["id"], "name": p["name"], **about(p), "log_count": n, "last_log_utc": last_log, "members": members,
                         "operator_id": p["operator_id"], "category": p["category"],
                         "authorisation_id": p["authorisation_id"], "track_origin_place_id": p["track_origin_place_id"],
                         "track_origin_name": place_name(con, p["track_origin_place_id"])})
    # the locations a project's tracks without GPS can start from (Edit project)
    places = [dict(r) for r in con.execute("SELECT id, name, indoor FROM places ORDER BY name COLLATE NOCASE")]
    return jsonify(projects=projects, roles=ACCESS_ROLES, places=places)


@routes.route("/api/projects/<int:project_id>/track-origin", methods=["GET", "PUT"])
def project_track_origin(project_id):
    """The location where the project's tracks without GPS start on the map, for its managers (and admins): GET
    {place_id, places} (the locations they may choose: those they may see), PUT {"place_id": id or null}."""
    con = web.conn()
    row = con.execute("SELECT track_origin_place_id FROM projects WHERE id=?", (project_id,)).fetchone()
    if row is None:
        abort(404)
    if not web.app_py.manages_project(con, project_id):
        abort(403)
    current = row["track_origin_place_id"]
    if request.method in ("GET", "HEAD"):  # HEAD runs the view like GET: it reads
        return jsonify(place_id=current, places=web.app_py.origin_places(con, current))
    web.session_required()
    place_id = web.app_py.parse_place_id(con, (request.get_json(silent=True) or {}).get("place_id"))
    if place_id is False or (place_id is not None and place_id not in {p["id"] for p in web.app_py.origin_places(con, current)}):
        return jsonify(error="no such location"), 400
    con.execute("UPDATE projects SET track_origin_place_id=? WHERE id=?", (place_id, project_id))
    con.commit()
    return jsonify(ok=True)


@routes.put("/api/admin/projects/<int:project_id>/members")
@routes.put("/api/projects/<int:project_id>/members")
def admin_set_member(project_id):
    """Add, change or remove (empty role) a member. A project manager may give view, add or full; only admins appoint
    managers or change a manager's access (also a manager's own)."""
    body = request.get_json(silent=True) or {}
    role = body.get("role")
    try:
        user_id = int(body.get("user_id"))
    except (TypeError, ValueError):
        return jsonify(error="choose a user"), 400
    con = web.conn()
    if not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        return jsonify(error="no such project"), 404
    if not web.app_py.manages_project(con, project_id):
        abort(403)
    if not g.user["is_admin"]:
        current = con.execute("SELECT role FROM project_members WHERE project_id=? AND user_id=?",
                              (project_id, user_id)).fetchone()
        if (current and current["role"] == "manager") or role == "manager":
            return jsonify(error="only administrators appoint or change project managers"), 403
    member = con.execute("SELECT is_external FROM users WHERE id=? AND is_active=1", (user_id,)).fetchone()
    if member is None:
        return jsonify(error="no such user"), 404
    if member["is_external"] and role in ACCESS_ROLES:
        return jsonify(error="external people cannot be project members"), 400
    if role in ACCESS_ROLES:
        con.execute("INSERT INTO project_members (project_id, user_id, role) VALUES (?,?,?)"
                    " ON CONFLICT(project_id, user_id) DO UPDATE SET role=excluded.role",
                    (project_id, user_id, role))
    elif role in (None, ""):
        con.execute("DELETE FROM project_members WHERE project_id=? AND user_id=?", (project_id, user_id))
    else:
        return jsonify(error="choose an access level"), 400
    con.commit()
    return jsonify(ok=True)


def place_name(con, place_id):
    row = con.execute("SELECT name FROM places WHERE id=?", (place_id,)).fetchone() if place_id is not None else None
    return row["name"] if row else None
