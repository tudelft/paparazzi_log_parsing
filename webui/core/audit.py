"""Audit log (Directory ▾ → Audit log, administrators): one place for what administrators changed.

Every successful change made with administrator rights is recorded in admin_audit, without code in each action: the
request is recorded when it called admin_required (also in modules), or is one of the actions that give
administrators more (ADMIN_POWER), or was made while an administrator was viewing as someone. A row keeps who (and
whom they viewed as), when, the action, the fields sent (passwords, keys and tokens left out) and, for aircraft,
projects, people, locations, operators and authorisations, the values before and after. The page also reads in the
other records of admin work, so it is the one list: deleted logs, paper records and aircraft (deleted_records, with
their reason and copy) and the qualification audit (qualifications.audit). admin_audit cannot be changed or emptied.
"""
import json
import re

from flask import g, request

MUTATING = {"POST", "PUT", "PATCH", "DELETE"}
# Actions everyone may use where administrators may do more (their admin uses are recorded)
ADMIN_POWER = {"admin_update_drone", "admin_set_member", "update_logbook_records", "historical_record", "delete_log",
               "add_operator", "add_flight_plot", "update_flight_plot", "delete_flight_plot",
               "add_flight_plot_set", "update_flight_plot_set", "delete_flight_plot_set"}
# Recorded elsewhere with more detail (deleted_records: reason and copy), so not twice
ELSEWHERE = {"admin_delete_drone"}
SECRET = re.compile(r"pass|secret|token|hash|api_?key|^key$|private", re.I)
AREAS = ("aircraft", "people", "projects", "catalogs", "logs", "deletions", "qualifications", "modules", "other")
AREA_LABEL = {"aircraft": "Aircraft", "people": "People & roles", "projects": "Projects",
              "catalogs": "Places & catalogs", "logs": "Logs & flights", "deletions": "Deletions",
              "qualifications": "Qualifications", "modules": "Modules", "other": "Other"}
# Modules with their own area (Core.audit_area): module name -> label; app.py fills it once modules are loaded
MODULE_AREAS = {}
PERIOD_DAYS = {"30d": 30, "90d": 90, "year": 365, "all": None}
PAGE_MAX = 200
# view argument -> what it names; snapshot() reads it before and after the change
TARGETS = {"drone_id": "aircraft", "project_id": "project", "user_id": "person", "place_id": "location",
           "operator_id": "operator", "authorisation_id": "authorisation"}
USER_HIDDEN = {"password_hash", "session_key", "last_login", "last_used", "home_cards", "saml_attributes",
               "saml_attributes_at"}


def _plain(value):
    if isinstance(value, (bytes, bytearray, memoryview)):
        return f"<{len(value)} bytes>"
    return value


def redact(value):
    """The request's fields without secrets (passwords, keys, tokens), long texts shortened."""
    if isinstance(value, dict):
        return {k: ("•••" if SECRET.search(str(k)) else redact(v)) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v) for v in value[:200]]
    if isinstance(value, str) and len(value) > 2000:
        return value[:2000] + "…"
    return value


