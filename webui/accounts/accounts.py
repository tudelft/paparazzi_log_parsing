"""Accounts: signing in (password and TU Delft SSO), viewing as another user, the Account page, API keys, script
login (the CLI login of MATLAB and the Python client) and first-password setup links.

Local passwords plus TU Delft NetID SAML 2.0 (IdP metadata: https://login.tudelft.nl/sso/saml2/idp/metadata.php).
app.py adds the routes (web.Routes); the request checks that use these (require_login) stay in app.py.
"""
import hashlib
import hmac
import json
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from flask import Response, abort, current_app, g, jsonify, redirect, request, session
from werkzeug.security import check_password_hash, generate_password_hash

from core import db
from core import mail
from core import saml
from core import scopes
import web
from core.config import env_bool

routes = web.Routes()

SETUP_HOURS = 48
SESSION_MAX_DAYS = 30  # sign in again this long after signing in, however often the site is used
MAX_FAILURES, FAILURE_WINDOW_S = 8, 300
USERNAME_MAX = 100  # longer than any real one (40 at most, see people.py)
_failures: dict = {}
_failures_lock = threading.Lock()


def too_many_failures(key):
    with _failures_lock:
        return sum(time.time() - t < FAILURE_WINDOW_S for t in _failures.get(key, ())) >= MAX_FAILURES


def note_failure(key):
    now = time.time()
    with _failures_lock:
        for old in [k for k, times in _failures.items() if now - times[-1] >= FAILURE_WINDOW_S]:
            del _failures[old]  # anyone can try any name: keep only what still counts
        recent = [t for t in _failures.get(key, ()) if now - t < FAILURE_WINDOW_S]
        _failures[key] = [*recent, now]


def password_ended(u):
    """True when the person's local password sign-in has passed its end date (users.password_until, inclusive, UTC)."""
    return bool(u["password_until"]) and u["password_until"] < web.now()[:10]


def sign_in_label(u):
    """How a person signs in, for the badge on their page (not how the account was made: users.provider stays
    "local" when a TU Delft sign-in is linked later)."""
    if (u["provider"] or "") == "log":
        return "Not active yet"  # made from a crew name in logs
    if u["is_external"]:
        return "External crew"
    sso = bool(u["subject"]) or u["provider"] == "saml"
    password = bool(u["password_hash"]) and not password_ended(u)
    return ("TU Delft + password" if password else "TU Delft sign-in") if sso else "Password" if password else "No sign-in yet"


def start_session(con, user_id):
    """Sign this browser in. Its cookie carries the account's session key: end_sessions replaces that key, which ends
    every session made with the old one. An account without a key (new, or never signed in) gets one here."""
    con.execute("UPDATE users SET session_key=? WHERE id=? AND session_key IS NULL", (secrets.token_hex(16), user_id))
    con.commit()
    key = con.execute("SELECT session_key FROM users WHERE id=?", (user_id,)).fetchone()["session_key"]
    session.clear()
    session.permanent = True
    session.update(uid=user_id, key=key, since=int(time.time()))


def end_sessions(con, user_id):
    """Sign the account out everywhere: gives it a new session key, returned for the browser that stays signed in."""
    key = secrets.token_hex(16)
    con.execute("UPDATE users SET session_key=? WHERE id=?", (key, user_id))
    return key


def session_user(con):
    """The account signed in with this browser session, or None: no session, ended (end_sessions), too old
    (SESSION_MAX_DAYS), or the account can no longer sign in."""
    uid, key, since = (session.get(name) for name in ("uid", "key", "since"))
    if not uid or not key or not since or time.time() - since > SESSION_MAX_DAYS * 86400:
        return None
    user = con.execute("SELECT * FROM users WHERE id=? AND is_active=1 AND is_external=0", (uid,)).fetchone()
    if user is None or not hmac.compare_digest(user["session_key"] or "", key):
        return None
    return user


def user_public(u):
    return {"id": u["id"], "username": u["username"], "display_name": u["display_name"] or u["username"],
            "is_admin": bool(u["is_admin"]), "provider": u["provider"],
            "has_password": bool(u["password_hash"])}


API_KEY_PREFIX = "logdb_"


def user_for_key(key):
    if not key.startswith(API_KEY_PREFIX):
        return None
    con = web.conn()
    h = hashlib.sha256(key.encode()).hexdigest()
    row = con.execute("SELECT k.id AS key_id, k.last_used_at AS key_used, k.read_only AS key_read_only,"
                      " k.scopes AS key_scopes, u.*"
                      " FROM api_keys k JOIN users u ON u.id = k.user_id"
                      " WHERE k.key_hash=? AND u.is_active=1 AND u.is_external=0"
                      " AND (k.expires_at IS NULL OR k.expires_at > ?)", (h, web.now())).fetchone()
    if row is None:
        return None
    stamp = web.now()
    if (row["key_used"] or "")[:16] != stamp[:16]:
        try:
            con.execute("UPDATE api_keys SET last_used_at=? WHERE id=?", (stamp, row["key_id"]))
            con.commit()
        except sqlite3.OperationalError:
            con.rollback()
    return row


