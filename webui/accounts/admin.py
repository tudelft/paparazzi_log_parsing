"""Administrator tools: the Server, Storage and Mail tabs of Statistics, the Audit log, deleted records and the admin
roles of modules (Module admins in People).

app.py adds the routes (web.Routes).
"""
from datetime import datetime, timedelta, timezone

from flask import abort, current_app, g, jsonify, request

from core import audit
from core import db
from core import local_cache
from core import mail
from core import retention
from core import storage_usage
import web
from core.config import env_int

routes = web.Routes()


# --- Admin roles of modules (LOGDB_SCOPES, modules/__init__.py), granted per person by an administrator in People (Edit
# account); nobody has one by default (being an administrator gives none); refused while viewing as someone else.
def scope_actor(user):
    return user["display_name"] or user["username"]


def module_scopes_required():
    web.session_required()
    web.admin_required()
    if not web.MODULES.scopes:
        abort(404)


@routes.get("/api/admin/module-scopes")
def module_scopes_list():
    module_scopes_required()
    con = web.conn()
    grants = [dict(r) for r in con.execute(
        "SELECT s.user_id, u.username, u.display_name, s.scope, s.granted_at, b.username AS granted_by"
        " FROM module_scopes s JOIN users u ON u.id=s.user_id LEFT JOIN users b ON b.id=s.granted_by"
        " ORDER BY s.scope, u.username")]
    people = [dict(r) for r in con.execute("SELECT id, username, display_name FROM users"
                                           " WHERE is_active=1 AND is_external=0 AND provider!='log' ORDER BY username")]
    return jsonify(scopes=[dict(scope=k, module=v) for k, v in sorted(web.MODULES.scopes.items())], grants=grants,
                   people=people)


@routes.post("/api/admin/module-scopes")
def grant_module_scope():
    module_scopes_required()
    body = request.get_json(silent=True) or {}
    scope = body.get("scope")
    if scope not in web.MODULES.scopes:
        return jsonify(error="no such scope"), 400
    con = web.conn()
    try:
        user_id = int(body.get("user_id"))
    except (TypeError, ValueError):
        return jsonify(error="choose a person"), 400
    if not con.execute("SELECT 1 FROM users WHERE id=? AND is_active=1 AND is_external=0 AND provider!='log'",
                       (user_id,)).fetchone():
        return jsonify(error="choose a person"), 400
    with db.write_lock:
        added = con.execute("INSERT OR IGNORE INTO module_scopes(user_id, scope, granted_at, granted_by)"
                            " VALUES (?,?,?,?)", (user_id, scope, web.now(), g.user["id"])).rowcount
        if added:  # the person whose access changes is told; the history stays on Module admins and in the log
            mail.notify(con, user_id, "module_roles", f"You are now {scope} admin",
                        f"{scope_actor(g.user)} gave you the {scope} admin role (module {web.MODULES.scopes[scope]}). It gives you "
                        f"the admin parts of that module; ask an administrator if this is not right.")
        con.commit()
    current_app.logger.warning("module scope: admin %s (%s) granted %s to user %s", g.user["id"], g.user["username"], scope,
                       user_id)
    return jsonify(ok=True)


@routes.delete("/api/admin/module-scopes/<int:user_id>/<scope>")
def revoke_module_scope(user_id, scope):
    module_scopes_required()
    con = web.conn()
    with db.write_lock:
        gone = con.execute("DELETE FROM module_scopes WHERE user_id=? AND scope=?", (user_id, scope)).rowcount
        if gone:
            mail.notify(con, user_id, "module_roles", f"Your {scope} admin role was removed",
                        f"{scope_actor(g.user)} removed your {scope} admin role (module {web.MODULES.scopes.get(scope, '-')}).")
        con.commit()
    if not gone:
        abort(404)
    current_app.logger.warning("module scope: admin %s (%s) removed %s from user %s", g.user["id"], g.user["username"], scope,
                       user_id)
    return jsonify(ok=True)


MAIL_STATUS_SQL = {"sent": "m.sent_at IS NOT NULL", "waiting": f"m.sent_at IS NULL AND m.attempts<{mail.MAX_ATTEMPTS}",
                   "failed": f"m.sent_at IS NULL AND m.attempts>={mail.MAX_ATTEMPTS}"}


