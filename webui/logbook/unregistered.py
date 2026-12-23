"""Outdoor flights whose aircraft is not in the fleet list (so without a serial number): the mark in the Logbook, its
notice and the dialog Register the aircraft (static/unregistered.js), Home and a part of the pre-flight reminder email.

app.py adds the routes (web.Routes), marks the logbook rows (apply) and queues the reminders with the pre-flight ones.
"""
from datetime import datetime, timedelta, timezone

from flask import abort, g, jsonify, request

from catalogs import categories
from core import mail
from fleet import recording_links
from logbook import flights, home, incomplete
import web

routes = web.Routes()

REMIND_DAYS = 30  # asked for this long after the flight, or after the upload when the date is not known
ADMIN_DAYS = 14  # flights still open this many days later show on administrators' Home


# ---- Which flights

def day_of(row):
    """The day of the flight, or None when it is not known."""
    day = row.get("takeoff_utc") if row.get("date_ok") else None
    return (day or row.get("date_override") or "")[:10] or None


def state_of(row):
    """'outdoor': a real outdoor flight of ours, under the EU rules, without a fleet aircraft; 'unknown': the same, but
    without a category (its date is not known), so it may have been indoors; None: nothing to register. A flight without
    GPS and without a location counts as indoor (categories.py), so it is not asked about."""
    if row["source_type"] != "telemetry" or row.get("drone_id") is not None or not home.real_flight(row):
        return None
    if not row.get("operator_own", True) or row.get("category") == "indoor":
        return None
    day = day_of(row)
    if day and day < categories.EU_RULES_FROM:
        return None
    return "outdoor" if row.get("category") else "unknown"


def apply(rows):
    """Add unregistered (see state_of) to logbook rows, after their category and tags."""
    for row in rows:
        row["unregistered"] = state_of(row)


def open_entries(con, older_than_days=0):
    """(row, day, {uploader ids}) of the flights this person sees that need an aircraft: at most REMIND_DAYS and at least
    older_than_days old. day is that of the flight, or of the upload when its date is not known. Flights that wait for a
    requested aircraft are left out. Reads the logbook with unlinked aircraft, also when it hides them."""
    today = datetime.now(timezone.utc).date()
    first = (today - timedelta(days=REMIND_DAYS)).isoformat()
    last = (today - timedelta(days=older_than_days)).isoformat()
    rows = [r for r in web.app_py.logbook_rows(copy=False) if r.get("unregistered")]
    ids = [s["flight_id"] for r in rows for s in r["sources"]]
    logs, own = incomplete.uploads(con, ids), recording_links.recordings(con, ids)
    waiting = recording_links.waiting(con)
    out = []
    for r in rows:
        sources = [s["flight_id"] for s in r["sources"] if s["flight_id"] in logs]
        uploads = {uid: at for i in sources for uid, at in logs[i]["uploads"].items()}
        day = day_of(r) or max(uploads.values(), default="")[:10]
        if not first <= day <= last or any((own[i]["log_id"], own[i]["ac_id"]) in waiting for i in sources):
            continue
        out.append((r, day, set(uploads) - {None}))
    return out


def with_boards(con, rows):
    """{flight id: other unlinked flights of this person's logbook on the same autopilot board, not already chosen}."""
    unlinked = [r for r in web.app_py.logbook_rows(copy=False)
                if r["source_type"] == "telemetry" and r.get("drone_id") is None]
    own = recording_links.recordings(con, [s["flight_id"] for r in unlinked for s in r["sources"]])
    boards_of = lambda r: {own[s["flight_id"]]["board"] for s in r["sources"] if s["flight_id"] in own} - {None}  # noqa: E731
    count = {}
    for r in unlinked:
        for board in boards_of(r):
            count[board] = count.get(board, 0) + 1
    return {r["flight_id"]: max((count[board] - 1 for board in boards_of(r)), default=0) for r in rows}


