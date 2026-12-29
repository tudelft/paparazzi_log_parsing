"""People: the People page and directory, and the accounts administrators manage there (add, rename, admin rights,
passwords and setup links, TU Delft sign-in, keys, external crew, merging two accounts, delete).

app.py adds the routes (web.Routes).
"""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import re
import secrets
import sqlite3

from flask import g, jsonify, request

from core import branding
from core import config
from core import db
from core import mail
from accounts import profiles
from catalogs import operators
from training import qualifications
import web
from accounts.accounts import (SETUP_HOURS, SSO_EMAIL_LOCKED, end_sessions, key_json, password_ended, set_key_scopes,
                      sso_email_locked, sso_synced, unique_username)
from core.config import env_bool

routes = web.Routes()


@routes.get("/api/people")
def list_people():
    """Active accounts for PIC/PAC/GCS menus and the People directory (name and username only)."""
    rows = web.conn().execute(
        "SELECT id, username, display_name, is_external FROM users WHERE is_active=1"
        " ORDER BY COALESCE(display_name, username), username")
    return jsonify([{"id": r["id"], "username": r["username"],
                     "display_name": r["display_name"] or r["username"],
                     "is_external": bool(r["is_external"])} for r in rows])


@routes.get("/api/people-directory")
def people_directory():
    """People the current user may open, with aliases and qualifications they are allowed to see, and (with profiles
    on) their role and department; the rest of a profile is in GET /api/profiles, for who may see it."""
    con = web.conn()
    allowed = qualifications.directory_user_ids(con, g.user)
    with_logs = people_with_logs(con)
    aliases = user_aliases(con)
    roles = profiles.roles_and_departments(con) if profiles.enabled() else {}
    quals = qualifications.qualifications_payloads(
        con, g.user, [uid for uid in allowed if qualifications.can_see_quals(con, g.user, uid)])
    users = []
    for r in con.execute(
            "SELECT id, username, display_name, is_external FROM users WHERE is_active=1"
            " ORDER BY COALESCE(display_name, username), username"):
        if r["id"] not in allowed:
            continue
        users.append({"id": r["id"], "username": r["username"],
                      "display_name": r["display_name"] or r["username"],
                      "is_external": bool(r["is_external"]), "qualifications": quals.get(r["id"]),
                      "has_logs": r["id"] in with_logs, "aliases": aliases.get(r["id"], []),
                      **roles.get(r["id"], {})})
    # the qualification types once, not with each person's qualifications
    return jsonify(users=users, qualification_types=qualifications.qualification_types(con) if quals else [])


def user_aliases(con):
    """User id -> their aliases, sorted."""
    out = {}
    for a in con.execute("SELECT user_id, alias FROM user_aliases ORDER BY alias"):
        out.setdefault(a["user_id"], []).append(a["alias"])
    return out


@routes.get("/api/people-pic-flights")
def people_pic_flights():
    """Small bulk read model for directory PIC totals under the shared browser flight filters."""
    allowed = qualifications.directory_user_ids(web.conn(), g.user)
    rows = []
    for f in web.app_py.logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"), copy=False):
        uid = (f.get("pic_user") or {}).get("id")
        if uid not in allowed:
            continue
        rows.append(dict(
            user_id=uid,
            **{key: f.get(key) for key in (
                "takeoff_utc", "date_override", "date_ok", "date_estimated", "duration_s",
                "flight_count", "indoor", "verdict", "operator_own")},
            simulation={"detected": bool((f.get("simulation") or {}).get("detected"))}))
    return jsonify(flights=rows)


def people_with_logs(con):
    """Ids of users who uploaded a log or are crew on a log flight or paper record."""
    ids = {r[0] for r in con.execute("SELECT DISTINCT uploaded_by FROM logs WHERE uploaded_by IS NOT NULL"
                                     " UNION SELECT user_id FROM log_uploaders")}
    resolve = web.app_py.person_resolver(con)
    for a in con.execute("SELECT DISTINCT pic, pac, gcs FROM aircraft"):
        for role in web.app_py.ROLES:
            person = resolve(role, a[role], None)
            if person:
                ids.add(person["id"])
    for table in ("flights", "flight_records"):
        for role in web.app_py.ROLES:
            ids.update(r[0] for r in con.execute(
                f"SELECT DISTINCT {role}_user_id FROM {table} WHERE {role}_user_id IS NOT NULL"))
    return ids


@routes.get("/people")
def people_page():
    return web.send_page("people.html")


def issue_setup_token(con, user_id):
    """Invalidate any unused setup links for this user and return a new one-time token."""
    con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL", (web.now(), user_id))
    token = secrets.token_urlsafe(32)
    created = datetime.now(timezone.utc)
    expires = created + timedelta(hours=SETUP_HOURS)
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    con.execute("INSERT INTO password_setup_tokens (user_id, token_hash, created_at, expires_at) VALUES (?,?,?,?)",
                (user_id, hashlib.sha256(token.encode()).hexdigest(), created.strftime(fmt), expires.strftime(fmt)))
    return token, expires.strftime(fmt)


# New accounts need an email address; accounts made before this rule may still have none, but a set address can only be
# changed, not removed. External crew (no sign-in) and people created by imports or single sign-on are not affected.
EMAIL_REQUIRED = "an email address is required"


def clean_email(value):
    if value is None:
        return ""
    if not isinstance(value, str):
        return None
    email = value.strip()
    if not email:
        return ""
    if len(email) > 120 or any(c.isspace() for c in email) or email.count("@") != 1:
        return None
    local, domain = email.split("@")
    if not local or "." not in domain or domain.startswith(".") or domain.endswith("."):
        return None
    return email