def note_use(user):
    """Keep when a signed-in person last used the website (Last used on People), written at most once per clock hour.
    Reads of the API do not count: an open page may repeat them by itself."""
    if request.method == "GET" and request.path.startswith("/api/"):
        return
    stamp = web.now()
    if (user["last_used"] or "")[:13] == stamp[:13]:
        return
    con = web.conn()
    try:
        con.execute("UPDATE users SET last_used=? WHERE id=?", (stamp, user["id"]))
        con.commit()
    except sqlite3.OperationalError:  # database busy: the next page notes it
        con.rollback()


def safe_next(target):
    """A page of this site to return to after signing in; nothing or anything else (other sites, //host) goes to
    the Home page (/home)."""
    target = target or ""
    if not target.startswith("/") or target.startswith("//") or "\\" in target or any(ord(c) < 32 for c in target):
        return "/home"
    return target


# Silent TU Delft check (SAML IsPassive): the first visit to /login in a browser session goes to TU Delft without
# showing anything. With a TU Delft session the person is signed in without a click; without one TU Delft answers
# NoPassive at once and the normal login page shows (?sso=none). The session flag keeps it to one try, and signing
# out sets it so a sign-out is not undone by the next visit to /login.
SSO_CHECKED = "sso_checked"
PASSIVE_RELAY = "passive:"  # RelayState prefix: the session cookie (SameSite=Lax) is not sent with TU Delft's POST


def passive_fallback(target):
    """The login page after a silent check that did not sign anyone in."""
    return "/login?" + urlencode({"sso": "none", **({"next": target} if target != "/home" else {})})


@routes.get("/login")
def login_page():
    if (saml.passive_enabled() and not session.get("uid") and not session.get(SSO_CHECKED)
            and not any(k in request.args for k in ("local", "ready", "error", "sso"))):
        session[SSO_CHECKED] = True
        return redirect("/login/tudelft?" + urlencode({"passive": "1", "next": safe_next(request.args.get("next"))}))
    return web.send_page("login.html")


@routes.get("/api/login-options")
def login_options():
    return jsonify(saml=saml.saml_enabled(),
                   idp_metadata_url=saml.metadata_url() if saml.saml_enabled() else None)


def unique_username(con, base):
    name = base
    n = 2
    while con.execute("SELECT 1 FROM users WHERE username=?", (name,)).fetchone():
        suffix = str(n)
        name = (base[:40 - len(suffix)] + suffix)
        n += 1
    return name


def login_saml_identity(ident):
    """Find or create a user for a finished TU Delft SAML login, then open a session."""
    subject, email = ident.get("subject"), ident.get("email")
    if not subject:
        return None, "TU Delft did not send a user id"
    con = web.conn()
    row = con.execute("SELECT * FROM users WHERE subject=?", (subject,)).fetchone()
    if row is None and email:
        # never an account that has another TU Delft id; "_...": an old transient NameID, replaced below. Names do not
        # count: they are not unique, so a newcomer could land in a namesake's account
        row = con.execute("SELECT * FROM users WHERE email=? COLLATE NOCASE AND is_active=1"
                          " AND (COALESCE(subject,'')='' OR substr(subject,1,1)='_')", (email,)).fetchone()
    if row is None:
        if email and con.execute("SELECT 1 FROM users WHERE email=? COLLATE NOCASE", (email,)).fetchone():
            current_app.logger.warning("new TU Delft account made without its email: another account has it")
            email = None
        username = unique_username(con, ident.get("netid") or ident.get("username") or "user")
        cur = con.execute(
            "INSERT INTO users (username, display_name, email, password_hash, is_admin, provider, subject, created_at)"
            " VALUES (?,?,?,?,0,'saml',?,?)",
            (username, ident.get("display_name"), email, None, subject, web.now()))
        row = con.execute("SELECT * FROM users WHERE id=?", (cur.lastrowid,)).fetchone()
    elif not row["is_active"]:
        return None, "this account is disabled"
    elif row["is_external"]:
        return None, "external people cannot sign in"
    else:
        sync_saml_display_name(con, row, ident.get("display_name"))
        # the email follows TU Delft's too, unless another account already has that address
        if email and email.casefold() != (row["email"] or "").casefold():
            if con.execute("SELECT 1 FROM users WHERE email=? COLLATE NOCASE AND id!=?", (email, row["id"])).fetchone():
                current_app.logger.warning("TU Delft email of user %s not taken: another account has it", row["id"])
            else:
                con.execute("UPDATE users SET email=? WHERE id=?", (email, row["id"]))
        # a stored transient NameID (SimpleSAMLphp: "_" + hex) never comes back: replace it with the stable id
        if not row["subject"] or (row["subject"].startswith("_") and row["subject"] != subject):
            prov = row["provider"] or ""
            if prov in ("", "log", "saml"):
                prov = "saml"
            con.execute("UPDATE users SET subject=?, provider=? WHERE id=?", (subject, prov, row["id"]))
        sync_saml_username(con, row, ident.get("netid"))
        row = con.execute("SELECT * FROM users WHERE id=?", (row["id"],)).fetchone()
    stamp = web.now()
    sent = json.dumps(ident.get("attributes") or {}, ensure_ascii=False, sort_keys=True)
    con.execute("UPDATE users SET last_login=?, saml_attributes=?, saml_attributes_at=? WHERE id=?",
                (stamp, sent if len(sent) <= SAML_ATTRIBUTES_MAX else None, stamp, row["id"]))
    con.commit()
    start_session(con, row["id"])
    return row, None