def _table_exists(con, name):
    return con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def snapshot(con, kind, key):
    """What the audit compares for a target (None when it does not exist): its row, plus what belongs to it."""
    one = lambda sql: con.execute(sql, (key,)).fetchone()  # noqa: E731
    if kind == "aircraft":
        row = one("SELECT * FROM drones WHERE id=?")
        if row is None:
            return None
        out = {k: _plain(row[k]) for k in row.keys()}
        out["aliases"] = sorted(r[0] for r in con.execute("SELECT alias FROM drone_aliases WHERE drone_id=?", (key,)))
        out["boards"] = sorted(r[0] for r in con.execute("SELECT mcu_uid FROM drone_boards WHERE drone_id=?", (key,)))
        out["project periods"] = [
            f"{r['name']} {r['start_date'] or '…'}–{r['end_date'] or '…'}" for r in con.execute(
                "SELECT p.name, dp.start_date, dp.end_date FROM drone_projects dp JOIN projects p ON p.id=dp.project_id"
                " WHERE dp.drone_id=? ORDER BY dp.start_date", (key,))]
        return out
    if kind == "project":
        row = one("SELECT * FROM projects WHERE id=?")
        if row is None:
            return None
        out = {k: _plain(row[k]) for k in row.keys()}
        out["members"] = {r["name"]: r["role"] for r in con.execute(
            "SELECT COALESCE(u.display_name,u.username) AS name, m.role FROM project_members m"
            " JOIN users u ON u.id=m.user_id WHERE m.project_id=? ORDER BY name", (key,))}
        return out
    if kind == "person":
        row = one("SELECT * FROM users WHERE id=?")
        if row is None:
            return None
        out = {k: _plain(row[k]) for k in row.keys() if k not in USER_HIDDEN}
        out["has password"] = bool(row["password_hash"])
        if _table_exists(con, "module_scopes"):
            out["admin roles"] = sorted(r[0] for r in con.execute("SELECT scope FROM module_scopes WHERE user_id=?",
                                                                  (key,)))
        out["projects"] = {r["name"]: r["role"] for r in con.execute(
            "SELECT p.name, m.role FROM project_members m JOIN projects p ON p.id=m.project_id WHERE m.user_id=?"
            " ORDER BY p.name", (key,))}
        return out
    table = {"location": "places", "operator": "operators", "authorisation": "authorisations"}.get(kind)
    row = one(f"SELECT * FROM {table} WHERE id=?") if table else None
    return None if row is None else {k: _plain(row[k]) for k in row.keys()}


def label_of(kind, snap):
    if not snap:
        return None
    if kind == "person":
        return snap.get("display_name") or snap.get("username")
    return snap.get("name")


def diff(before, after):
    """{field: [before, after]} of what changed; a target that appeared or went away is one entry."""
    if before is None and after is None:
        return {}
    if before is None or after is None:
        return {"": [before is not None and "existed" or None, after is not None and "exists" or None]}
    out = {}
    for k in sorted(set(before) | set(after)):
        a, b = before.get(k), after.get(k)
        if a == b:
            continue
        if isinstance(a, dict) and isinstance(b, dict):  # members, projects: only the names that changed
            for name in sorted(set(a) | set(b)):
                if a.get(name) != b.get(name):
                    out[f"{k}: {name}"] = [a.get(name), b.get(name)]
        else:
            out[k] = [a, b]
    return out


def areas():
    """(key, label) of the filter areas: the base's, each module's own, then Modules and Other."""
    base = [(k, AREA_LABEL[k]) for k in AREAS if k not in ("modules", "other")]
    return base + sorted(MODULE_AREAS.items(), key=lambda kv: kv[1].casefold()) + \
        [("modules", AREA_LABEL["modules"]), ("other", AREA_LABEL["other"])]


def area_of(endpoint, path, method):
    module = endpoint.split(".", 1)[0] if endpoint and "." in endpoint else None
    if module in MODULE_AREAS:
        return module
    p = path.lower()
    if method == "DELETE" and re.search(r"/(drones|projects|users|places|logs|historical)/\d+$", p):
        return "deletions"
    if "drone" in p or "/aircraft" in p:
        return "aircraft"
    if "/projects" in p:
        return "projects"
    if re.search(r"/(users|people|aliases|module-scopes|keys)\b", p):
        return "people"
    if re.search(r"/(places|operators|authorisations|categories|tags|uas-zones|locations)\b", p):
        return "catalogs"
    if re.search(r"/(logs|logbook|flights|historical|flight-plots|reparse|date-suggestions|attachments)", p):
        return "logs"
    if re.search(r"/(qualification|training)", p):
        return "qualifications"
    return "modules" if endpoint and "." in endpoint or "/api/m/" in p else "other"