def short(row, day, role):
    return dict(flight_id=row["flight_id"], flight_ids=[s["flight_id"] for s in row["sources"]], outdoor=row["unregistered"] == "outdoor",
                takeoff_utc=row.get("takeoff_utc") if row.get("date_ok") else None, day=day, aircraft=row.get("aircraft"),
                place=row.get("takeoff_place"), project_id=row.get("project_id"), role=role)


def missing(con):
    """The signed-in person's flights to register: they are the PIC or uploaded one of the logs, and may change the
    flight. Oldest first."""
    me, out = g.user["id"], []
    for row, day, uploaders in open_entries(con):
        is_pic = (row.get("pic_user") or {}).get("id") == me
        if row.get("can_edit_project") and (is_pic or me in uploaders):
            out.append(short(row, day, "PIC" if is_pic else "Uploader"))
    return sorted(out, key=lambda e: e["day"])


def overdue(con):
    """Administrators' Home: flights still open ADMIN_DAYS days later, with the names of their PICs and uploaders."""
    if not g.user["is_admin"]:
        return None
    entries = open_entries(con, ADMIN_DAYS)
    names = dict(con.execute("SELECT id, COALESCE(display_name, username) FROM users").fetchall())
    people = set()
    for row, _, uploaders in entries:
        pic = row.get("pic_user") or {}
        people |= {names[uid] for uid in uploaders | {pic.get("id")} if uid in names}
        if not pic.get("id") and row.get("pic"):  # a PIC written in the log but not linked to an account
            people.add(row["pic"])
    return dict(flights=len(entries), days=ADMIN_DAYS, names=sorted(people, key=str.lower))


# ---- The dialog

def request_projects(con):
    """The projects this person may ask a new aircraft for."""
    return [dict(id=p["id"], name=p["name"])
            for p in con.execute("SELECT id, name FROM projects WHERE archived_at IS NULL ORDER BY name").fetchall()
            if web.app_py.role_on(con, p["id"]) in web.app_py.ADD_ROLES]


@routes.get("/api/unregistered-flights")
def unregistered_flights():
    """The signed-in person's flights to register, with the aircraft to choose from; ?overdue=1 (administrators): everyone's
    that are still open ADMIN_DAYS days later."""
    con = web.conn()
    if request.args.get("overdue"):
        if not g.user["is_admin"]:
            abort(403)
        entries = [short(row, day, None) for row, day, _ in open_entries(con, ADMIN_DAYS)]
        entries.sort(key=lambda e: e["day"])
    else:
        entries = missing(con)
    if not entries:
        return jsonify(flights=[], drones=[], projects=[])
    others = with_boards(con, entries_rows(con, entries))
    for entry in entries:
        entry["board_flights"] = others.get(entry["flight_id"], 0)
    return jsonify(flights=entries, drones=flights.drone_choices(con), projects=request_projects(con))


def entries_rows(con, entries):
    wanted = {e["flight_id"] for e in entries}
    return [r for r in web.app_py.logbook_rows(copy=False) if r.get("flight_id") in wanted]


# ---- The reminder (queued by app.queue_preflight_reminders)

def mail_part(entries):
    """The part of the reminder about flights without a fleet aircraft, with a link each to register it."""
    lines = []
    for e in entries:
        when = f"{e['takeoff_utc'][:16].replace('T', ' ')} UTC" if e["takeoff_utc"] else "date unknown"
        link = mail.link(f"/?unregistered={e['flight_id']}")
        lines.append(f"- {when} · {e['aircraft'] or 'aircraft'} · {e['place'] or 'no location'}: [Register the aircraft…]({link})")
    one = len(entries) == 1
    return (f"The aircraft of {'this flight' if one else f'these {len(entries)} flights'} is not in the fleet list. Every aircraft "
            "flown outdoors needs a serial number. Choose the aircraft, request a new one, or say that it was flown "
            "indoors.\n\n" + "\n".join(lines))