def setup_url(token):
    return (config.env("PUBLIC_URL") or request.host_url).rstrip("/") + "/setup/" + token


def mail_setup_link(con, user_id, url, expires_at, new):
    """Email the setup link to the person; returns the address it goes to, or None."""
    action = "set a password for your new account" if new else "choose a new password"
    username = con.execute("SELECT username FROM users WHERE id=?", (user_id,)).fetchone()["username"]
    if not mail.notify(con, user_id, "account", branding.site_name() + ": " + ("your new account" if new else "set a new password"),
                       f"Open this link to {action} for {branding.site_name()}. It works once, until "
                       f"{expires_at.replace('T', ' ').replace('Z', ' UTC')}.\n\n{url}\n\n"
                       f"Your username, to sign in with afterwards: {username}"):
        return None
    return con.execute("SELECT email FROM users WHERE id=?", (user_id,)).fetchone()["email"]


@routes.post("/api/admin/users")
def admin_add_user():
    web.admin_required()
    web.session_required()  # returns a setup link (a sign-in) and can create an administrator: never by API key
    body = request.get_json(silent=True) or {}
    username = (body.get("username") or "").strip()
    display_name = (body.get("display_name") or "").strip() or None
    email = clean_email(body.get("email"))
    if len(username) > 40 or any(c.isspace() for c in username):
        return jsonify(error="username must be 1–40 characters with no spaces"), 400
    if display_name and len(display_name) > 80:
        return jsonify(error="display name must be at most 80 characters"), 400
    if email is None:
        return jsonify(error="enter a valid email address"), 400
    if not email:
        return jsonify(error=EMAIL_REQUIRED), 400
    if body.get("is_admin"):  # never by one stray tick: an existing account is made admin with PUT .../admin
        return jsonify(error="a new account cannot be an administrator; make it one afterwards in Edit account"), 400
    con = web.conn()
    default_project_id = web.app_py.parse_project_id(body.get("default_project_id"))
    if default_project_id is False:
        return jsonify(error="no such project"), 400
    if default_project_id is not None and not web.app_py.live_project(con, default_project_id):
        return jsonify(error="no such project"), 404
    if con.execute("SELECT 1 FROM users WHERE email=? COLLATE NOCASE", (email,)).fetchone():
        return jsonify(error="that email address is already used"), 409
    if not username:  # optional: the part of the email before @, numbered when taken (as for a first SSO login)
        username = unique_username(con, email.split("@")[0][:40].lower() or "user")
    try:
        cur = con.execute(
            "INSERT INTO users (username, display_name, email, password_hash, is_admin, created_at, default_project_id)"
            " VALUES (?,?,?,?,?,?,?)",
            (username, display_name, email or None, None, 0, web.now(), default_project_id))
        token, expires_at = issue_setup_token(con, cur.lastrowid)
        mailed = mail_setup_link(con, cur.lastrowid, setup_url(token), expires_at, True) if body.get("send_email") else None
        con.commit()
    except sqlite3.IntegrityError:
        return jsonify(error="that username already exists"), 409
    return jsonify(id=cur.lastrowid, username=username, setup_url=setup_url(token), expires_at=expires_at,
                   mailed_to=mailed)


@routes.delete("/api/admin/users/<int:user_id>/password")
def admin_remove_password(user_id):
    web.admin_required()
    web.session_required()
    con = web.conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT id, provider, is_admin FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None:
            return jsonify(error="no such user"), 404
        if row["provider"] != "local":
            return jsonify(error="This account does not use local password sign-in."), 400
        if row["is_admin"] and not con.execute(
                "SELECT 1 FROM users WHERE id!=? AND is_admin=1 AND is_active=1"
                " AND (subject IS NOT NULL OR password_hash IS NOT NULL) LIMIT 1",  # SSO linked or a password
                (user_id,)).fetchone():
            return jsonify(error="Cannot remove the last administrator's login method."), 400
        con.execute("UPDATE users SET password_hash=NULL WHERE id=?", (user_id,))
        con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL",
                    (web.now(), user_id))
        end_sessions(con, user_id)
    return jsonify(ok=True)


@routes.delete("/api/admin/users/<int:user_id>/sso")
def admin_remove_sso(user_id):
    """Remove the TU Delft sign-in: the account keeps everything else and becomes a local account (name and email
    editable again; Set password gives it a normal login). Its saved TU Delft data goes too."""
    web.admin_required()
    web.session_required()
    con = web.conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None:
            return jsonify(error="no such user"), 404
        if not row["subject"]:
            return jsonify(error="This account has no TU Delft sign-in."), 400
        if row["is_admin"] and not con.execute(
                "SELECT 1 FROM users WHERE id!=? AND is_admin=1 AND is_active=1"
                " AND (subject IS NOT NULL OR password_hash IS NOT NULL) LIMIT 1",  # SSO linked or a password
                (user_id,)).fetchone():
            return jsonify(error="Cannot remove the last administrator's login method."), 400
        con.execute("UPDATE users SET subject=NULL, provider='local', saml_attributes=NULL, saml_attributes_at=NULL"
                    " WHERE id=?", (user_id,))
        qualifications.audit(con, user_id, g.user["id"], "sso_removed", {})
        end_sessions(con, user_id)
    return jsonify(ok=True)


