"""Flights that miss a date or location: the Logbook notice, the Complete your flights dialog (static/incomplete.js),
the Home card and the reminder email to the people who uploaded them.

app.py adds the routes (web.Routes) and queues the reminders in the daily mail run.
"""
from datetime import datetime, timedelta, timezone
import re

from flask import abort, g, jsonify, request

from core import mail
import web

routes = web.Routes()

LOCATION_DAYS = 30  # a missing or unknown location is asked for this long after the upload; a missing date always
REMIND_EVERY = 7  # days between reminders while flights stay open
ADMIN_DAYS = 14  # flights still open this many days later show on administrators' Home (missing_info.py)
MAIL_LINES = 20  # flights listed in one mail; the dialog shows them all


def uploads(con, flight_ids):
    """{flight id: {log_id, undated, uploads: {user id: uploaded_at}}} of logged flights, co-uploaders included."""
    out = {}
    for i in range(0, len(flight_ids), 500):
        chunk = flight_ids[i:i + 500]
        marks = ",".join("?" * len(chunk))
        for x in con.execute(
                "SELECT f.id, l.id AS log_id, l.start_utc, l.date_override, l.uploaded_by, l.uploaded_at FROM flights f"
                f" JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id WHERE f.id IN ({marks})", chunk):
            out[x["id"]] = dict(log_id=x["log_id"], uploads={x["uploaded_by"]: x["uploaded_at"] or ""},
                                undated=not x["date_override"] and web.app_py.clock_implausible(x["start_utc"]))
        for x in con.execute(
                "SELECT f.id, u.user_id, u.uploaded_at FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                f" JOIN log_uploaders u ON u.log_id=a.log_id WHERE f.id IN ({marks})", chunk):
            out[x["id"]]["uploads"].setdefault(x["user_id"], x["uploaded_at"] or "")
    return out


def location_gap(r):
    """'none': no GPS and no location set on the flight or its project; 'unknown': GPS puts the takeoff outside every
    known location; None when there is a location (motion capture counts as one)."""
    if r.get("takeoff_place"):
        return None
    return "unknown" if r.get("location_gps") else "none"


def open_entries(con, location_days=LOCATION_DAYS):
    """(row, sources, needs the date, location gap) of the logged flights this person sees that miss something. Short or
    uncertain flights are included; simulations, ground tests and entries hidden by a tag are not. location_days None: a
    location however long ago the upload was."""
    cutoff = "" if location_days is None else (datetime.now(timezone.utc) - timedelta(days=location_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = [r for r in web.app_py.logbook_rows(copy=False)
            if r["source_type"] == "telemetry" and (not r.get("date_ok") or location_gap(r))
            and r.get("verdict") != "ground" and not (r.get("simulation") or {}).get("detected") and not r.get("tags_hidden")]
    logs = uploads(con, [s["flight_id"] for r in rows for s in r["sources"]])
    for r in rows:
        sources = [logs[s["flight_id"]] for s in r["sources"] if s["flight_id"] in logs]
        recent = any(at >= cutoff for s in sources for at in s["uploads"].values())
        date, gap = not r.get("date_ok"), location_gap(r) if recent else None
        if date or gap:
            yield r, sources, date, gap


def everyones(con, older_than_days=0, location_days=LOCATION_DAYS):
    """[(row, {uploader ids}, [logs to date], location gap)] for administrators: the entries that miss something, last
    uploaded at least older_than_days ago. As in missing, a location is only missed when there is one to choose."""
    until = (datetime.now(timezone.utc) - timedelta(days=older_than_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    has_places, out = bool(web.app_py.origin_places(con)), []
    for r, sources, date, gap in open_entries(con, location_days):
        uploads = {uid: at for s in sources for uid, at in s["uploads"].items()}
        logs = sorted({s["log_id"] for s in sources if s["undated"]}) if date else []
        gap = gap if has_places else None
        if (logs or gap) and max(uploads.values(), default="") <= until:
            out.append((r, set(uploads) - {None}, logs, gap))
    return out


def overdue(con):
    """The entries of everyones on administrators' Home: still open ADMIN_DAYS days later, without indoor flights (no GPS
    and no location counts as indoor, categories.py). Their uploaders and PIC are still asked about those."""
    return [entry for entry in everyones(con, ADMIN_DAYS) if entry[0].get("category") != "indoor"]


def short(r, logs, gap, uploaded_at=None):
    return dict(flight_id=r["flight_id"], flight_ids=[s["flight_id"] for s in r["sources"]], date_log_ids=logs, location=gap,
                takeoff_utc=(r.get("takeoff_utc") or r.get("date_override")) if r.get("date_ok") else None,
                aircraft=r.get("aircraft"), duration_s=r.get("duration_s"), uploaded_at=uploaded_at)


def missing(con, uploaded_since=None):
    """(flights, places): the entries the signed-in person uploaded or is the PIC of, and may complete, and the locations
    they may choose. Without any location to choose, locations are not asked for. Newest entry first."""
    me, out = g.user["id"], []
    places = web.app_py.origin_places(con)
    for r, sources, date, gap in open_entries(con):
        if not r.get("can_edit_comment"):
            continue
        mine = [s["uploads"][me] for s in sources if me in s["uploads"]]
        if not mine and (r.get("pic_user") or {}).get("id") != me:
            continue
        if uploaded_since and not any(at >= uploaded_since for at in mine):
            continue
        logs = sorted({s["log_id"] for s in sources if s["undated"]}) if date else []
        gap = gap if places else None
        if not logs and not gap:
            continue
        out.append(short(r, logs, gap, max(mine, default=None)))
    out.sort(key=lambda e: -e["flight_id"])
    return out, places


@routes.get("/api/incomplete-flights")
def incomplete_flights():
    """The signed-in person's flights without a date or location; ?since= limits them to logs uploaded since then.
    ?overdue=1 (administrators): everyone's on administrators' Home (missing_info.py)."""
    if request.args.get("overdue"):
        if not g.user["is_admin"]:
            abort(403)
        con = web.conn()
        late = [short(r, logs, gap) for r, _, logs, gap in overdue(con)]
        return jsonify(flights=sorted(late, key=lambda e: -e["flight_id"]), places=web.app_py.origin_places(con))
    since = request.args.get("since") or None
    if since and not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", since):
        return jsonify(error="since must be a UTC time like 2026-01-31T12:00:00Z"), 400
    flights, places = missing(web.conn(), since)
    return jsonify(flights=flights, places=places if flights else [])


def mail_line(e):
    seconds = round(e["duration_s"] or 0)
    parts = [f"[{e['flight_id']}]({mail.link('/flight/' + str(e['flight_id']))})", e["aircraft"] or "aircraft"]
    if e["takeoff_utc"]:
        when = e["takeoff_utc"][:16].replace("T", " ")
        parts.append(when + " UTC" if len(when) > 10 else when)  # a log without a clock has only the day set by hand
    parts.append(f"{seconds // 60}m {seconds % 60:02d}s")
    needs = ["date"] if e["date_log_ids"] else []
    if e["location"]:
        needs.append("location" if e["location"] == "none" else "location (takeoff is outside every known location)")
    return f"- {' · '.join(parts)}: missing {' and '.join(needs)}"


def queue_reminders(con, today=None):
    """Daily (mail thread): remind the uploaders (not the PIC) of flights without a date or location, the morning after
    the upload and then weekly while any stays open, one mail per person."""
    today = today or datetime.now(timezone.utc).date()
    users = {u["id"]: u for u in con.execute(
        "SELECT * FROM users WHERE is_active=1 AND is_external=0 AND COALESCE(email, '')!=''").fetchall()}

    def seen_by(user, read):
        with web.app_py.app.test_request_context("/"):
            g.user, g.via_key, g.key_scopes, g.real_user = user, False, None, None
            return read()

    # one pass as an administrator finds the uploaders concerned, then each one's own view decides
    admin = next((u for u in users.values() if u["is_admin"]), None)
    if admin is None:
        return
    concerned = seen_by(admin, lambda: {uid for _, sources, _, _ in open_entries(con) for s in sources for uid in s["uploads"]})
    for uid in sorted(u for u in concerned if u in users):
        due = [e for e in seen_by(users[uid], lambda: missing(con)[0])
               if e["uploaded_at"] is not None and e["uploaded_at"][:10] < today.isoformat()]
        if not due:
            continue
        new = any(not con.execute("SELECT 1 FROM mail_sent_keys WHERE key=?",
                                  (f"{uid}:incomplete:f{e['flight_id']}",)).fetchone() for e in due)
        last = con.execute("SELECT MAX(created_at) FROM mail_sent_keys WHERE key LIKE ?",
                           (f"{uid}:incomplete:day:%",)).fetchone()[0]
        if not new and last is not None and last[:10] > (today - timedelta(days=REMIND_EVERY)).isoformat():
            continue
        n = len(due)
        lines = [mail_line(e) for e in due[:MAIL_LINES]]
        if n > MAIL_LINES:
            lines.append(f"- and {n - MAIL_LINES} more")
        text = (f"{'A flight' if n == 1 else f'{n} flights'} you uploaded {'misses' if n == 1 else 'miss'} a date or location. "
                f"Fill in what is missing in the logbook, for several flights at once:\n\n" + "\n".join(lines))
        if mail.notify(con, uid, "incomplete", f"Complete your flights: {n} without a date or location", text,
                       "/?incomplete=all", key=f"incomplete:day:{today.isoformat()}"):
            for e in due:
                con.execute("INSERT OR IGNORE INTO mail_sent_keys(key, created_at) VALUES (?,?)",
                            (f"{uid}:incomplete:f{e['flight_id']}", mail.now()))
    con.commit()