def sync_saml_username(con, row, netid):
    """The username follows the NetID TU Delft sends (lowercase), unless another account already has that username
    (ignoring case), or the account still has a working local password: that password sign-in asks for the username,
    so another name would silently lock the person out of it (an administrator can still rename it in Edit account;
    a change of case only is fine, as the password sign-in ignores case)."""
    if not netid or netid == row["username"]:
        return
    if (netid != row["username"].casefold() and row["provider"] == "local" and row["password_hash"]
            and not password_ended(row)):
        current_app.logger.info("username of user %s kept: the account still signs in with a password", row["id"])
        return
    if con.execute("SELECT 1 FROM users WHERE username=? COLLATE NOCASE AND id!=?", (netid, row["id"])).fetchone():
        current_app.logger.warning("NetID of user %s not taken as username: another account has it", row["id"])
        return
    current_app.logger.info("username of user %s follows the TU Delft NetID", row["id"])
    con.execute("UPDATE users SET username=? WHERE id=?", (netid, row["id"]))


SSO_EMAIL_LOCKED = "The email comes from TU Delft (it follows their address at every sign-in)."


def sso_synced(user):
    """The name and email came from TU Delft: the account has signed in since they follow TU Delft's. Before that
    (an old or mistyped value) administrators can still correct them."""
    return bool(user["subject"] and user["saml_attributes_at"])


def sso_email_locked(user, email):
    """With a TU Delft sign-in the email follows TU Delft's, so Edit account only fills it in while there is none."""
    return bool(sso_synced(user) and user["email"] and email.casefold() != user["email"].casefold())


SAML_ATTRIBUTES_MAX = 64 * 1024  # a normal sign-in sends about 1 kB; more is not kept


def sync_saml_display_name(con, row, name):
    """The display name follows TU Delft's at every sign-in. As with Edit account, the old name stays a log alias
    (unless another person has it as display name), and nothing changes while the new name is another person's
    log alias."""
    name = (name or "").strip()[:80]
    old = row["display_name"]
    if not name or name == old:
        return
    alias = con.execute("SELECT user_id FROM user_aliases WHERE alias=?", (name,)).fetchone()
    if alias and alias["user_id"] != row["id"]:
        current_app.logger.warning("TU Delft name %r of user %s not taken: it is another person's log alias", name, row["id"])
        return
    if old and not con.execute("SELECT 1 FROM users WHERE id!=? AND display_name=? COLLATE NOCASE",
                               (row["id"], old.strip())).fetchone() \
            and not con.execute("SELECT 1 FROM user_aliases WHERE alias=?", (old,)).fetchone():
        con.execute("INSERT INTO user_aliases(user_id,alias) VALUES (?,?)", (row["id"], old))
    con.execute("UPDATE users SET display_name=? WHERE id=?", (name, row["id"]))
    web.app_py.assign_open_flights(con)


# The SAML requests this browser started: TU Delft's answer must belong to one of them, or somebody could sign another
# person in to their own account. Not in the session: its cookie (SameSite=Lax) may not come with TU Delft's POST.
# SameSite=None needs https, so plain http (development) skips the check. __Host-: other sites cannot set it.
SAML_REQUESTS_COOKIE = "__Host-saml_requests"
SAML_REQUESTS_MAX = 5  # sign-ins open at once, in several tabs
SAML_REQUESTS_S = 3600


def saml_requests():
    return [r for r in request.cookies.get(SAML_REQUESTS_COOKIE, "").split(".") if r]


def keep_saml_requests(answer, ids):
    answer.set_cookie(SAML_REQUESTS_COOKIE, ".".join(ids[-SAML_REQUESTS_MAX:]), max_age=SAML_REQUESTS_S, path="/",
                      secure=True, httponly=True, samesite="None")