@routes.post("/api/admin/users/<int:user_id>/setup-link")
def admin_new_setup_link(user_id):
    web.admin_required()
    web.session_required()  # the link resets the account's password: never by API key
    con = web.conn()
    row = con.execute("SELECT id, is_active, is_external, provider FROM users WHERE id=?", (user_id,)).fetchone()
    if row is None or not row["is_active"]:
        return jsonify(error="no such user"), 404
    if row["is_external"]:
        return jsonify(error="External people cannot sign in."), 403
    if row["provider"] not in ("local", "log"):
        return jsonify(error="Passwords for this account are managed by its identity provider."), 403
    token, expires_at = issue_setup_token(con, user_id)
    send = (request.get_json(silent=True) or {}).get("send_email")
    mailed = mail_setup_link(con, user_id, setup_url(token), expires_at, False) if send else None
    con.commit()
    return jsonify(setup_url=setup_url(token), expires_at=expires_at, mailed_to=mailed)


@routes.put("/api/admin/users/<int:user_id>/username")
@routes.put("/api/admin/users/<int:user_id>/profile")
def admin_rename_user(user_id):
    web.admin_required()
    web.session_required()
    body = request.get_json(silent=True)
    profile = request.path.endswith("/profile")
    fields = {"username", "display_name", "email", "default_project_id"} if profile else {"username"}
    if not isinstance(body, dict) or set(body) != fields:
        return jsonify(error="send username, display_name, email and default_project_id" if profile else "send only a username"), 400
    display_name = None
    if profile:
        display_name = body["display_name"]
        if not isinstance(display_name, str):
            return jsonify(error="display name must be at most 80 characters without control characters"), 400
        display_name = display_name.strip()
        if len(display_name) > 80 or any(ord(c) < 32 or ord(c) == 127 for c in display_name):
            return jsonify(error="display name must be at most 80 characters without control characters"), 400
        display_name = display_name or None
    username = body["username"]
    if not isinstance(username, str):
        return jsonify(error="username must be 1-40 characters with no spaces"), 400
    username = username.strip()
    if not username or len(username) > 40 or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in username):
        return jsonify(error="username must be 1-40 characters with no spaces or control characters"), 400
    con = web.conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        user = con.execute("SELECT username,display_name,default_project_id,email,subject,saml_attributes_at FROM users WHERE id=?",
                           (user_id,)).fetchone()
        if user is None:
            return jsonify(error="no such user"), 404
        if profile:
            email = clean_email(body["email"])
            if email is None:
                return jsonify(error="enter a valid email address"), 400
            if not email and user["email"]:
                return jsonify(error=EMAIL_REQUIRED), 400
            if sso_email_locked(user, email):
                return jsonify(error=SSO_EMAIL_LOCKED), 400
            if email and con.execute("SELECT 1 FROM users WHERE email=? COLLATE NOCASE AND id!=?",
                                     (email, user_id)).fetchone():
                return jsonify(error="that email address is already used"), 409
            project_id = web.app_py.parse_project_id(body["default_project_id"])
            if project_id is False:
                return jsonify(error="no such project"), 400
            if project_id is not None and not web.app_py.live_project(con, project_id):
                return jsonify(error="no such project"), 404
        if con.execute("SELECT 1 FROM users WHERE username=? AND id!=?", (username, user_id)).fetchone():
            return jsonify(error="that username already exists"), 409
        if profile and sso_synced(user) and display_name != user["display_name"]:
            return jsonify(error="The display name comes from TU Delft (it follows their name at every sign-in)."), 400
        old_display = user["display_name"] if profile and display_name != user["display_name"] else None
        if old_display and any(
                r["display_name"].strip().casefold() == old_display.strip().casefold()
                for r in con.execute("SELECT display_name FROM users WHERE id!=? AND display_name IS NOT NULL",
                                     (user_id,))):
            old_display = None
        for name in filter(None, (display_name, old_display)):
            alias = con.execute("SELECT user_id FROM user_aliases WHERE alias=?", (name,)).fetchone()
            if alias and alias["user_id"] != user_id:
                return jsonify(error="a display name conflicts with another person's log alias; resolve the alias first"), 409
        if username != user["username"]:
            con.execute("UPDATE users SET username=? WHERE id=?", (username, user_id))
        if profile:
            if old_display and not con.execute("SELECT 1 FROM user_aliases WHERE alias=?", (old_display,)).fetchone():
                con.execute("INSERT INTO user_aliases(user_id,alias) VALUES (?,?)", (user_id, old_display))
            con.execute("UPDATE users SET display_name=? WHERE id=?", (display_name, user_id))
            con.execute("UPDATE users SET email=?, default_project_id=? WHERE id=?",
                        (email or None, project_id, user_id))
            # Open flights get a project from their crew's names and default project: only redo that when one changed.
            if (display_name != user["display_name"] or username != user["username"]
                    or project_id != user["default_project_id"]):
                web.app_py.assign_open_flights(con)
    return jsonify(ok=True)