@routes.get("/api/admin/mail")
def admin_mail_log():
    """The emails of the last 90 days for the Statistics page (admins), newest first; ?status=sent|waiting|failed."""
    web.admin_required()
    con = web.conn()
    status = request.args.get("status", "")
    where = MAIL_STATUS_SQL.get(status, "1")
    offset = max(0, request.args.get("offset", 0, type=int))
    limit = min(200, max(1, request.args.get("limit", 25, type=int)))  # rows per page: 20, 50, 100 or 200
    total = con.execute(f"SELECT COUNT(*) FROM mail_outbox m WHERE {where}").fetchone()[0]
    rows = con.execute(
        "SELECT m.id, m.kind, m.subject, m.created_at, m.sent_at, m.attempts, m.error, m.digest, m.to_addr,"
        " COALESCE(u.display_name, u.username) AS name, u.email FROM mail_outbox m LEFT JOIN users u ON u.id=m.user_id"
        f" WHERE {where} ORDER BY m.id DESC LIMIT ? OFFSET ?", (limit, offset)).fetchall()
    return jsonify(enabled=mail.enabled(), total=total, offset=offset, limit=limit, kinds={**{k: v[0] for k, v in mail.KINDS.items()}, "access": "Training access request", "booking": "Outdoor operation booking request", "security": mail.SECURITY_LABEL},
                   mails=[{"id": r["id"], "kind": r["kind"], "subject": r["subject"], "created_at": r["created_at"],
                           "sent_at": r["sent_at"], "error": r["error"], "digest": bool(r["digest"]),
                           "to": r["to_addr"] or (f"{r['name']} <{r['email']}>" if r["email"] else r["name"]),
                           "status": "sent" if r["sent_at"] else "failed" if r["attempts"] >= mail.MAX_ATTEMPTS
                           else "waiting"} for r in rows])


@routes.get("/api/admin/server")
def admin_server():
    """The Server tab of Statistics (admins): activity of the last 30 days and the background work."""
    web.admin_required()
    con = web.conn()
    since = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    one = lambda sql, *args: con.execute(sql, args).fetchone()[0]  # noqa: E731
    parse = dict(con.execute("SELECT status, COUNT(*) FROM logs WHERE status IN ('queued','parsing','error') GROUP BY status").fetchall())
    return jsonify(
        activity=dict(signed_in=one("SELECT COUNT(*) FROM users WHERE last_login>=?", since),
                      uploads=one("SELECT COUNT(*) FROM logs WHERE uploaded_at>=?", since),
                      api_keys=one("SELECT COUNT(*) FROM api_keys WHERE last_used_at>=?", since),
                      queued=parse.get("queued", 0) + parse.get("parsing", 0), parse_errors=parse.get("error", 0),
                      **activity_counts(con, since)),
        mail=dict(enabled=mail.enabled(), last_sent=one("SELECT MAX(sent_at) FROM mail_outbox"),
                  waiting=one(f"SELECT COUNT(*) FROM mail_outbox m WHERE {MAIL_STATUS_SQL['waiting']}"),
                  failed=one(f"SELECT COUNT(*) FROM mail_outbox m WHERE {MAIL_STATUS_SQL['failed']}")),
        **web.MODULES.extend("server", con),  # e.g. a booking provider's worker
        cache=dict(local_cache.usage(), swept_at=local_cache.STATE["swept_at"], sweeping=local_cache.STATE["sweeping"],
                   sweep_seconds=local_cache.STATE["sweep_seconds"], error=local_cache.STATE["error"])
        if local_cache.STATE["on"] else None,
        requests=web.app_py.server_requests())


def activity_counts(con, since):
    """More of the Server tab's activity since `since` (UTC): flights, hours and PICs as in the logbook (all projects for
    an administrator), files uploaded, and what waits for approval now; modules add theirs (the agenda: bookings and
    planned flights made, and those waiting)."""
    one = lambda sql, *args: con.execute(sql, args).fetchone()  # noqa: E731
    # flights, hours and pilots as the logbook and Statistics count them (its read model: paired logs once, PICs
    # linked by name too), dated as there: the corrected or estimated date, else the takeoff
    recent = [f for f in web.app_py.logbook_rows(copy=False)
              if (f.get("takeoff_utc") or f.get("date_override") or "" if f.get("date_ok") else f.get("date_override") or "")[:10]
              >= since[:10]]
    files = one("SELECT COUNT(*), COALESCE(SUM(size_bytes),0) FROM attachments WHERE uploaded_at>=?", since)
    extra = web.MODULES.extend("activity", con, since)
    return dict(
        **{"bookings": 0, "planned": 0, **{k: v for k, v in extra.items() if k != "waiting"}},
        flights=sum(f.get("flight_count") or 1 for f in recent),
        flight_seconds=round(sum(f.get("duration_s") or 0 for f in recent)),
        pilots=len({(f.get("pic_user") or {}).get("id") for f in recent} - {None}),
        files=files[0], file_bytes=files[1],
        waiting=dict({"bookings": 0, "plans": 0, **extra.get("waiting", {})},
                     qualifications=one("SELECT COUNT(*) FROM qualification_submissions WHERE status='pending'")[0]))