@routes.get("/login/tudelft")
def saml_login():
    if not saml.saml_enabled():
        return redirect("/login")
    passive = request.args.get("passive") == "1"
    target = safe_next(request.args.get("next"))
    try:
        auth = saml.auth_for(request, web.DATA_DIR)
        url = auth.login(return_to=PASSIVE_RELAY + target if passive else target, is_passive=passive)
        request_id = auth.get_last_request_id()
    except Exception:
        current_app.logger.exception("SAML login start failed (metadata %s)", saml.metadata_url())
        return redirect(passive_fallback(target) if passive else "/login?error=sso")
    answer = redirect(url)
    if saml.over_https(request):
        keep_saml_requests(answer, [*saml_requests(), request_id])
    return answer


@routes.post("/saml/acs")
def saml_acs():
    if not saml.saml_enabled():
        return redirect("/login")
    relay = request.form.get("RelayState") or ""
    passive = relay.startswith(PASSIVE_RELAY)
    target = safe_next(relay[len(PASSIVE_RELAY):] if passive else relay)
    # a silent check that does not sign anyone in shows the login page without an error
    fail = passive_fallback(target) if passive else "/login?error=sso"
    try:
        auth = saml.auth_for(request, web.DATA_DIR)
        auth.process_response()
        errors = auth.get_errors()
        if errors or not auth.is_authenticated():
            # NoPassive (no TU Delft session) is the normal answer to a silent check, so not a warning
            (current_app.logger.info if passive else current_app.logger.warning)(
                "SAML response rejected%s: errors=%s reason=%s url=%s secure=%s host=%s",
                " (silent check)" if passive else "", errors, auth.get_last_error_reason(), request.url,
                request.is_secure, request.host)
            return redirect(fail)
        started = saml_requests()
        answered = auth.get_last_response_in_response_to() if saml.over_https(request) else None
        if saml.over_https(request) and answered not in started:
            current_app.logger.warning("SAML response rejected: this browser did not start the sign-in")
            return redirect(fail)
        ident = saml.identity_from_auth(auth)
        user, err = login_saml_identity(ident)
    except Exception:
        current_app.logger.exception("SAML response handling failed")
        return redirect(fail)
    if err or user is None:
        current_app.logger.warning("SAML login refused for subject=%r email=%r: %s",
                           ident.get("subject"), ident.get("email"), err)
        return redirect(fail)
    answer = redirect(target)
    if answered:  # each request is answered once
        keep_saml_requests(answer, [r for r in started if r != answered])
    return answer


@routes.get("/saml/metadata")
def saml_metadata():
    auth = saml.auth_for(request, web.DATA_DIR)
    xml = auth.get_settings().get_sp_metadata()
    errors = auth.get_settings().validate_metadata(xml)
    if errors:
        return jsonify(error="; ".join(errors)), 500
    return Response(xml, mimetype="application/samlmetadata+xml")


@routes.get("/saml/sls")
def saml_sls():
    session.clear()
    session[SSO_CHECKED] = True  # signed out: no silent sign-in on the next visit to /login
    return redirect("/login")


@routes.post("/login")
def login():
    body = request.get_json(silent=True) or request.form
    username, password = body.get("username") or "", body.get("password") or ""
    if not isinstance(username, str) or not isinstance(password, str) or len(username) > USERNAME_MAX:
        return jsonify(error="wrong username or password"), 401
    username = username.strip()
    key = f"{request.remote_addr}|{username.lower()}"
    if too_many_failures(key):
        return jsonify(error="too many failed attempts, try again in a few minutes"), 429
    user = web.conn().execute("SELECT * FROM users WHERE username=? AND is_active=1 AND is_external=0 AND provider='local'",
                          (username,)).fetchone()
    # check against a dummy hash for unknown users so timing does not reveal which usernames exist
    pw_hash = (user and user["password_hash"]) or generate_password_hash("x")
    if not check_password_hash(pw_hash, password) or user is None or not user["password_hash"]:
        note_failure(key)
        return jsonify(error="wrong username or password"), 401
    if password_ended(user):  # only this password sign-in ends: TU Delft SSO keeps working
        return jsonify(error=f"Your password sign-in ended on {user['password_until']}. Ask an administrator to extend it."), 403
    con = web.conn()
    con.execute("UPDATE users SET last_login=? WHERE id=?", (web.now(), user["id"]))
    con.commit()
    start_session(con, user["id"])
    return jsonify(user=user_public(user))


@routes.post("/logout")
def logout():
    session.clear()
    session[SSO_CHECKED] = True  # signed out: no silent sign-in on the next visit to /login
    return jsonify(ok=True)


def view_as_target(con, admin, uid):
    """The account `admin` may view the site as, or None (feature off, not an admin, themself, or no active account)."""
    if not env_bool("VIEW_AS") or not admin or not admin["is_admin"] or uid == admin["id"]:
        return None
    return con.execute("SELECT * FROM users WHERE id=? AND is_active=1 AND is_external=0 AND provider!='log'",
                       (uid,)).fetchone()