@routes.put("/api/admin/users/<int:user_id>")
def admin_update_user(user_id):
    web.admin_required()
    web.session_required()  # changes the email address that setup links and SSO matching use
    body = request.get_json(silent=True) or {}
    con = web.conn()
    user = con.execute("SELECT email, subject, saml_attributes_at, provider FROM users WHERE id=?", (user_id,)).fetchone()
    if user is None:
        return jsonify(error="no such user"), 404
    if "password_until" in body:  # end date of the password sign-in; TU Delft SSO is not affected
        until = body["password_until"] or None
        try:
            if until is not None and datetime.strptime(until, "%Y-%m-%d").strftime("%Y-%m-%d") != until:
                raise ValueError
        except (TypeError, ValueError):
            return jsonify(error="enter a date (YYYY-MM-DD) or leave it empty"), 400
        if user["provider"] == "saml" and until:
            return jsonify(error="Passwords for this account are managed by its identity provider."), 400
        # the date will end the only way in of the last administrator: refuse, as for Remove password
        if until and not user["subject"] and con.execute(
                "SELECT is_admin FROM users WHERE id=?", (user_id,)).fetchone()[0] and not con.execute(
                "SELECT 1 FROM users WHERE id!=? AND is_admin=1 AND is_active=1 AND (subject IS NOT NULL"
                " OR (password_hash IS NOT NULL AND (password_until IS NULL OR password_until>=?))) LIMIT 1",
                (user_id, web.now()[:10])).fetchone():
            return jsonify(error="Cannot end the last administrator's login method."), 400
        con.execute("UPDATE users SET password_until=? WHERE id=?", (until, user_id))
    if "email" in body:
        email = clean_email(body.get("email"))
        if email is None:
            return jsonify(error="enter a valid email address"), 400
        if sso_email_locked(user, email):
            return jsonify(error=SSO_EMAIL_LOCKED), 400
        if not email and user["email"]:
            return jsonify(error=EMAIL_REQUIRED), 400
        if con.execute("SELECT 1 FROM users WHERE email=? COLLATE NOCASE AND id!=?", (email, user_id)).fetchone():
            return jsonify(error="that email address is already used"), 409
        con.execute("UPDATE users SET email=? WHERE id=?", (email or None, user_id))
    if "default_project_id" in body:
        project_id = web.app_py.parse_project_id(body.get("default_project_id"))
        if project_id is False:
            return jsonify(error="no such project"), 400
        if project_id is not None and not web.app_py.live_project(con, project_id):
            return jsonify(error="no such project"), 404
        before = con.execute("SELECT default_project_id FROM users WHERE id=?", (user_id,)).fetchone()[0]
        con.execute("UPDATE users SET default_project_id=? WHERE id=?", (project_id, user_id))
        if project_id != before:
            web.app_py.assign_open_flights(con)
    if not {"email", "default_project_id", "password_until"} & set(body):
        return jsonify(error="nothing to update"), 400
    con.commit()
    return jsonify(ok=True)


@routes.delete("/api/admin/users/<int:user_id>")
def admin_delete_user(user_id):
    web.admin_required()
    if user_id == g.user["id"]:
        return jsonify(error="you cannot remove your own account"), 400
    con = web.conn()
    if con.execute("SELECT 1 FROM flight_records WHERE pic_user_id=? OR pac_user_id=? OR gcs_user_id=?",
                   (user_id, user_id, user_id)).fetchone():
        return jsonify(error="This person has historical records. Reassign or remove those records first."), 409
    row = con.execute("SELECT id, is_admin FROM users WHERE id=?", (user_id,)).fetchone()
    if row is None:
        return jsonify(error="no such user"), 404
    if row["is_admin"] and con.execute("SELECT COUNT(*) AS n FROM users WHERE is_admin=1 AND is_active=1 AND id!=?",
                                       (user_id,)).fetchone()["n"] < 1:
        return jsonify(error="the last admin account cannot be removed"), 400
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        if con.execute("SELECT 1 FROM qualification_submissions WHERE user_id=?", (user_id,)).fetchone():
            return jsonify(error="Remove this user's private qualification records and evidence before deleting the account."), 409
        for role in web.app_py.ROLES:
            con.execute(f"UPDATE flights SET {role}_user_id=NULL WHERE {role}_user_id=?", (user_id,))
        con.execute("DELETE FROM users WHERE id=?", (user_id,))
    return jsonify(ok=True)


# Merging accounts and moving a TU Delft sign-in (admins, People page Account tab). A merge moves everything of
# one account to another and removes the first; its names become aliases. Both are recorded in the audit log.
PROJECT_ROLE_RANK = {"view": 0, "add": 1, "edit": 2, "full": 3, "manager": 4}


def user_reference_columns(con):
    """Every (table, column) holding a users.id: the declared foreign keys plus the flight crew overrides."""
    out = [("flights", f"{role}_user_id") for role in web.app_py.ROLES]
    for (table,) in con.execute("SELECT name FROM sqlite_master WHERE type='table'"):
        out += [(table, r[3]) for r in con.execute(f"PRAGMA foreign_key_list({table})") if r[2] == "users"]
    return out