def _fields():
    body = request.get_json(silent=True) if request.is_json else None
    if body is None and (request.form or request.files):
        body = {**request.form.to_dict(), **{k: f"file {f.filename}" for k, f in request.files.items()}}
    if body is None and request.args:
        body = request.args.to_dict()
    return redact(body) if body not in (None, {}, []) else None


def _target():
    args = request.view_args or {}
    for arg, kind in TARGETS.items():
        if isinstance(args.get(arg), int):
            return kind, args[arg]
    return None, None


def register(app, conn, now):
    """Hooks that record admin changes; registered after the sign-in hook (g.user is known)."""
    @app.before_request
    def audit_before():
        g.audit_admin = False
        g.audit_before = None
        user = getattr(g, "user", None)
        if request.method in MUTATING and user is not None and (user["is_admin"] or getattr(g, "real_user", None)):
            kind, key = _target()
            if kind:
                g.audit_before = (kind, key, snapshot(conn(), kind, key))

    @app.after_request
    def audit_after(response):
        try:
            if 200 <= response.status_code < 300 and wanted():
                record_request(conn(), response, now)
        except Exception:  # noqa: BLE001 - never fail the change itself because its audit could not be written
            app.logger.exception("audit log: could not record %s %s", request.method, request.path)
        return response


def wanted():
    """Is this request one the audit records?"""
    if request.method not in MUTATING or getattr(g, "user", None) is None or request.endpoint in ELSEWHERE \
            or getattr(g, "audit_recorded", False):  # the module wrote its own row (Core.audited)
        return False
    if getattr(g, "real_user", None) is not None:
        return True
    return bool(getattr(g, "audit_admin", False)) or (request.endpoint in ADMIN_POWER and g.user["is_admin"])


def record_request(con, response, now):
    kind, key, before = getattr(g, "audit_before", None) or (None, None, None)
    if kind is None:
        kind, key = _target()
    after = snapshot(con, kind, key) if kind else None
    if kind is None and response.is_json:  # a new target: its id comes back in the answer
        answer = response.get_json(silent=True)
        if isinstance(answer, dict) and isinstance(answer.get("id"), int):
            kind = {"aircraft": "aircraft", "projects": "project", "people": "person", "catalogs": None}.get(
                area_of(request.endpoint, request.path, request.method))
            if kind:
                key = answer["id"]
                after = snapshot(con, kind, key)
    changes = diff(before, after) if kind else {}
    actor = getattr(g, "real_user", None) or g.user
    as_user = g.user if getattr(g, "real_user", None) is not None else None
    with con:
        con.execute(
            "INSERT INTO admin_audit(at, actor_id, actor_name, as_user_id, as_user_name, method, path, endpoint, area,"
            " target_kind, target_id, target_label, fields_json, changes_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (now(), actor["id"], actor["display_name"] or actor["username"],
             as_user["id"] if as_user is not None else None,
             (as_user["display_name"] or as_user["username"]) if as_user is not None else None,
             request.method, request.path[:300], request.endpoint, area_of(request.endpoint, request.path,
                                                                            request.method),
             kind, key, label_of(kind, after or before), json.dumps(_fields(), default=str),
             json.dumps(changes, default=str) if changes else None))


ACTION_WORDS = {"POST": "Added", "PUT": "Changed", "PATCH": "Changed", "DELETE": "Removed"}


def action_text(endpoint, method):
    """A short name of what was done, from the action's name: admin_set_member → Set member."""
    name = (endpoint or "").rsplit(".", 1)[-1]
    name = re.sub(r"^(admin_|api_)", "", name).replace("_", " ").strip()
    name = re.sub(r"\bdrones?\b", "aircraft", name)  # the site says aircraft
    return (name[:1].upper() + name[1:]) if name else ACTION_WORDS.get(method, method)