@routes.post("/api/view-as/<int:uid>")
def start_view_as(uid):
    web.session_required()
    admin = g.real_user or g.user
    target = view_as_target(web.conn(), admin, uid)
    if target is None:
        abort(404)
    session["view_as"] = uid
    current_app.logger.warning("view as: admin %s (%s) started viewing as user %s (%s)",
                       admin["id"], admin["username"], target["id"], target["username"])
    return jsonify(user=user_public(target))


@routes.post("/api/view-as/stop")
def stop_view_as():
    web.session_required()
    if session.pop("view_as", None) is not None and g.real_user:
        current_app.logger.warning("view as: admin %s (%s) stopped viewing as user %s (%s)",
                           g.real_user["id"], g.real_user["username"], g.user["id"], g.user["username"])
    return jsonify(ok=True)


@routes.get("/account")
def account_page():
    return web.send_page("account.html")


@routes.post("/api/account/password")
def change_password():
    web.session_required()
    if g.user["provider"] != "local" or not g.user["password_hash"]:
        return jsonify(error="Passwords for this account are managed by its identity provider."), 403
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify(error="send a JSON object"), 400
    current, password = body.get("current_password"), body.get("password")
    if not isinstance(current, str) or not isinstance(password, str) or not 10 <= len(password) <= 1024:
        return jsonify(error="new password must be 10–1024 characters"), 400
    key = ("password-change", g.user["id"])
    if too_many_failures(key):
        return jsonify(error="Too many attempts. Try again in five minutes."), 429
    if len(current) > 1024 or not check_password_hash(g.user["password_hash"], current):
        note_failure(key)
        return jsonify(error="Current password is incorrect."), 403
    con = web.conn()
    con.execute("UPDATE users SET password_hash=? WHERE id=?",
                (generate_password_hash(password), g.user["id"]))
    con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL",
                (web.now(), g.user["id"]))
    session["key"] = end_sessions(con, g.user["id"])  # signs out the other browsers, not this one
    con.commit()
    return jsonify(ok=True)


@routes.post("/api/account/sign-out-everywhere")
def sign_out_everywhere():
    """End all browser sessions of the account, this one too. API keys stay."""
    web.session_required()
    con = web.conn()
    end_sessions(con, g.user["id"])
    con.commit()
    return logout()


@routes.get("/api/keys")
def list_keys():
    web.session_required()
    con = web.conn()
    drop_expired_keys(con, g.user["id"])
    con.commit()
    rows = con.execute("SELECT id, name, prefix, created_at, last_used_at, read_only, expires_at, scopes FROM api_keys"
                       " WHERE user_id=? ORDER BY id DESC", (g.user["id"],))
    return jsonify([key_json(r) for r in rows])


def key_json(row):
    """A key for the lists: scopes is a list, or null for an old full key (shown as full (old))."""
    return dict(row, read_only=bool(row["read_only"]), scopes=scopes.of_key(row["scopes"], row["read_only"]))


def set_key_scopes(con, key_id, user_id, body, is_admin):
    """Narrow a key to the scopes in body; a key never gets a scope it did not have."""
    row = con.execute("SELECT * FROM api_keys WHERE id=? AND user_id=?", (key_id, user_id)).fetchone()
    if row is None:
        return jsonify(error="no such key"), 404
    try:
        new = scopes.parse(body.get("scopes"), is_admin)
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    if not scopes.narrower(new, scopes.of_key(row["scopes"], row["read_only"]), is_admin):
        return jsonify(error="a key can only be narrowed; create a new key for more scopes"), 400
    con.execute("UPDATE api_keys SET scopes=?, read_only=? WHERE id=?", (" ".join(new), int(new == ["read"]), key_id))
    con.commit()
    return jsonify(ok=True, scopes=new)


@routes.post("/api/keys")
def create_key():
    web.session_required()
    body = request.get_json(silent=True) or {}
    name = (body.get("name") or "").strip()
    if not name or len(name) > 60:
        return jsonify(error="give the key a name (max 60 characters)"), 400
    read_only = body.get("read_only", False)
    if type(read_only) is not bool:
        return jsonify(error="read_only must be true or false"), 400
    is_admin = bool(g.user["is_admin"])
    if "scopes" in body:
        try:
            chosen = scopes.parse(body["scopes"], is_admin)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
    else:  # without scopes only read (read_only is accepted for older scripts; it makes no difference now)
        chosen = ["read"]
    read_only = chosen == ["read"]
    con = web.conn()
    drop_expired_keys(con, g.user["id"])
    if con.execute("SELECT COUNT(*) FROM api_keys WHERE user_id=?", (g.user["id"],)).fetchone()[0] >= MAX_KEYS:
        con.commit()
        return jsonify(error=f"at most {MAX_KEYS} keys per user"), 400
    key = API_KEY_PREFIX + secrets.token_urlsafe(32)
    cur = con.execute("INSERT INTO api_keys (user_id, name, key_hash, prefix, created_at, read_only, scopes)"
                      " VALUES (?,?,?,?,?,?,?)", (g.user["id"], name, hashlib.sha256(key.encode()).hexdigest(),
                                                  key[:10], web.now(), int(read_only), " ".join(chosen)))
    con.commit()
    return jsonify(id=cur.lastrowid, name=name, key=key, read_only=read_only, scopes=chosen)