def account_merge_plan(con, source_id, target_id):
    """What merging source into target does, or an error message (nothing is changed)."""
    if source_id == target_id:
        return None, "Pick another account."
    src = con.execute("SELECT * FROM users WHERE id=?", (source_id,)).fetchone()
    dst = con.execute("SELECT * FROM users WHERE id=?", (target_id,)).fetchone()
    if src is None or dst is None:
        return None, "no such user"
    if source_id == g.user["id"]:
        return None, "Your own account cannot be merged away; merge the other account into yours."
    if bool(src["is_external"]) != bool(dst["is_external"]):
        return None, "An external person can only be merged with another external person."
    if src["subject"] and dst["subject"] and src["subject"] != dst["subject"]:
        return None, "Both accounts have a different TU Delft sign-in; move one of them first."
    if src["is_admin"] and not dst["is_admin"] and con.execute(
            "SELECT COUNT(*) FROM users WHERE is_admin=1 AND is_active=1 AND id!=?", (source_id,)).fetchone()[0] < 1:
        return None, "This is the last administrator; make the kept account an administrator first."
    count = lambda sql, *args: con.execute(sql, args).fetchone()[0]  # noqa: E731
    crew = {role: count(f"SELECT COUNT(*) FROM flights WHERE {role}_user_id=?", source_id) for role in web.app_py.ROLES}
    papers = count("SELECT COUNT(*) FROM flight_records WHERE ? IN (pic_user_id, pac_user_id, gcs_user_id)", source_id)
    uploads = count("SELECT COUNT(*) FROM logs WHERE uploaded_by=?", source_id) + count(
        "SELECT COUNT(*) FROM log_uploaders WHERE user_id=?", source_id)
    projects = [dict(r) for r in con.execute(
        "SELECT p.name, m.role, t.role AS kept_role FROM project_members m JOIN projects p ON p.id=m.project_id"
        " LEFT JOIN project_members t ON t.project_id=m.project_id AND t.user_id=? WHERE m.user_id=?"
        " ORDER BY p.name", (target_id, source_id))]
    known = {(dst["username"] or "").casefold(), (dst["display_name"] or "").casefold()}
    aliases = [r[0] for r in con.execute("SELECT alias FROM user_aliases WHERE user_id=? ORDER BY alias", (source_id,))]
    for name in (src["display_name"], src["username"]):
        if name and name.casefold() not in known | {a.casefold() for a in aliases} and not con.execute(
                "SELECT 1 FROM user_aliases WHERE alias=? COLLATE NOCASE", (name,)).fetchone():
            aliases.append(name)
    password = bool(dst["password_hash"] or src["password_hash"])
    subject = dst["subject"] or src["subject"]
    sign_in = " and ".join(x for x, on in (("password", password), ("TU Delft", subject)) if on) or "none yet"
    return dict(
        source=dict(id=src["id"], name=src["display_name"] or src["username"]),
        target=dict(id=dst["id"], name=dst["display_name"] or dst["username"]),
        crew=crew, paper_records=papers, uploads=uploads, projects=projects,
        qualifications=count("SELECT COUNT(*) FROM qualification_submissions WHERE user_id=?", source_id),
        api_keys=count("SELECT COUNT(*) FROM api_keys WHERE user_id=?", source_id),
        aliases=aliases, sign_in=sign_in, source_admin=bool(src["is_admin"]), target_admin=bool(dst["is_admin"]),
        _src=src, _dst=dst), None


def merge_accounts(con, plan):
    """Move every reference from the source account to the target, then remove the source (caller commits)."""
    src, dst = plan["_src"], plan["_dst"]
    source_id, target_id = src["id"], dst["id"]
    for project_id, role in con.execute("SELECT project_id, role FROM project_members WHERE user_id=?",
                                        (source_id,)).fetchall():
        kept = con.execute("SELECT role FROM project_members WHERE project_id=? AND user_id=?",
                           (project_id, target_id)).fetchone()
        if kept is None:
            con.execute("UPDATE project_members SET user_id=? WHERE project_id=? AND user_id=?",
                        (target_id, project_id, source_id))
        else:
            best = max(role, kept[0], key=lambda r: PROJECT_ROLE_RANK.get(r, -1))
            con.execute("UPDATE project_members SET role=? WHERE project_id=? AND user_id=?", (best, project_id, target_id))
    for status, loser in (("approved", "superseded"), ("pending", "withdrawn")):  # one per type and status
        for type_id, mine, theirs in con.execute(
                "SELECT s.type_id, s.id, t.id FROM qualification_submissions s JOIN qualification_submissions t"
                " ON t.type_id=s.type_id AND t.user_id=? AND t.status=s.status WHERE s.user_id=? AND s.status=?",
                (target_id, source_id, status)).fetchall():
            rows = {r["id"]: r for r in con.execute(
                "SELECT id, valid_until FROM qualification_submissions WHERE id IN (?,?)", (mine, theirs))}
            longest = lambda i: rows[i]["valid_until"] or "9999-12-31"  # noqa: E731
            drop = mine if status == "pending" or longest(mine) <= longest(theirs) else theirs
            con.execute("UPDATE qualification_submissions SET status=? WHERE id=?", (loser, drop))
    con.execute("UPDATE OR IGNORE log_uploaders SET user_id=? WHERE user_id=?", (target_id, source_id))
    for table in ("log_uploaders", "password_setup_tokens", "bulk_reservations", "project_members"):
        con.execute(f"DELETE FROM {table} WHERE user_id=?", (source_id,))
    # one person profile per person: the kept account's profile wins, the other one is only moved when it has none
    con.execute("DELETE FROM user_profiles WHERE user_id=? AND EXISTS (SELECT 1 FROM user_profiles WHERE user_id=?)",
                (source_id, target_id))
    # the welcome message counts as seen when either account saw it
    con.execute("UPDATE welcome_seen SET version=MAX(version, (SELECT version FROM welcome_seen WHERE user_id=?))"
                " WHERE user_id=? AND EXISTS (SELECT 1 FROM welcome_seen WHERE user_id=?)", (source_id, target_id, source_id))
    con.execute("DELETE FROM welcome_seen WHERE user_id=? AND EXISTS (SELECT 1 FROM welcome_seen WHERE user_id=?)",
                (source_id, target_id))
    # notices dismissed by either account stay dismissed (the newest version of the two)
    con.execute("UPDATE notice_dismissals SET version=MAX(version, (SELECT d.version FROM notice_dismissals d"
                " WHERE d.user_id=? AND d.notice_id=notice_dismissals.notice_id)) WHERE user_id=? AND notice_id IN"
                " (SELECT notice_id FROM notice_dismissals WHERE user_id=?)", (source_id, target_id, source_id))
    con.execute("DELETE FROM notice_dismissals WHERE user_id=? AND notice_id IN"
                " (SELECT notice_id FROM notice_dismissals WHERE user_id=?)", (source_id, target_id))
    for table, column in user_reference_columns(con):
        con.execute(f"UPDATE {table} SET {column}=? WHERE {column}=?", (target_id, source_id))
    # supervisors after the move: nobody supervises themselves, and each supervisor is listed once
    con.execute("DELETE FROM user_supervisors WHERE user_id=supervisor_id")
    con.execute("DELETE FROM user_supervisors WHERE id NOT IN (SELECT MIN(id) FROM user_supervisors"
                " GROUP BY user_id, supervisor_id, external_name)")
    con.execute("DELETE FROM log_uploaders WHERE user_id=? AND log_id IN (SELECT id FROM logs WHERE uploaded_by=?)",
                (target_id, target_id))
    for alias in plan["aliases"]:
        con.execute("INSERT OR IGNORE INTO user_aliases (user_id, alias) VALUES (?,?)", (target_id, alias))
    password = dst["password_hash"] or src["password_hash"]
    subject = dst["subject"] or src["subject"]
    sso_from = dst if dst["subject"] else src  # the attributes belong to the TU Delft sign-in that is kept
    con.execute("UPDATE users SET subject=NULL WHERE id=?", (source_id,))  # (provider, subject) is unique
    con.execute("UPDATE users SET saml_attributes=?, saml_attributes_at=? WHERE id=?",
                (sso_from["saml_attributes"], sso_from["saml_attributes_at"], target_id))
    con.execute(
        "UPDATE users SET password_hash=?, subject=?, provider=?, email=COALESCE(email, ?),"
        " display_name=COALESCE(display_name, ?), default_project_id=COALESCE(default_project_id, ?),"
        " operator_id=COALESCE(operator_id, ?) WHERE id=?",
        (password, subject, "local" if password or not subject else "saml", src["email"], src["display_name"],
         src["default_project_id"], src["operator_id"], target_id))
    con.execute("DELETE FROM users WHERE id=?", (source_id,))
    web.app_py.assign_open_flights(con)
    qualifications.audit(con, target_id, g.user["id"], "account_merged", {
        "merged_user": plan["source"], "crew": plan["crew"], "paper_records": plan["paper_records"],
        "uploads": plan["uploads"], "qualifications": plan["qualifications"], "aliases": plan["aliases"]})