def entries(con, area="", person=None, query="", period="90d", stamp_now=None, offset=0, limit=50, module_rows=None):
    """The audit page's list: admin changes, deletions and qualification events, and the modules' own rows
    (module_rows(since, person)), newest first."""
    import datetime
    rows = []
    since = None
    days = PERIOD_DAYS.get(period, 90)
    if days is not None:
        base = datetime.datetime.fromisoformat((stamp_now or "").replace("Z", "+00:00")) if stamp_now else \
            datetime.datetime.now(datetime.timezone.utc)
        since = (base - datetime.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    if area in ("", *AREAS, *MODULE_AREAS) and area != "qualifications":
        sql = "SELECT * FROM admin_audit WHERE 1=1"
        args = []
        if area and area != "deletions":
            sql += " AND area=?"
            args.append(area)
        elif area == "deletions":
            sql += " AND area='deletions'"
        if since:
            sql += " AND at>=?"
            args.append(since)
        if person:
            sql += " AND (actor_id=? OR as_user_id=? OR (target_kind='person' AND target_id=?))"
            args += [person, person, person]
        for r in con.execute(sql, args):
            rows.append(dict(source="change", seq=r["id"], at=r["at"], who=r["actor_name"], as_user=r["as_user_name"],
                             area=r["area"], action=action_text(r["endpoint"], r["method"]), method=r["method"],
                             target=r["target_label"], target_kind=r["target_kind"], target_id=r["target_id"],
                             fields=json.loads(r["fields_json"] or "null"),
                             changes=json.loads(r["changes_json"] or "null")))
    if area in ("", "deletions", "aircraft", "logs"):
        sql = "SELECT * FROM deleted_records WHERE 1=1"
        args = []
        if area == "aircraft":
            sql += " AND kind IN ('aircraft','technical_log')"
        elif area == "logs":
            sql += " AND kind IN ('log','paper')"
        if since:
            sql += " AND deleted_at>=?"
            args.append(since)
        if person:
            sql += " AND deleted_by=?"
            args.append(person)
        for r in con.execute(sql, args):
            rows.append(dict(source="deleted", seq=r["id"], at=r["deleted_at"], who=r["deleted_by_name"], as_user=None,
                             area="deletions", action={"log": "Deleted log", "paper": "Deleted paper record",
                                                       "aircraft": "Deleted aircraft",
                                                       "technical_log": "Deleted technical log entry"}.get(r["kind"], "Deleted"),
                             method="DELETE", target=r["label"], target_kind=r["kind"], target_id=r["record_id"],
                             reason=r["reason"], snapshot=json.loads(r["snapshot_json"])))
    if area in ("", "qualifications", "people"):
        sql = ("SELECT a.*, COALESCE(u.display_name,u.username) AS actor, COALESCE(s.display_name,s.username) AS subject"
               " FROM qualification_audit a LEFT JOIN users u ON u.id=a.actor_id LEFT JOIN users s ON s.id=a.subject_id"
               " WHERE 1=1")
        args = []
        if area == "people":
            sql += " AND a.action IN ('account_merged','sso_moved','sso_removed')"
        if since:
            sql += " AND a.created_at>=?"
            args.append(since)
        if person:
            sql += " AND (a.actor_id=? OR a.subject_id=?)"
            args += [person, person]
        for r in con.execute(sql, args):
            act = r["action"]
            rows.append(dict(source="qualification", seq=r["id"], at=r["created_at"], who=r["actor"] or "—", as_user=None,
                             area="people" if act in ("account_merged", "sso_moved", "sso_removed")
                             else "qualifications",
                             action=act.replace("_", " ").replace("-", " ").capitalize(), method=None,
                             target=r["subject"], target_kind="person", target_id=r["subject_id"],
                             fields=json.loads(r["details_json"] or "null")))
    if module_rows and (area == "" or area in MODULE_AREAS):
        rows += [r for r in module_rows(since, person) if not area or r["area"] == area]
    if query:
        q = query.casefold()
        rows = [r for r in rows if q in json.dumps(r, default=str, ensure_ascii=False).casefold()]
    rows.sort(key=lambda r: (r["at"] or "", r["seq"]), reverse=True)
    return dict(total=len(rows), entries=rows[offset:offset + limit])