@routes.get("/api/admin/mail/<int:mail_id>")
def admin_mail_body(mail_id):
    """The text of one mail; never of an account mail, which holds a one-time sign-in link."""
    web.session_required()
    web.admin_required()
    row = web.conn().execute("SELECT subject, body, kind FROM mail_outbox WHERE id=?", (mail_id,)).fetchone()
    if row is None:
        return jsonify(error="no such email"), 404
    return jsonify(subject=row["subject"], body="(not shown: account emails hold a one-time sign-in link)"
                   if row["kind"] == "account" else row["body"])


@routes.get("/api/admin/storage")
def storage_overview():
    """Disk use for the Statistics page (admins): the latest background scan of the log storage (storage_usage.py,
    at most every few hours; ?refresh=1 starts a new one), plus the original upload size, database and free space."""
    web.session_required()
    web.admin_required()
    scan = storage_usage.scanned(web.STORAGE_DIR, refresh=request.args.get("refresh") == "1")
    con = web.conn()
    original = con.execute("SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes),0) AS b FROM logs").fetchone()
    # attachments per category from the database (exact and current): stored and original bytes, in the order of
    # LOGDB_ATTACHMENT_CATEGORIES, other (no longer listed) categories after them and uncategorised last
    order = current_app.config.get("ATTACHMENT_CATEGORIES", [])
    attachments = sorted((dict(r) for r in con.execute(
        "SELECT category, COUNT(*) AS files, COALESCE(SUM(stored_bytes),0) AS stored_bytes,"
        " COALESCE(SUM(size_bytes),0) AS size_bytes FROM attachments GROUP BY category")),
        key=lambda r: (r["category"] is None, r["category"] not in order,
                       order.index(r["category"]) if r["category"] in order else 0, r["category"] or ""))
    return jsonify(
        scan={k: {"bytes": v[0], "files": v[1]} for k, v in (scan["result"] or {}).items()},
        measured_at=scan["measured_at"], measuring=scan["running"], scan_seconds=scan.get("seconds"),
        error=scan["error"], logs=original["n"], original_bytes=original["b"], attachments=attachments,
        database_bytes=storage_usage.file_size(web.DB_PATH, web.DB_PATH + "-wal"),
        cache=local_cache.usage(),  # local copies of paths and attachments (None when off)
        free={"logs": storage_usage.disk(web.STORAGE_DIR), "database": storage_usage.disk(web.DATA_DIR)})


@routes.get("/audit")
def audit_page():
    """Audit log (administrators): admin changes, deletions and qualification events; emails; module logs."""
    return web.send_page("audit.html")


@routes.get("/api/admin/audit")
def admin_audit_list():
    web.admin_required()
    a = request.args
    area = a.get("area", "")
    if area and area not in dict(audit.areas()):
        return jsonify(error="unknown area"), 400
    period = a.get("period", "90d")
    if period not in audit.PERIOD_DAYS:
        return jsonify(error="period must be 30d, 90d, year or all"), 400
    try:
        person = int(a["person"]) if a.get("person") else None
        offset = max(0, int(a.get("offset", 0)))
        limit = min(audit.PAGE_MAX, max(1, int(a.get("limit", 50))))
    except ValueError:
        return jsonify(error="person, offset and limit are numbers"), 400
    con = web.conn()
    result = audit.entries(con, area=area, person=person, query=(a.get("q") or "").strip()[:100], period=period,
                           offset=offset, limit=limit,
                           module_rows=lambda since, who: web.MODULES.audit_rows(con, since, who))
    module_ids = {r.get("who_id") for r in web.MODULES.audit_rows(con, None, None)} - {None}  # the people of their rows
    people = [dict(r) for r in con.execute(
        "SELECT DISTINCT u.id, COALESCE(u.display_name,u.username) AS name FROM users u WHERE u.id IN"
        " (SELECT actor_id FROM admin_audit UNION SELECT deleted_by FROM deleted_records"
        f" UNION SELECT actor_id FROM qualification_audit) OR u.id IN ({','.join('?' * len(module_ids))})"
        " ORDER BY name COLLATE NOCASE", tuple(module_ids))]
    return jsonify(**result, people=people, areas=[dict(key=k, label=v) for k, v in audit.areas()])


@routes.get("/api/admin/deleted-records")
def admin_deleted_records():
    """Logs and paper records an administrator deleted within the retention period: reason, who, when, snapshot."""
    web.admin_required()
    return jsonify(records=retention.deleted(web.conn()), retention_years=env_int("RETENTION_YEARS"))