def public_plan(plan):
    return {k: v for k, v in plan.items() if not k.startswith("_")}


@routes.get("/api/admin/users/<int:user_id>/merge")
def admin_merge_preview(user_id):
    web.admin_required()
    web.session_required()
    plan, error = account_merge_plan(web.conn(), user_id, request.args.get("into", type=int))
    return (jsonify(error=error), 400) if error else jsonify(public_plan(plan))


@routes.post("/api/admin/users/<int:user_id>/merge")
def admin_merge_users(user_id):
    """Merge this account into ``into``; the request repeats what the preview showed."""
    web.admin_required()
    web.session_required()
    target_id = (request.get_json(silent=True) or {}).get("into")
    con = web.conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        plan, error = account_merge_plan(con, user_id, target_id)
        if error:
            return jsonify(error=error), 400
        merge_accounts(con, plan)
    return jsonify(ok=True, user_id=target_id)


@routes.post("/api/admin/users/<int:user_id>/sso-move")
def admin_move_sso(user_id):
    """Move a wrongly matched TU Delft sign-in to another account (``to``) or to a new one (``to``: null with
    ``username`` and optional ``display_name``); ``clear_email`` / ``clear_display_name`` move those details too."""
    web.admin_required()
    web.session_required()
    body = request.get_json(silent=True) or {}
    con = web.conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        src = con.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if src is None:
            return jsonify(error="no such user"), 404
        if not src["subject"]:
            return jsonify(error="This account has no TU Delft sign-in."), 400
        email = src["email"] if body.get("clear_email") else None
        name = src["display_name"] if body.get("clear_display_name") else None
        if body.get("to") is None:
            username = (body.get("username") or "").strip()
            if not re.fullmatch(r"[A-Za-z0-9._-]{1,40}", username):
                return jsonify(error="username must be 1-40 letters, digits, . _ or -"), 400
            if con.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
                return jsonify(error="that username is taken"), 409
            con.execute("UPDATE users SET subject=NULL WHERE id=?", (user_id,))
            target_id = con.execute(
                "INSERT INTO users (username, display_name, email, password_hash, is_admin, provider, subject,"
                " created_at) VALUES (?,?,?,NULL,0,'saml',?,?)",
                (username, (body.get("display_name") or "").strip()[:80] or name, email, src["subject"], web.now())).lastrowid
        else:
            dst = con.execute("SELECT * FROM users WHERE id=?", (body.get("to"),)).fetchone()
            if dst is None or dst["id"] == user_id:
                return jsonify(error="Pick another account."), 400
            if dst["subject"]:
                return jsonify(error="That account already has a TU Delft sign-in."), 409
            if dst["is_external"] or not dst["is_active"]:
                return jsonify(error="External or disabled accounts cannot sign in."), 400
            target_id = dst["id"]
            con.execute("UPDATE users SET subject=NULL WHERE id=?", (user_id,))
            con.execute("UPDATE users SET subject=?, provider=?, email=COALESCE(email, ?),"
                        " display_name=COALESCE(display_name, ?) WHERE id=?",
                        (src["subject"], "local" if dst["password_hash"] else "saml", email, name, target_id))
        con.execute("UPDATE users SET saml_attributes=?, saml_attributes_at=? WHERE id=?",
                    (src["saml_attributes"], src["saml_attributes_at"], target_id))
        con.execute("UPDATE users SET provider='local', saml_attributes=NULL, saml_attributes_at=NULL,"
                    " email=CASE WHEN ? THEN NULL ELSE email END,"
                    " display_name=CASE WHEN ? THEN NULL ELSE display_name END WHERE id=?",
                    (bool(body.get("clear_email")), bool(body.get("clear_display_name")), user_id))
        qualifications.audit(con, target_id, g.user["id"], "sso_moved", {
            "from_user": dict(id=user_id, name=src["display_name"] or src["username"]),
            "moved_email": bool(email), "moved_display_name": bool(name)})
        end_sessions(con, user_id)
    return jsonify(ok=True, user_id=target_id)