@routes.put("/api/keys/<int:key_id>")
def narrow_key(key_id):
    """Narrow one of your keys: {"scopes": [...]}, a subset of what it has (an old full key: scopes.old_full)."""
    web.session_required()
    return set_key_scopes(web.conn(), key_id, g.user["id"], request.get_json(silent=True) or {}, bool(g.user["is_admin"]))


@routes.post("/api/keys/revoke-all")
def revoke_all_keys():
    """Revoke the user's keys from script (browser) logins, or with include_manual also those made on the account
    page. The former also with an API key, so the Python and MATLAB clients can do it; include_manual needs a
    browser session, so a leaked one-week key cannot delete the long-lived keys."""
    include_manual = (request.get_json(silent=True) or {}).get("include_manual", False)
    if type(include_manual) is not bool:
        return jsonify(error="include_manual must be true or false"), 400
    if include_manual and g.via_key:
        return jsonify(error="revoking the keys made on the account page needs a signed-in browser"), 403
    con = web.conn()
    cur = con.execute("DELETE FROM api_keys WHERE user_id=?" + ("" if include_manual else " AND expires_at IS NOT NULL"),
                      (g.user["id"],))
    con.commit()
    return jsonify(revoked=cur.rowcount)


@routes.post("/api/keys/revoke-this")
def revoke_this_key():
    """Revoke the API key this request is made with: the sign-out of a script, for a key with any scope."""
    if not g.via_key:
        return jsonify(error="this revokes the API key of the request; use the account page in a browser"), 400
    con = web.conn()
    con.execute("DELETE FROM api_keys WHERE id=?", (g.user["key_id"],))
    con.commit()
    return jsonify(revoked=1)


MAX_KEYS = 20


def drop_expired_keys(con, user_id):
    con.execute("DELETE FROM api_keys WHERE user_id=? AND expires_at IS NOT NULL AND expires_at <= ?", (user_id, web.now()))


# Browser login for scripts (RFC 8628 device authorization): the client gets a secret device code it polls with and
# a short user code it shows; the user opens /cli-login?code=<user code> in a signed-in browser, compares the code
# and approves. The next poll then receives a new API key that expires after CLI_KEY_DAYS. The device
# code never appears in a URL, so browser history and server logs cannot be used to collect the key.
# The key gets scopes.LOGIN_SCOPES, or only the module key scope the client asked for (LOGDB_KEY_SCOPES, modules).
CLI_LOGIN_SECONDS, CLI_POLL_SECONDS, CLI_KEY_DAYS = 600, 5, 7
CLI_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ"  # no vowels (no words), no look-alike digits


def iso_in(seconds):
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%SZ")


def normal_user_code(code):
    code = "".join(c for c in (code or "").upper() if c.isalnum())
    return f"{code[:4]}-{code[4:]}" if len(code) == 8 else None


def cli_error(code, description, status=400):
    return jsonify(error=code, error_description=description), status


def no_role_for(con, scope, user_id):
    """Why this person cannot get a key with the scope a script asked for (None: the usual scopes), or None."""
    if scope is None or web.MODULES.may_have_key_scope(con, user_id, scope):
        return None
    return f"your account does not have the admin role for {scope}"


@routes.post("/api/cli-login")
def cli_login_start():
    """Start a browser login for a script; the client shows user_code and opens verification_uri_complete. scope
    (optional): one module key scope, which is then all the key may do."""
    if too_many_failures(f"cli|{request.remote_addr}"):
        return cli_error("slow_down", "too many logins from this address, try again in a few minutes", 429)
    note_failure(f"cli|{request.remote_addr}")  # counts every start: at most MAX_FAILURES per window and address
    body = request.get_json(silent=True) or request.form
    client = " ".join(str(body.get("client") or "script").split())[:80] or "script"
    scope = body.get("scope") or None
    if scope is not None and (not isinstance(scope, str) or scope not in web.MODULES.key_scopes):
        return cli_error("invalid_scope", "unknown scope; leave it out for the usual scopes")
    con = web.conn()
    con.execute("DELETE FROM cli_logins WHERE expires_at <= ?", (web.now(),))
    device_code = secrets.token_urlsafe(32)
    for _ in range(5):
        user_code = normal_user_code("".join(secrets.choice(CLI_CODE_ALPHABET) for _ in range(8)))
        try:
            con.execute("INSERT INTO cli_logins (device_hash, user_code, client, address, created_at, expires_at, scope)"
                        " VALUES (?,?,?,?,?,?,?)", (hashlib.sha256(device_code.encode()).hexdigest(), user_code,
                                                  client, request.remote_addr, web.now(), iso_in(CLI_LOGIN_SECONDS),
                                                  scope))
            break
        except sqlite3.IntegrityError:
            continue
    else:
        return cli_error("server_error", "could not create a login code", 503)
    con.commit()
    base = request.host_url.rstrip("/")
    return jsonify(device_code=device_code, user_code=user_code, verification_uri=f"{base}/cli-login",
                   verification_uri_complete=f"{base}/cli-login?{urlencode({'code': user_code})}",
                   expires_in=CLI_LOGIN_SECONDS, interval=CLI_POLL_SECONDS)