@routes.get("/api/admin/people")
def admin_people():
    """Users with their aliases, plus the names seen in logs that are not linked to any user yet."""
    web.session_required()
    web.admin_required()
    con = web.conn()
    with_logs = people_with_logs(con)
    users = []
    roles = {}  # module admin roles (LOGDB_SCOPES) per person, edited in Edit account
    for r in con.execute("SELECT user_id, scope FROM module_scopes ORDER BY scope"):
        if r["scope"] in web.MODULES.scopes:
            roles.setdefault(r["user_id"], []).append(r["scope"])
    aliases = user_aliases(con)
    quals = qualifications.qualifications_payloads(con, g.user, [r[0] for r in con.execute("SELECT id FROM users")])
    for u in con.execute("SELECT * FROM users ORDER BY username"):
        prov = u["provider"] or "local"
        users.append(dict(
            id=u["id"], username=u["username"], display_name=u["display_name"], email=u["email"],
            is_admin=bool(u["is_admin"]), is_external=bool(u["is_external"]), has_password=bool(u["password_hash"]),
            password_until=u["password_until"], password_ended=password_ended(u), has_sso=bool(u["subject"]), sso_synced=sso_synced(u),
            is_active=bool(u["is_active"]), last_login=u["last_login"], last_used=u["last_used"],
            provider=prov, pending=prov == "log", has_logs=u["id"] in with_logs,
            default_project_id=u["default_project_id"], operator_id=u["operator_id"],
            module_roles=roles.get(u["id"], []), aliases=aliases.get(u["id"], []), qualifications=quals[u["id"]]))
    resolve = web.app_py.person_resolver(con)
    unlinked = {}
    for a in con.execute("SELECT a.pic, a.pac, a.gcs FROM aircraft a JOIN logs l ON l.id = a.log_id"):
        for role in web.app_py.ROLES:
            name = (a[role] or "").strip()
            if name and resolve(role, name, None) is None:
                e = unlinked.setdefault(name.casefold(), {"name": name, "count": 0})
                e["count"] += 1
    projects = [dict(id=p["id"], name=p["name"], archived=p["archived_at"] is not None)  # archived: not offered as default
                for p in con.execute("SELECT id, name, archived_at FROM projects ORDER BY name")]
    return jsonify(users=users, unlinked=sorted(unlinked.values(), key=lambda e: -e["count"]),
                   qualification_types=qualifications.qualification_types(con),  # once, not with each person
                   projects=projects, operators=operators.catalog(con),
                   module_roles=[dict(scope=k, module=v) for k, v in sorted(web.MODULES.scopes.items())])


@routes.put("/api/admin/users/<int:user_id>/admin")
def admin_set_admin(user_id):
    web.admin_required()
    web.session_required()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or type(body.get("is_admin")) is not bool:
        return jsonify(error="send is_admin as true or false"), 400
    enabled = body["is_admin"]
    if user_id == g.user["id"] and not enabled:
        return jsonify(error="Ask another administrator to remove your admin rights."), 400
    con = web.conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        user = con.execute("SELECT is_admin,is_active,is_external FROM users WHERE id=?", (user_id,)).fetchone()
        if user is None:
            return jsonify(error="no such user"), 404
        if enabled and (user["is_external"] or not user["is_active"]):
            return jsonify(error="Only active, non-external accounts can be administrators."), 400
        if not enabled and user["is_admin"] and not con.execute(
                "SELECT 1 FROM users WHERE id!=? AND is_admin=1 AND is_active=1 AND is_external=0 LIMIT 1",
                (user_id,)).fetchone():
            return jsonify(error="the last active administrator cannot be removed"), 400
        con.execute("UPDATE users SET is_admin=? WHERE id=?", (int(enabled), user_id))
        if enabled and not user["is_admin"]:
            web.app_py.notify_new_admin(con, user_id, g.user)
    return jsonify(ok=True)


@routes.get("/api/admin/users/<int:user_id>/sso")
def admin_user_sso(user_id):
    """Everything TU Delft sent at the person's last SSO sign-in (administrators only; see login_saml_identity)."""
    web.session_required()
    web.admin_required()
    row = web.conn().execute("SELECT saml_attributes, saml_attributes_at FROM users WHERE id=?", (user_id,)).fetchone()
    if row is None:
        return jsonify(error="no such user"), 404
    return jsonify(attributes=json.loads(row["saml_attributes"]) if row["saml_attributes"] else None,
                   received_at=row["saml_attributes_at"])


@routes.get("/api/admin/users/<int:user_id>/keys")
def admin_user_keys(user_id):
    web.admin_required()
    web.session_required()
    con = web.conn()
    if not con.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
        return jsonify(error="no such user"), 404
    rows = con.execute("SELECT id,name,prefix,created_at,last_used_at,read_only,expires_at,scopes FROM api_keys"
                       " WHERE user_id=? ORDER BY id DESC", (user_id,))
    return jsonify([key_json(row) for row in rows])


@routes.put("/api/admin/users/<int:user_id>/keys/<int:key_id>")
def admin_narrow_user_key(user_id, key_id):
    """An administrator narrows someone's key, e.g. an old full key."""
    web.admin_required()
    web.session_required()
    con = web.conn()
    target = con.execute("SELECT is_admin FROM users WHERE id=?", (user_id,)).fetchone()
    if target is None:
        return jsonify(error="no such user"), 404
    return set_key_scopes(con, key_id, user_id, request.get_json(silent=True) or {}, bool(target["is_admin"]))


@routes.delete("/api/admin/users/<int:user_id>/keys/<int:key_id>")
def admin_revoke_user_key(user_id, key_id):
    web.admin_required()
    web.session_required()
    con = web.conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        cur = con.execute("DELETE FROM api_keys WHERE id=? AND user_id=?", (key_id, user_id))
        if cur.rowcount == 0:
            return jsonify(error="no such key for this user"), 404
    return jsonify(ok=True)


@routes.post("/api/admin/people/external")
def admin_add_external():
    """Explicitly add an unlinked crew name as an external person: crew of another operator, without sign-in."""
    web.admin_required()
    web.session_required()
    body = request.get_json(silent=True) or {}
    name = body.get("name")
    name = name.strip() if isinstance(name, str) else ""
    if not name or len(name) > 80 or any(ord(c) < 32 or ord(c) == 127 for c in name):
        return jsonify(error="name must be 1-80 characters without control characters"), 400
    con = web.conn()
    operator_id = operators.parse_id(con, body.get("operator_id"))  # optional: the operator they fly for
    if operator_id is False:
        return jsonify(error="no such operator"), 400
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        names = qualifications.crew_keys(con)
        if name.casefold() in names:
            return jsonify(error="this name already matches a person" if names[name.casefold()]
                           else "this name matches more than one person; link it instead"), 409
        cur = con.execute(
            "INSERT INTO users (username, display_name, password_hash, is_external, operator_id, created_at)"
            " VALUES (?,?,NULL,1,?,?)",
            (unique_username(con, "".join(name.split())[:40] or "external"), name, operator_id, web.now()))
        web.app_py.assign_open_flights(con)
    return jsonify(id=cur.lastrowid), 201


@routes.put("/api/admin/users/<int:user_id>/operator")
def admin_set_user_operator(user_id):
    """The operator a person flies for (external crew): their flights default to it (operators.py)."""
    web.admin_required()
    web.session_required()
    con = web.conn()
    if not con.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
        return jsonify(error="no such user"), 404
    operator_id = operators.parse_id(con, (request.get_json(silent=True) or {}).get("operator_id"))
    if operator_id is False:
        return jsonify(error="no such operator"), 400
    con.execute("UPDATE users SET operator_id=? WHERE id=?", (operator_id, user_id))
    con.commit()
    return jsonify(ok=True)


@routes.put("/api/admin/users/<int:user_id>/external")
def admin_set_external(user_id):
    """Mark a person as external (no sign-in, no project access) or as a MAVLab person again."""
    web.admin_required()
    web.session_required()
    external = (request.get_json(silent=True) or {}).get("is_external")
    if not isinstance(external, bool):
        return jsonify(error="send is_external as true or false"), 400
    if user_id == g.user["id"]:
        return jsonify(error="you cannot mark your own account as external"), 400
    con = web.conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT is_admin FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None:
            return jsonify(error="no such user"), 404
        if external and row["is_admin"]:
            return jsonify(error="administrators cannot be external"), 400
        con.execute("UPDATE users SET is_external=? WHERE id=?", (int(external), user_id))
        if external:
            con.execute("DELETE FROM project_members WHERE user_id=?", (user_id,))
            con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL",
                        (web.now(), user_id))
    return jsonify(ok=True)


@routes.post("/api/admin/aliases")
def admin_add_alias():
    web.session_required()
    web.admin_required()
    body = request.get_json(silent=True) or {}
    alias = (body.get("alias") or "").strip()
    if not alias or len(alias) > 80:
        return jsonify(error="alias must be 1-80 characters"), 400
    con = web.conn()
    if not con.execute("SELECT 1 FROM users WHERE id=?", (body.get("user_id"),)).fetchone():
        return jsonify(error="no such user"), 404
    try:
        con.execute("INSERT INTO user_aliases (user_id, alias) VALUES (?,?)", (body["user_id"], alias))
        web.app_py.assign_open_flights(con)
        con.commit()
    except sqlite3.IntegrityError:
        return jsonify(error="alias is already linked to a user"), 409
    return jsonify(ok=True)


@routes.delete("/api/admin/aliases")
def admin_delete_alias():
    web.session_required()
    web.admin_required()
    alias = ((request.get_json(silent=True) or {}).get("alias") or "").strip()
    con = web.conn()
    con.execute("DELETE FROM user_aliases WHERE alias=?", (alias,))
    con.commit()
    return jsonify(ok=True)