@routes.post("/api/cli-login/token")
def cli_login_token():
    """Poll for the key of a browser login; RFC 8628 errors until the user has approved it, then the key once."""
    body = request.get_json(silent=True) or request.form
    device_code = body.get("device_code")
    if not isinstance(device_code, str) or not device_code:
        return cli_error("invalid_request", "device_code is required")
    con = web.conn()
    row = con.execute("SELECT * FROM cli_logins WHERE device_hash=?",
                      (hashlib.sha256(device_code.encode()).hexdigest(),)).fetchone()
    if row is None or row["status"] == "used":
        return cli_error("invalid_grant", "unknown or already used login")
    if row["expires_at"] <= web.now():
        return cli_error("expired_token", "the login expired; start a new one")
    if row["status"] == "denied":
        return cli_error("access_denied", "the login was denied in the browser")
    stamp = web.now()
    too_fast = row["polled_at"] and (datetime.fromisoformat(stamp[:-1]) - datetime.fromisoformat(
        row["polled_at"][:-1])).total_seconds() < CLI_POLL_SECONDS - 1
    con.execute("UPDATE cli_logins SET polled_at=? WHERE id=?", (stamp, row["id"]))
    con.commit()
    if too_fast:
        return cli_error("slow_down", f"poll at most every {CLI_POLL_SECONDS} s")
    if row["status"] == "pending":
        return cli_error("authorization_pending", "waiting for approval in the browser")
    user = con.execute("SELECT * FROM users WHERE id=? AND is_active=1 AND is_external=0",
                       (row["user_id"],)).fetchone()
    if user is None:
        return cli_error("access_denied", "the approving account is disabled")
    refused = no_role_for(con, row["scope"], user["id"])  # the role may be gone since the approval
    if refused:
        return cli_error("access_denied", refused)
    # claim the approved login first, so two polls at the same moment cannot both receive a key
    if con.execute("UPDATE cli_logins SET status='used' WHERE id=? AND status='approved'",
                   (row["id"],)).rowcount != 1:
        con.rollback()
        return cli_error("invalid_grant", "unknown or already used login")
    name = f"Login: {row['client']}"[:60]
    drop_expired_keys(con, user["id"])
    # a new login of the same program on the same computer replaces its previous key
    con.execute("DELETE FROM api_keys WHERE user_id=? AND name=? AND expires_at IS NOT NULL", (user["id"], name))
    if con.execute("SELECT COUNT(*) FROM api_keys WHERE user_id=?", (user["id"],)).fetchone()[0] >= MAX_KEYS:
        con.rollback()
        return cli_error("access_denied", f"at most {MAX_KEYS} API keys per user; revoke one on the account page")
    key = API_KEY_PREFIX + secrets.token_urlsafe(32)
    expires = iso_in(CLI_KEY_DAYS * 86400)
    con.execute("INSERT INTO api_keys (user_id, name, key_hash, prefix, created_at, read_only, expires_at, scopes)"
                " VALUES (?,?,?,?,?,0,?,?)", (user["id"], name, hashlib.sha256(key.encode()).hexdigest(), key[:10],
                                              web.now(), expires, row["scope"] or " ".join(scopes.LOGIN_SCOPES)))
    con.commit()
    return jsonify(access_token=key, token_type="Bearer", expires_in=CLI_KEY_DAYS * 86400, expires_at=expires,
                   user=user_public(user))


@routes.get("/cli-login")
def cli_login_page():
    return web.send_page("cli-login.html")


def pending_cli_login(con, user_code):
    """The pending login with this user code, or 404 (with a failure count against guessing codes)."""
    limit = f"cli-code|{g.user['id']}"
    if too_many_failures(limit):
        abort(429)
    row = con.execute("SELECT * FROM cli_logins WHERE user_code=? AND status='pending' AND expires_at > ?",
                      (normal_user_code(user_code) or "", web.now())).fetchone()
    if row is None:
        note_failure(limit)
        abort(404)
    return row


@routes.get("/api/cli-login/<user_code>")
def cli_login_info(user_code):
    web.session_required()
    row = pending_cli_login(web.conn(), user_code)
    age = datetime.now(timezone.utc) - datetime.fromisoformat(row["created_at"][:-1]).replace(tzinfo=timezone.utc)
    return jsonify(user_code=row["user_code"], client=row["client"], address=row["address"],
                   created_at=row["created_at"], age_s=max(0, int(age.total_seconds())),
                   expires_at=row["expires_at"], key_days=CLI_KEY_DAYS, scope=row["scope"],
                   does=web.MODULES.key_scopes.get(row["scope"], {}).get("does"),  # in words, for a module key scope
                   refused=no_role_for(web.conn(), row["scope"], g.user["id"]))


@routes.post("/api/cli-login/<user_code>")
def cli_login_decide(user_code):
    """Approve or deny a pending login in the signed-in browser: ``{"approve": true}``. JSON only, so another site
    cannot submit it as a form."""
    web.session_required()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or type(body.get("approve")) is not bool:
        return jsonify(error="approve must be true or false"), 400
    con = web.conn()
    row = pending_cli_login(con, user_code)
    refused = no_role_for(con, row["scope"], g.user["id"]) if body["approve"] else None
    if refused:
        return jsonify(error=refused), 403
    con.execute("UPDATE cli_logins SET status=?, user_id=? WHERE id=? AND status='pending'",
                ("approved" if body["approve"] else "denied", g.user["id"], row["id"]))
    con.commit()
    return jsonify(ok=True, approved=body["approve"])


@routes.delete("/api/keys/<int:key_id>")
def delete_key(key_id):
    web.session_required()
    con = web.conn()
    cur = con.execute("DELETE FROM api_keys WHERE id=? AND user_id=?", (key_id, g.user["id"]))
    con.commit()
    if cur.rowcount == 0:
        return jsonify(error="no such key"), 404
    return jsonify(ok=True)


@routes.route("/api/account/email", methods=["GET", "PUT"])
def account_email():
    """Which email notifications this person gets (see mail.py)."""
    con = web.conn()
    if request.method == "PUT":
        choices = (request.get_json(silent=True) or {}).get("modes")
        if not isinstance(choices, dict):
            return jsonify(error="send modes as {kind: mode}"), 400
        try:
            with db.write_lock, con:
                con.execute("BEGIN IMMEDIATE")
                mail.set_preferences(con, g.user, choices)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
    return jsonify(enabled=mail.enabled(), email=g.user["email"], kinds=mail.preferences(con, g.user),
                   modes=mail.MODE_LABELS, groups=mail.GROUPS)


@routes.post("/api/account/email/test")
def account_email_test():
    web.admin_required()
    if not mail.enabled():
        return jsonify(error="Email is not set up on this server (LOGDB_SMTP_HOST)."), 400
    if not g.user["email"]:
        return jsonify(error="Your account has no email address."), 400
    try:
        mail.send_test(g.user)
    except Exception as exc:  # noqa: BLE001 - show the relay's answer to the admin
        return jsonify(error=f"Sending failed: {exc}"), 502
    return jsonify(ok=True, email=g.user["email"])


def lookup_setup(token):
    row = web.conn().execute(
        "SELECT t.id AS token_id, t.expires_at, t.used_at, u.id AS user_id, u.username, u.display_name, u.is_active, u.provider "
        "FROM password_setup_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash=?",
        (hashlib.sha256(token.encode()).hexdigest(),)).fetchone()
    if (row is None or row["used_at"] or not row["is_active"] or row["expires_at"] <= web.now()
            or row["provider"] not in ("local", "log")):
        return None
    return row


@routes.get("/setup/<token>")
def setup_page(token):
    return web.send_page("setup.html")


@routes.get("/api/setup/<token>")
def setup_info(token):
    row = lookup_setup(token)
    if row is None:
        return jsonify(error="This link is no longer valid. Ask an admin for a new one."), 400
    return jsonify(username=row["username"], display_name=row["display_name"] or row["username"])


@routes.post("/api/setup/<token>")
def setup_password(token):
    row = lookup_setup(token)
    if row is None:
        return jsonify(error="This link is no longer valid. Ask an admin for a new one."), 400
    password = (request.get_json(silent=True) or {}).get("password") or ""
    if not isinstance(password, str) or not 10 <= len(password) <= 1024:
        return jsonify(error="password must be 10–1024 characters"), 400
    con = web.conn()
    con.execute(
        "UPDATE users SET password_hash=?, provider=CASE WHEN provider='log' THEN 'local' ELSE provider END WHERE id=?",
        (generate_password_hash(password), row["user_id"]))
    con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL", (web.now(), row["user_id"]))
    end_sessions(con, row["user_id"])
    con.commit()
    return jsonify(ok=True, username=row["username"])
