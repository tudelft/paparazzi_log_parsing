"""Outdoor operations: plan and book outdoor flights in the Agenda. Off unless LOGDB_OPERATIONS=1 (agenda module).

The fixed agenda item Outdoor operations (booking_things.kind='operations') is created when the switch is on and
cannot be deleted. A booking of it is a *slot* at a bookable location (places.bookable); several teams share one slot
(operation_teams: PIC, projects, optional crew and aircraft, goal). Joining adds a team for the whole slot; when the
last team leaves, the slot is removed. Slots may overlap. Who may book or join follows the item's qualification
rules (booking_thing_rules): holders of a current approved qualification of a listed type, each type booking
directly or needing approval; without rules anyone may book. Administrators and the item's approvers decide waiting
teams (in the agenda and the People approval queue) and book without approval.

Plan flight shows the flight area with its ground risk buffer (ground_risk.py, 1:1: as wide as the planned maximum
height; the location's default area and maximum height unless the team draws or sets its own; a warning when it does
not stay inside the location; the drone zones it overlaps, uas_zones.py), the weather forecast for the slot, red/green checks of the crew's qualifications and
the aircraft on that date, whether the slot lies in the Dutch daylight period (UDP, daylight.py), and a NOTAM check (a link from LOGDB_NOTAM_URL, a tick and a reference); these are stored
with the team
as they were when it booked (operation_teams.preparation). The slot itself is a bookings row: its status stays
'approved' while a team has not been rejected (team approval is separate), so the ordinary booking queue never lists
it; the generic booking endpoints refuse the operations item.
"""
import concurrent.futures
import datetime
import json
import re
import threading
import time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import abort, g, has_request_context, jsonify, redirect, request

import categories
import choices
import daylight
import db
import ground_risk
import home
import links
import mail
import operators
import uas_zones
import weather
from config import env, env_bool
from qualifications import has_qualification

from . import bookings, schema, supersaas
from .bookings import BookingError, person_name, utc_now, when

ITEM_NAME = "Outdoor operations"
MAX_GOAL = 500
MAX_REFERENCE = 200
MAX_CREW = 10
MAX_DRONES = 10
MATCH_MARGIN = datetime.timedelta(minutes=30)  # flights this long before or after a slot still belong to it
REMIND_BEFORE = datetime.timedelta(hours=12)  # a slot still not booked this long before its deadline: reminder
BOOKING_TAGS = ("{place}", "{provider}", "{date}", "{start}", "{end}", "{book_by}", "{teams}", "{booker}",
                "{reference}", "{request}")


def enabled():
    return env_bool("OPERATIONS") and bookings.enabled()


def ensure_item(con):
    """The fixed Outdoor operations item, created the first time it is needed while the switch is on (an item
    already called that becomes it). Returns its id. Outside a transaction it takes the write lock itself."""
    row = con.execute("SELECT id FROM booking_things WHERE kind='operations'").fetchone()
    if row:
        return row["id"]
    if con.in_transaction:
        return _create_item(con)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT id FROM booking_things WHERE kind='operations'").fetchone()
        return row["id"] if row else _create_item(con)


def _create_item(con):
    named = con.execute("SELECT id FROM booking_things WHERE name=?", (ITEM_NAME,)).fetchone()
    if named:
        con.execute("UPDATE booking_things SET kind='operations', type_id=NULL, needs_approval=0 WHERE id=?",
                    (named["id"],))
        return named["id"]
    order = con.execute("SELECT COALESCE(MIN(sort_order), 0) - 1 FROM booking_things").fetchone()[0]
    return con.execute("INSERT INTO booking_things(name, description, colour, sort_order, kind) VALUES (?,?,?,?,?)",
                       (ITEM_NAME, "Plan and book outdoor flights", schema.item_colour(con), order, "operations")).lastrowid


def item(con):
    return con.execute(bookings.ITEM_SQL + " WHERE t.kind='operations'").fetchone()


def is_operations(row):
    return row is not None and "kind" in row.keys() and row["kind"] == "operations"


def rules(con, thing_id):
    return [dict(r) for r in con.execute(
        "SELECT r.type_id, r.needs_approval, t.name FROM booking_thing_rules r"
        " JOIN qualification_types t ON t.id=r.type_id WHERE r.thing_id=? ORDER BY t.sort_order, t.name", (thing_id,))]


def rule_for(con, thing_id, user_id):
    """'direct', 'approval' or None (may not book): from the person's current qualifications and the item's rules.
    Without rules everyone books directly; one type that books directly is enough."""
    listed = rules(con, thing_id)
    if not listed:
        return "direct"
    held = [r for r in listed if has_qualification(con, user_id, r["type_id"])]
    if not held:
        return None
    return "direct" if any(not r["needs_approval"] for r in held) else "approval"


def save_rules(con, thing_id, raw):
    """[{type_id, needs_approval}] for the operations item."""
    if not isinstance(raw, list) or len(raw) > 20:
        raise BookingError("rules must be a list of at most 20 qualification types.")
    parsed = {}
    for r in raw:
        if not isinstance(r, dict) or type(r.get("type_id")) is not int or type(r.get("needs_approval", False)) is not bool:
            raise BookingError("Each rule needs a qualification type and needs_approval true or false.")
        if not con.execute("SELECT 1 FROM qualification_types WHERE id=?", (r["type_id"],)).fetchone():
            raise BookingError("No such qualification.")
        parsed[r["type_id"]] = int(r.get("needs_approval", False))
    con.execute("DELETE FROM booking_thing_rules WHERE thing_id=?", (thing_id,))
    con.executemany("INSERT INTO booking_thing_rules(thing_id, type_id, needs_approval) VALUES (?,?,?)",
                    [(thing_id, t, n) for t, n in parsed.items()])


def qualification_on(con, user_id, type_id, day):
    """The person's approved qualification of a type that is valid on `day` (the one valid longest), else the one
    that ended last before it (to say it expired), as (row, valid)."""
    rows = con.execute("SELECT number, valid_from, valid_until FROM qualification_submissions WHERE user_id=?"
                       " AND type_id=? AND status='approved'", (user_id, type_id)).fetchall()
    valid = [r for r in rows if (r["valid_from"] or "") <= day and (r["valid_until"] is None or r["valid_until"] >= day)]
    if valid:
        return max(valid, key=lambda r: r["valid_until"] or "9999"), True
    ended = [r for r in rows if r["valid_until"] and r["valid_until"] < day]
    return (max(ended, key=lambda r: r["valid_until"]), False) if ended else (None, False)


def checks(con, thing_id, day, pic_id, crew_ids, drone_ids):
    """Red/green rows for a planned flight on `day`: the PIC and crew's qualifications of the rule types, and the
    aircraft's fleet status. [{who, what, ok, detail}]"""
    types = rules(con, thing_id)
    out = []
    for uid in [pic_id, *crew_ids]:
        name = person_name(con, uid) + (" (PIC)" if uid == pic_id else "")
        found = False
        for t in types:
            row, valid = qualification_on(con, uid, t["type_id"], day)
            if row is None:
                continue
            found = found or valid
            until = f"until {row['valid_until']}" if row["valid_until"] else "no end date"
            number = f"No. {row['number']} · " if row["number"] else ""
            out.append(dict(who=name, what=t["name"], ok=valid,
                            detail=number + until if valid else f"ended {row['valid_until']}, before {day}"))
        if uid == pic_id and types and not found:
            out.append(dict(who=name, what=" or ".join(t["name"] for t in types), ok=False,
                            detail=f"none valid on {day}"))
    for drone_id in drone_ids:
        d = con.execute("SELECT name, status FROM drones WHERE id=?", (drone_id,)).fetchone()
        if d:
            status = d["status"] or ""
            out.append(dict(who=d["name"], what="fleet status", ok=status in ("", "Ready"),
                            detail=status or "not set"))
    return out


def forecast(con, place_id, start, end):
    row = con.execute("SELECT shape FROM places WHERE id=?", (place_id,)).fetchone()
    try:
        lat, lon = home.place_centre(row["shape"])
        return weather.forecast_window(lat, lon, start, end, zone().key)
    except weather.WeatherError as exc:
        return {"hours": [], "note": str(exc)}
    except (KeyError, IndexError, TypeError, ValueError):
        return {"hours": [], "note": "The location has no usable position."}


def place_geometry(con, place_id):
    """{id, name, shape, max_height_m, flight_area, booking} of a location, for the map, the buffer and the external
    booking notice (booking: {mode, provider, lead_hours, mail_to} when it is booked elsewhere, else None)."""
    r = con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone()
    booking = dict(mode=r["booking_mode"], provider=r["booking_provider"], lead_hours=r["booking_lead_hours"],
                   mail_to=r["booking_mail_to"]) if r["booking_mode"] == "mail" else None
    if r["booking_mode"] == "supersaas":  # the picker's map, and whether you may open it logged in (Book there)
        booking = dict(mode="supersaas", provider=r["booking_provider"], lead_hours=r["booking_lead_hours"],
                       has_map=r["supersaas_map"] is not None,
                       can_book=bool(getattr(g, "user", None)) and supersaas.is_booker(con, place_id, g.user))
    return dict(id=r["id"], name=r["name"], shape=json.loads(r["shape"]), max_height_m=r["max_height_m"],
                flight_area=json.loads(r["flight_area"]) if r["flight_area"] else None, booking=booking,
                operator_id=r["operator_id"], category=r["category"], authorisation_id=r["authorisation_id"])


def parse_booking_settings(body, row):
    """The external booking settings of a location from PUT /api/admin/places (missing keys keep `row`'s):
    (mode, provider, lead_hours, mail_to, mail_text); ValueError when invalid. By mail needs the mailbox and a text;
    SuperSaaS's own settings: parse_supersaas_settings."""
    import training
    get = lambda key: body[key] if key in body else row[key]  # noqa: E731
    mode, provider, lead, to, text = (get("booking_mode"), get("booking_provider"), get("booking_lead_hours"),
                                      get("booking_mail_to"), get("booking_mail_text"))
    if mode not in ("none", "mail", "supersaas"):
        raise ValueError("booking_mode must be none, mail or supersaas.")
    if not isinstance(provider, str) or len(provider.strip()) > 80 or not isinstance(text, str) or len(text) > 5000:
        raise ValueError("Who books it is at most 80 characters and the mail at most 5000.")
    if lead is not None and (type(lead) is not int or not 0 <= lead <= 720):
        raise ValueError("Book at least: a whole number of hours (0 to 720).")
    try:
        to = training.addresses_field(to or "")
    except training.TrainingError as exc:
        raise ValueError(str(exc)) from exc
    if mode == "mail" and not (to and text.strip()):
        raise ValueError("Booking by mail needs the mailbox and the mail text.")
    return mode, provider.strip(), lead, to, text.strip()


def supersaas_from_body(con, body, place_id):
    """A location's SuperSaaS settings from PUT /api/admin/places (or its Test) as a dict (cfg, see
    supersaas.settings_of); missing keys keep the stored ones. Keys: supersaas_page (the schedule page address), supersaas_login,
    supersaas_checksum (empty keeps the stored one), supersaas_name, supersaas_mobile, supersaas_block_minutes,
    supersaas_fields and supersaas_form (text, see supersaas.parse_fields and parse_questions) and optionally
    supersaas_schedule_id (else read from the page when the page is new). ValueError when invalid."""
    old = supersaas.settings_of(con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone())
    page = body.get("supersaas_page")
    account, schedule = supersaas.parse_page(page) if page or not old.get("account") \
        else (old["account"], old["schedule"])
    login = body.get("supersaas_login", old.get("login") or "")
    checksum = (body.get("supersaas_checksum") or "").strip() or old.get("checksum") or ""
    if not isinstance(login, str) or not login.strip() or len(login) > 200:
        raise ValueError("Enter the SuperSaaS login the checksum belongs to.")
    if not re.fullmatch(r"[0-9a-fA-F]{32}", checksum):
        raise ValueError("The checksum is the 32-character MD5 hash from the location.")
    minutes = body.get("supersaas_block_minutes", old.get("block_minutes") or 120)
    if type(minutes) is not int or not 15 <= minutes <= 720:
        raise ValueError("A block lasts 15 to 720 minutes.")
    fields = supersaas.parse_fields(body["supersaas_fields"]) if "supersaas_fields" in body \
        else json.loads(old.get("fields") or "[]")
    questions = supersaas.parse_questions(body["supersaas_form"]) if "supersaas_form" in body \
        else json.loads(old.get("questions") or "[]")
    name, mobile = body.get("supersaas_name", old.get("booking_name") or ""), body.get("supersaas_mobile", old.get("mobile") or "")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 50 or not isinstance(mobile, str) \
            or len(mobile.strip()) > 31:
        raise ValueError("Enter the name on a booking (at most 50 characters); the mobile number is at most 31.")
    cfg = dict(place_id=place_id, account=account, schedule=schedule, login=login.strip(),
               checksum=checksum.lower(), block_minutes=minutes,
               fields=json.dumps(fields), booking_name=name.strip(), mobile=mobile.strip(), questions=json.dumps(questions),
               schedule_id=body.get("supersaas_schedule_id") if "supersaas_schedule_id" in body else (
                   old.get("schedule_id") if (account, schedule) == (old.get("account"), old.get("schedule")) else None))
    if "supersaas_map" in body:  # a data: URL of an image, or null to remove it
        cfg["map"], cfg["map_type"] = parse_map(body["supersaas_map"])
    else:
        cfg["map"], cfg["map_type"] = old.get("map"), old.get("map_type")
    if cfg["schedule_id"] is None:
        try:
            cfg["schedule_id"] = supersaas.schedule_id(cfg)
        except supersaas.SuperSaasError as exc:
            raise ValueError(f"Could not read the schedule's number: {exc}") from None
    if type(cfg["schedule_id"]) is not int or not 0 < cfg["schedule_id"] < 10**9:
        raise ValueError("The schedule number is a whole number.")
    return cfg


MAP_TYPES = ("image/png", "image/jpeg", "image/webp")


def parse_map(raw):
    """(bytes, type) from a data: URL of a PNG, JPEG or WebP image of at most 2 MB; (None, None) for null."""
    import base64
    if raw is None:
        return None, None
    m = re.fullmatch(r"data:(image/[a-z]+);base64,([A-Za-z0-9+/=\s]+)", raw if isinstance(raw, str) else "")
    if not m or m[1] not in MAP_TYPES:
        raise ValueError("The map is a PNG, JPEG or WebP image.")
    data = base64.b64decode(m[2])
    if len(data) > 2_000_000:
        raise ValueError("The map is at most 2 MB.")
    return data, m[1]


def parse_supersaas_settings(con, body, place_id, cfg=None):
    """Save a location's SuperSaaS settings from PUT /api/admin/places with booking_mode supersaas, in the caller's
    transaction (cfg: supersaas_from_body's, read before it; bookers: account ids). Another mode keeps them for later.
    ValueError when invalid."""
    if body.get("booking_mode") != "supersaas":
        return
    cfg = cfg or supersaas_from_body(con, body, place_id)
    cols = [k for k in supersaas.COLUMNS if k in cfg]
    con.execute(f"UPDATE places SET {', '.join(supersaas.COLUMNS[k] + '=?' for k in cols)} WHERE id=?",
                (*(cfg[k] for k in cols), place_id))
    if "bookers" in body:
        ids = body["bookers"]
        if not isinstance(ids, list) or len(ids) > 200 or any(type(i) is not int for i in ids):
            raise ValueError("bookers must be a list of account ids.")
        for i in ids:
            if not con.execute("SELECT 1 FROM users WHERE id=? AND is_active=1 AND is_external=0", (i,)).fetchone():
                raise ValueError("Bookers must be active accounts.")
        con.execute("DELETE FROM place_bookers WHERE place_id=?", (place_id,))
        con.executemany("INSERT INTO place_bookers(place_id, user_id) VALUES (?,?)", [(place_id, i) for i in set(ids)])


def supersaas_settings(con, place):
    """A location's (places row) SuperSaaS settings for its Edit location dialog (administrators): never the checksum
    itself; None when never set."""
    r = supersaas.settings_of(place)
    if not r["account"]:
        return None
    return dict(page=supersaas.schedule_url(r), schedule_id=r["schedule_id"], login=r["login"],
                checksum_set=bool(r["checksum"]), block_minutes=r["block_minutes"],
                fields=supersaas.fields_text(supersaas.fields_of(r)), name=r["booking_name"], mobile=r["mobile"],
                form=supersaas.questions_text(supersaas.questions_of(r)), form_brief=supersaas.answers_brief(r),
                has_map=r["map"] is not None,
                bookers=[x[0] for x in con.execute("SELECT user_id FROM place_bookers WHERE place_id=?", (r["place_id"],))])


def test_supersaas(cfg):
    """What the settings reach (for Test): {schedule_id, fields: [names], blocks, bookings} or {error}."""
    today = datetime.datetime.now(zone()).date()
    try:
        rows = []
        for i in range(14):  # the first days with free blocks show the fields and blocks
            rows = supersaas.free(cfg, (today + datetime.timedelta(days=i)).isoformat(), fresh=True)
            if rows:
                break
        ours = supersaas.our_bookings(cfg, today.isoformat())
    except supersaas.SuperSaasError as exc:
        return dict(error=str(exc))
    return dict(schedule_id=cfg["schedule_id"], fields=list(dict.fromkeys(r["field"] for r in rows)),
                blocks=sorted({r["start"][11:] for r in rows}), bookings=len(ours))


def local_time(t, hours=0):
    """A local agenda time (YYYY-MM-DDTHH:MM) moved by `hours`."""
    return (datetime.datetime.strptime(t, bookings.TIME_FORMAT) + datetime.timedelta(hours=hours)).strftime(
        bookings.TIME_FORMAT)


def booking_mail(con, booking_id, event, was=None):
    """(subject, body, reply-to) of a mail about a slot's external booking to the location's mailbox. event:
    request, change (was: the old time), joined, left, cancelled or reminder. The location's own text (tags filled in)
    is in a request, change and reminder; every mail ends with a fixed "Request details:" block for mail flows."""
    r = con.execute(
        "SELECT b.id, b.starts_at, b.ends_at, b.user_id, s.*, p.name AS place, p.booking_provider, p.booking_mail_text,"
        " p.country,"
        " COALESCE(u.display_name,u.username) AS booker, u.email FROM bookings b JOIN operation_slots s ON s.booking_id=b.id"
        " JOIN places p ON p.id=s.place_id JOIN users u ON u.id=b.user_id WHERE b.id=?", (booking_id,)).fetchone()
    teams = [f"{t['pic']} ({', '.join([*(p['name'] for p in projects_of(con, t['id'])), *(d['name'] for d in drones_of(con, t['id']))]) or 'no project'})"
             for t in con.execute(
                 "SELECT o.id, COALESCE(u.display_name,u.username) AS pic FROM operation_teams o"
                 " JOIN users u ON u.id=o.pic_id WHERE o.booking_id=? AND o.status='approved' ORDER BY o.id", (booking_id,))]
    span = when(r["starts_at"], r["ends_at"])
    values = {"{place}": r["place"], "{provider}": r["booking_provider"] or "-", "{date}": r["starts_at"][:10],
              "{start}": r["starts_at"][11:], "{end}": r["ends_at"][11:],
              "{book_by}": (r["book_by"] or "-").replace("T", " "), "{teams}": "; ".join(teams) or "-",
              "{booker}": r["booker"], "{reference}": f"S{r['id']}", "{request}": event}
    text = r["booking_mail_text"]
    for key in BOOKING_TAGS:
        text = text.replace(key, values[key])
    ref = f" (booking number {r['external_ref']})" if r["external_ref"] else ""
    intro = {"request": "", "change": f"Changed: this slot is now {span} (was {was}). Please change the booking{ref}.",
             "joined": f"Another team joined this slot{ref}; the teams are listed below.",
             "left": f"A team left this slot{ref}; the teams are listed below.",
             "cancelled": f"Cancelled: this slot is no longer needed. Please cancel the booking{ref}.",
             "reminder": f"Reminder: this slot is not booked yet. It must be booked by {values['{book_by}']}."}[event]
    details = "\n".join(" ".join(line.split()) for line in [
        "Request details:", f"Type: {event}", f"Location: {r['place']}", f"Booked at: {values['{provider}']}",
        f"Date: {values['{date}']}", f"Start: {values['{start}']}", f"End: {values['{end}']}",
        f"Book by: {values['{book_by}']}",
        # the times are the agenda's: say in which zone only for a location in another country than that zone's
        *([f"Time zone: {zone().key}"] if r["country"] and r["country"] != zone_country() else []),
        f"Teams: {values['{teams}']}", f"Booked by: {r['booker']}",
        f"Email: {r['email'] or '-'}", f"Booking number: {r['external_ref'] or '-'}", f"Reference: S{r['id']}"])
    subject = {"request": "Booking request", "change": "Booking change", "joined": "Booking update",
               "left": "Booking update", "cancelled": "Booking cancelled", "reminder": "Not booked yet"}[event]
    parts = [intro, text if event in ("request", "change", "reminder") else "", details]
    return f"{subject}: {r['place']}, {span}", "\n\n".join(x for x in parts if x), r["email"] or None


def blocks_text(blocks):
    """Blocks or bookings ([{field, start, end}]) for the booking log: '21 Dec Testveld 8 08:30–12:30, ...' (one time per
    field and day for consecutive blocks)."""
    out = []
    for b in sorted(blocks, key=lambda b: (b["start"][:10], b.get("field", ""), b["start"])):
        day = datetime.date.fromisoformat(b["start"][:10]).strftime("%-d %b")
        last = out[-1] if out else None
        if last and (last[0], last[1], last[3]) == (day, b.get("field", ""), b["start"]):
            last[3] = b.get("end") or b["start"]
        else:
            out.append([day, b.get("field", ""), b["start"], b.get("end") or b["start"]])
    return ", ".join(f"{d} {f} {s[11:]}–{e[11:]}".replace("  ", " ") for d, f, s, e in out)


def log_booking(con, place_id, booking_id, action, blocks="", refs="", reason=""):
    """One line of the location booking log (Statistics, administrators); who caused it is the signed-in user of the
    request, if any (the worker logs without one). In the caller's transaction."""
    actor = g.user["id"] if has_request_context() and getattr(g, "user", None) else None
    con.execute("INSERT INTO location_booking_log(created_at, place_id, booking_id, action, blocks, refs, reason, actor_id)"
                " VALUES (?,?,?,?,?,?,?,?)", (utc_now(), place_id, booking_id, action, blocks, refs, reason, actor))


def external_event(con, booking_id, event, was=None, was_start=None):
    """Keep a slot's external booking up to date after a change (in the caller's transaction). A slot at a location
    booked by mail asks for the booking when it gets its first approved team (status requested); after that the
    mailbox hears of joins, leaves, a new time (requested again) and the cancellation (before the slot is removed)."""
    r = con.execute("SELECT s.*, b.starts_at, b.ends_at, p.booking_mode, p.booking_lead_hours, p.booking_mail_to FROM operation_slots s"
                    " JOIN bookings b ON b.id=s.booking_id JOIN places p ON p.id=s.place_id WHERE s.booking_id=?",
                    (booking_id,)).fetchone()
    if r is None:
        return
    approved = con.execute("SELECT COUNT(*) FROM operation_teams WHERE booking_id=? AND status='approved'",
                           (booking_id,)).fetchone()[0]
    book_by = local_time(r["starts_at"], -r["booking_lead_hours"]) if r["booking_lead_hours"] is not None else None
    if r["external"] == "supersaas" or (r["external"] is None and r["booking_mode"] == "supersaas"):
        supersaas_event(con, booking_id, event, approved, book_by, was, was_start)
        return
    def send(kind):
        subject, body, reply_to = booking_mail(con, booking_id, kind, was)
        mail.queue_access(con, r["booking_mail_to"], subject, body, reply_to=reply_to, copies=False, kind="booking")
    if r["external"] is None:
        if r["booking_mode"] == "mail" and r["booking_mail_to"] and approved and event != "cancelled":
            con.execute("UPDATE operation_slots SET external='mail', external_status='requested', requested_at=?,"
                        " book_by=? WHERE booking_id=?", (utc_now(), book_by, booking_id))
            send("request")
            log_booking(con, r["place_id"], booking_id, "requested", slot_text(r),
                        reason=f"Plan approved: request mailed to {r['booking_mail_to']}")
        return
    if not r["booking_mail_to"]:
        return
    if event == "moved":
        con.execute("UPDATE operation_slots SET external_status='requested', book_by=?, reminded_at=NULL"
                    " WHERE booking_id=?", (book_by, booking_id))
        send("change")
        log_booking(con, r["place_id"], booking_id, "requested", slot_text(r),
                    reason=f"Time changed (was {was}): change mailed to {r['booking_mail_to']}")
    elif event in ("joined", "left", "cancelled"):
        send(event)
        if event == "cancelled":
            log_booking(con, r["place_id"], booking_id, "cancelled", slot_text(r),
                        r["external_ref"] or "", f"Slot cancelled: cancellation mailed to {r['booking_mail_to']}")


def supersaas_event(con, booking_id, event, approved, book_by, was=None, was_start=None):
    """external_event for a location booked through SuperSaaS (in the caller's transaction). Its first approved team
    makes the slot requested: the SuperSaaS worker then books its ticked blocks (book_supersaas), or the bookers are
    mailed when none were ticked. A new time (was_start: the old start) moves the blocks as far as the start moved
    (a longer or shorter slot keeps them), cancels the bookings no moved block uses (those named with the slot's
    reference; others only outside the new time), and books again; a cancelled slot has its bookings there cancelled
    (supersaas_cancels). Joins and leaves need nothing there."""
    slot = con.execute("SELECT s.*, b.starts_at, b.ends_at FROM operation_slots s JOIN bookings b ON b.id=s.booking_id"
                       " WHERE s.booking_id=?", (booking_id,)).fetchone()
    found, blocks = json.loads(slot["supersaas_found"]), json.loads(slot["supersaas_blocks"])
    if slot["external"] is None:
        if approved and event != "cancelled":
            con.execute("UPDATE operation_slots SET external='supersaas', external_status='requested', requested_at=?,"
                        " book_by=? WHERE booking_id=?", (utc_now(), book_by, booking_id))
            if blocks:
                supersaas.wake()
            else:  # nothing ticked (e.g. SuperSaaS could not be read while planning): a booker books it
                mail_bookers(con, booking_id, "request")
            log_booking(con, slot["place_id"], booking_id, "requested", blocks_text(blocks) or slot_text(slot),
                        reason="Plan approved" + ("" if blocks else ": nothing ticked, bookers mailed"))
        return
    if event == "moved":
        moved = blocks
        if blocks:  # the ticked blocks keep their place in the slot: shifted as far as its start moved
            hours = (datetime.datetime.strptime(slot["starts_at"], bookings.TIME_FORMAT) - datetime.datetime.strptime(
                was_start or slot["starts_at"], bookings.TIME_FORMAT)).total_seconds() / 3600
            moved = [dict(b, start=local_time(b["start"], hours), end=local_time(b["end"], hours)) for b in blocks]
            moved = [b for b in moved if slot["starts_at"][:10] <= b["start"][:10] <= slot["ends_at"][:10]]
            con.execute("UPDATE operation_slots SET supersaas_blocks=?, supersaas_attempted=NULL, supersaas_error=NULL"
                        " WHERE booking_id=?", (json.dumps(moved), booking_id))
        queue_cancels(con, slot["place_id"], [b for b in found if not supersaas.covered(b, moved) and (
            b.get("ref") == booking_id or not (b["start"] < slot["ends_at"] and b["end"] > slot["starts_at"]))], booking_id)
        con.execute("UPDATE operation_slots SET external_status='requested', external_ref=NULL, book_by=?,"
                    " reminded_at=NULL WHERE booking_id=?", (book_by, booking_id))
        if not blocks:
            mail_bookers(con, booking_id, "change", was)
        supersaas.wake()
        log_booking(con, slot["place_id"], booking_id, "requested", blocks_text(moved) or slot_text(slot),
                    reason=("Blocks changed" if was == when(slot["starts_at"], slot["ends_at"]) else f"Time changed (was {was})")
                    + ("" if blocks else ": bookers mailed"))
    elif event == "cancelled":
        queue_cancels(con, slot["place_id"], found, booking_id)
        con.execute("UPDATE operation_slots SET external=NULL, external_status=NULL, external_ref=NULL,"
                    " supersaas_found='[]' WHERE booking_id=?", (booking_id,))
        supersaas.wake()


def slot_text(r):
    """A slot's time for the booking log, from a row with starts_at and ends_at."""
    return blocks_text([dict(field="", start=r["starts_at"], end=r["ends_at"])])


def queue_cancels(con, place_id, found, booking_id=None):
    con.executemany("INSERT INTO supersaas_cancels(place_id, external_id, start, created_at, booking_id, field, end)"
                    " VALUES (?,?,?,?,?,?,?)", [(place_id, b["id"], b["start"], utc_now(), booking_id, b.get("field", ""),
                                                 b.get("end")) for b in found if b.get("id")])


def fields_ref(found):
    """The fields of our bookings, as the slot's external_ref (shown as Booked · …)."""
    return ", ".join(dict.fromkeys(b["field"] for b in found)) or None


def supersaas_mail(con, booking_id, event, was=None):
    """(subject, body, path) of a mail to the bookers about a slot: request, change, cancelled, reminder or failed."""
    r = con.execute("SELECT b.starts_at, b.ends_at, b.thing_id, s.book_by, s.external_ref, p.name AS place,"
                    " p.booking_provider, COALESCE(u.display_name,u.username) AS planner, s.supersaas_blocks AS blocks,"
                    " s.supersaas_error AS error FROM bookings b JOIN operation_slots s ON s.booking_id=b.id"
                    " JOIN places p ON p.id=s.place_id JOIN users u ON u.id=b.user_id WHERE b.id=?",
                    (booking_id,)).fetchone()
    span, at = when(r["starts_at"], r["ends_at"]), r["booking_provider"] or "the location"
    blocks = json.loads(r["blocks"] or "[]")
    wanted = "; ".join(f"{b['field']} {b['start'][11:]}–{b['end'][11:]}" for b in blocks) or "any free field"
    teams = [f"{t['pic']}" + (f" ({', '.join(d['name'] for d in drones_of(con, t['id']))})" if drones_of(con, t["id"]) else "")
             + (f": {t['goal']}" if t["goal"] else "")
             for t in con.execute("SELECT o.id, o.goal, COALESCE(u.display_name,u.username) AS pic FROM operation_teams o"
                                  " JOIN users u ON u.id=o.pic_id WHERE o.booking_id=? AND o.status='approved'"
                                  " ORDER BY o.id", (booking_id,))]
    intro = {"request": f"{r['planner']} planned an outdoor flight at {r['place']} for {span}. Please book it at {at}.",
             "change": f"The slot at {r['place']} is now {span} (was {was}). Please change the booking at {at}"
                       + (f" ({r['external_ref']})." if r["external_ref"] else "."),
             "cancelled": f"The slot at {r['place']} for {span} was cancelled, but it is booked at {at}"
                          f" ({r['external_ref'] or '?'}). Please cancel it there.",
             "reminder": f"The slot at {r['place']} for {span} is not booked at {at} yet.",
             "failed": f"The logbook could not book everything at {at} for the slot at {r['place']}, {span}:"
                       f" {r['error'] or 'see the slot'}."}[event]
    lines = [intro, "", f"Fields and blocks: {wanted}", f"Teams: {'; '.join(teams) or '-'}"]
    if r["book_by"] and event != "cancelled":
        lines.append(f"Book by: {r['book_by'].replace('T', ' ')}")
    lines.append("Open the slot: Book there opens the booking page logged in, Try again lets the logbook book it again."
                 " The logbook finds bookings made there by itself.")
    subject = {"request": "Please book", "change": "Booking change", "cancelled": "Please cancel",
               "reminder": "Not booked yet", "failed": "Not booked"}[event]
    return f"{subject}: {r['place']}, {span}", "\n".join(lines), f"/agenda?item={r['thing_id']}&slot={booking_id}"


def mail_bookers(con, booking_id, event, was=None, skip=None):
    """Mail the location's bookers (kind external_booking, which each can turn off); when none gets it, the
    administrators' notices do, so a request is never lost."""
    subject, body, path = supersaas_mail(con, booking_id, event, was)
    place_id = con.execute("SELECT place_id FROM operation_slots WHERE booking_id=?", (booking_id,)).fetchone()[0]
    key = {"reminder": f"supersaas:{booking_id}:reminder", "failed": f"supersaas:{booking_id}:failed:{utc_now()}"}.get(
        event, f"supersaas:{booking_id}:{event}:{was or ''}")
    sent = sum(mail.notify(con, uid, "external_booking", subject, body, path, key=key)
               for uid in supersaas.bookers(con, place_id) if uid != skip)
    if not sent:
        mail.notify_admins(con, subject, body, path, key=key, skip=skip)


def sync_supersaas(con, place_id=None, booking_id=None, force=False):
    """Find our bookings at SuperSaaS locations again: each slot that has not ended gets the bookings named with its
    reference (S<slot>, see supersaas.booking_name), and those without one that overlap it (operation_slots.supersaas_found); a requested slot is booked (external_ref: the fields) when they hold every ticked
    block, requested again when not. One agenda call per location; a location is looked at again after SYNC_EVERY seconds (SYNC_OPEN for one
    slot that is opened or still requested), or now with force. Errors are kept quiet (the next look tries again). Commits."""
    today = datetime.datetime.now(zone()).strftime(bookings.TIME_FORMAT)
    every = supersaas.SYNC_OPEN if booking_id else supersaas.SYNC_EVERY
    sql = ("SELECT s.booking_id, s.place_id, s.external, s.external_status, s.supersaas_checked_at AS checked_at,"
           " b.starts_at, b.ends_at,"
           " s.supersaas_blocks AS blocks"
           " FROM operation_slots s JOIN bookings b ON b.id=s.booking_id JOIN places p ON p.id=s.place_id"
           " WHERE p.booking_mode='supersaas' AND COALESCE(s.external, 'supersaas')='supersaas' AND b.ends_at>?"
           " AND b.status!='rejected'")
    args = [today]
    if place_id is not None:
        sql, args = sql + " AND s.place_id=?", args + [place_id]
    if booking_id is not None:
        sql, args = sql + " AND s.booking_id=?", args + [booking_id]
    slots = con.execute(sql, args).fetchall()
    ago = lambda seconds: (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=seconds)).strftime(  # noqa: E731
        "%Y-%m-%dT%H:%M:%SZ")
    cutoff, soon = ago(every), ago(supersaas.SYNC_OPEN)
    stale = {} if force else None
    for s in slots:  # a slot still being booked is looked at as often as an opened one
        if force or not s["checked_at"] or s["checked_at"] < (soon if s["external_status"] == "requested" else cutoff):
            stale = stale if stale is not None else {}
            stale.setdefault(s["place_id"], []).append(s)
    for pid, rows in (stale or {}).items():
        cfg = supersaas.config(con, pid)
        try:
            ours = supersaas.our_bookings(cfg, min(r["starts_at"] for r in rows)[:10])
        except supersaas.SuperSaasError:
            continue
        stamp = utc_now()
        for s in rows:
            ticked = json.loads(s["blocks"] or "[]")  # may reach outside the slot's time
            since = min([s["starts_at"]] + [t["start"] for t in ticked])
            until = max([s["ends_at"]] + [t["end"] for t in ticked])
            here = [supersaas.brief(b) for b in ours  # its reference, else (made by hand) the time
                    if supersaas.brief(b)["ref"] == s["booking_id"] or supersaas.brief(b)["ref"] is None
                    and str(b.get("start"))[:16] < until and str(b.get("finish"))[:16] > since]
            with db.write_lock:
                x = con.execute("SELECT external, external_status, supersaas_blocks FROM operation_slots WHERE booking_id=?",
                                (s["booking_id"],)).fetchone()
                if x is None:  # gone meanwhile
                    continue
                con.execute("UPDATE operation_slots SET supersaas_found=?, supersaas_checked_at=? WHERE booking_id=?",
                            (json.dumps(here), stamp, s["booking_id"]))
                done = bool(here) and all(supersaas.covered(b, here) for b in json.loads(x["supersaas_blocks"]))
                if x["external"]:  # booked: everything ticked is there (or anything, when nothing was ticked)
                    con.execute("UPDATE operation_slots SET external_status=?, external_ref=?,"
                                " booked_at=CASE WHEN ? AND booked_at IS NULL THEN ? ELSE booked_at END WHERE booking_id=?",
                                ("booked" if done else "requested", fields_ref(here), done, stamp, s["booking_id"]))
                    if done and x["external_status"] != "booked":
                        mail_booked(con, s["booking_id"], fields_ref(here))
                con.commit()


def parse_blocks(con, place_id, raw, start, end):
    """The SuperSaaS blocks ticked in Plan flight ([{field, start, end}]) for a slot from start to end, on its day(s)
    but not necessarily within its time (Plan flight warns); [] when the location is not booked through SuperSaaS or
    nothing was ticked. ValueError when invalid."""
    if not raw or not supersaas.config(con, place_id):
        return []
    if not isinstance(raw, list) or len(raw) > 60:
        raise ValueError("supersaas_blocks: at most 60 blocks.")
    out = []
    for b in raw:
        if not isinstance(b, dict) or not isinstance(b.get("field"), str) or not 0 < len(b["field"]) <= 80:
            raise ValueError("Each block has a field, start and end.")
        bs, be = (bookings.parse_time(b.get(k), "Block " + k).strftime(bookings.TIME_FORMAT) for k in ("start", "end"))
        if not (start[:10] <= bs[:10] <= end[:10]):
            raise ValueError("The ticked blocks must be on the plan's day.")
        if any(supersaas.key(o["field"]) == supersaas.key(b["field"]) and o["start"] < be and o["end"] > bs for o in out):
            raise ValueError("A block is ticked twice.")
        out.append(dict(field=b["field"], start=bs, end=be))
    return sorted(out, key=lambda b: (b["start"], b["field"]))


def book_supersaas(con, booking_id):
    """Book a requested slot's ticked blocks that are not booked yet (the SuperSaaS worker), once for each set of
    missing blocks: checks what is booked, books what is free through the schedule page with the location's name,
    mobile and form answers, checks again and keeps why anything is missing (operation_slots.supersaas_error, mailed to the
    bookers). A slot cancelled meanwhile has what was just booked cancelled again."""
    r = con.execute("SELECT s.place_id, s.external, s.external_status, b.starts_at, b.ends_at, b.status,"
                    " s.supersaas_blocks AS blocks, s.supersaas_attempted AS attempted,"
                    " COALESCE(u.display_name,u.username) AS booker"
                    " FROM operation_slots s JOIN bookings b ON b.id=s.booking_id LEFT JOIN users u ON u.id=b.user_id"
                    " WHERE s.booking_id=?",
                    (booking_id,)).fetchone()
    cfg = r and supersaas.config(con, r["place_id"])
    if not cfg or r["external"] != "supersaas" or r["external_status"] != "requested" or r["status"] == "rejected":
        return
    blocks = json.loads(r["blocks"] or "[]")
    sync_supersaas(con, booking_id=booking_id, force=True)
    found = json.loads(con.execute("SELECT supersaas_found FROM operation_slots WHERE booking_id=?",
                                   (booking_id,)).fetchone()[0])
    todo = [b for b in blocks if not supersaas.covered(b, found)]
    if not todo or json.dumps(todo) == r["attempted"]:
        return
    before = {b.get("id") for b in found}
    now = datetime.datetime.now(zone()).strftime(bookings.TIME_FORMAT)
    problems, sessions = {}, {}
    label = lambda b: f"{b['field']} {b['start'][11:]}–{b['end'][11:]}"  # noqa: E731
    for b in todo:
        try:
            if b["start"] <= now:
                problems[label(b)] = "has begun"
                continue
            day = b["start"][:10]
            row = next((f for f in supersaas.free(cfg, day, fresh=day not in sessions)
                        if supersaas.key(f["field"]) == supersaas.key(b["field"]) and f["start"] == b["start"]), None)
            if row is None:
                problems[label(b)] = "was taken"
                continue
            if day not in sessions:
                sessions[day] = supersaas.Session(cfg, day)
            sessions[day].book(row["resource_id"], row["start"], row["end"], supersaas.booking_name(cfg["booking_name"], booking_id, r["booker"]), cfg["mobile"],
                               supersaas.answers(cfg))
        except supersaas.SuperSaasError as exc:
            problems[label(b)] = f"could not be booked ({exc})"
    sync_supersaas(con, booking_id=booking_id, force=True)
    found = json.loads((con.execute("SELECT supersaas_found FROM operation_slots WHERE booking_id=?",
                                    (booking_id,)).fetchone() or ["[]"])[0])
    if not con.execute("SELECT 1 FROM bookings WHERE id=?", (booking_id,)).fetchone():  # cancelled meanwhile
        ours = supersaas.our_bookings(cfg, r["starts_at"][:10])
        with db.write_lock:
            queue_cancels(con, r["place_id"], [supersaas.brief(b) for b in ours if any(
                supersaas.covered(t, [supersaas.brief(b)]) for t in todo)], booking_id)
            con.commit()
        return
    missing = [b for b in todo if not supersaas.covered(b, found)]
    error = "; ".join(f"{label(b)} {problems.get(label(b), 'is not there after booking')}" for b in missing) or None
    with db.write_lock:
        con.execute("UPDATE operation_slots SET supersaas_attempted=?, supersaas_error=? WHERE booking_id=?",
                    (json.dumps(todo), error, booking_id))
        new = [b for b in found if b.get("id") not in before]
        if new:
            log_booking(con, r["place_id"], booking_id, "booked", blocks_text(new),
                        "no. " + ", ".join(str(b["id"]) for b in new))
        if error:
            mail_bookers(con, booking_id, "failed")
            log_booking(con, r["place_id"], booking_id, "not_booked", blocks_text(missing), error, "Bookers mailed")
        con.commit()


def cancel_supersaas(con):
    """Cancel the bookings of moved and cancelled slots (supersaas_cancels) through the schedule page; each is
    tried a few times, then the administrators are told to cancel it by hand."""
    now = datetime.datetime.now(zone()).strftime(bookings.TIME_FORMAT)
    for c in con.execute("SELECT * FROM supersaas_cancels WHERE tries<3 ORDER BY id").fetchall():
        place = con.execute("SELECT * FROM places WHERE id=?", (c["place_id"],)).fetchone()
        cfg = supersaas.settings_of(place) if place and place["supersaas_checksum"] else None
        error = None
        if cfg is None or c["start"] <= now:
            error = "gone"
        else:
            try:
                supersaas.Session(cfg, c["start"][:10]).cancel(c["external_id"])
                if any(b.get("id") == c["external_id"] for b in supersaas.our_bookings(cfg, c["start"][:10])):
                    error = "still there after cancelling"
            except supersaas.SuperSaasError as exc:
                error = str(exc)
        what = blocks_text([dict(field=c["field"], start=c["start"], end=c["end"] or c["start"])])
        with db.write_lock:
            if error in (None, "gone"):
                con.execute("DELETE FROM supersaas_cancels WHERE id=?", (c["id"],))
                if error is None:
                    log_booking(con, c["place_id"], c["booking_id"], "cancelled", what, f"no. {c['external_id']}")
            else:
                con.execute("UPDATE supersaas_cancels SET tries=tries+1, error=? WHERE id=?", (error, c["id"]))
                if c["tries"] + 1 >= 3:
                    log_booking(con, c["place_id"], c["booking_id"], "cancel_failed", what,
                                f"no. {c['external_id']}: {error}", "Administrators mailed to cancel it there")
                    place = con.execute("SELECT name FROM places WHERE id=?", (c["place_id"],)).fetchone()
                    mail.notify_admins(con, f"Please cancel: {place[0] if place else 'SuperSaaS'}, {c['start'].replace('T', ' ')}",
                                       f"The logbook could not cancel booking {c['external_id']} ({c['start'].replace('T', ' ')})"
                                       f" at SuperSaaS: {error}. Please cancel it there.", key=f"supersaas-cancel:{c['id']}")
            con.commit()


def supersaas_round(con):
    """One round of the SuperSaaS worker: cancel, book what is requested, look for our bookings now and then."""
    cancel_supersaas(con)
    today = datetime.datetime.now(zone()).strftime(bookings.TIME_FORMAT)
    for (bid,) in con.execute("SELECT s.booking_id FROM operation_slots s JOIN bookings b ON b.id=s.booking_id"
                              " JOIN places p ON p.id=s.place_id WHERE p.booking_mode='supersaas' AND s.external='supersaas'"
                              " AND s.external_status='requested' AND b.ends_at>? AND b.status!='rejected'"
                              " AND s.supersaas_blocks!='[]' ORDER BY b.starts_at", (today,)).fetchall():
        book_supersaas(con, bid)
    sync_supersaas(con)


_worker_started = False
LAST_ROUND = {"at": None, "error": None}  # the SuperSaaS worker's last round (UTC) and why it failed, for Statistics


def start_supersaas(connect_db):
    """The SuperSaaS worker thread: a round when woken (supersaas.wake) and every minute."""
    global _worker_started
    if _worker_started or not enabled():
        return
    _worker_started = True

    def loop():
        import logging
        while True:
            supersaas.WAKE.wait(60)
            supersaas.WAKE.clear()
            time.sleep(1)  # let the request that woke it commit first
            con = None
            try:
                con = connect_db()
                if con.execute("SELECT 1 FROM places WHERE booking_mode='supersaas'").fetchone() \
                        or con.execute("SELECT 1 FROM supersaas_cancels").fetchone():
                    supersaas_round(con)
                    LAST_ROUND.update(at=utc_now(), error=None)
            except Exception as exc:  # never let one problem stop the thread
                LAST_ROUND.update(at=utc_now(), error=str(exc)[:200])
                logging.getLogger(__name__).exception("SuperSaaS round failed")
                try:
                    con and con.rollback()
                except Exception:
                    pass
    threading.Thread(target=loop, daemon=True, name="supersaas").start()


def queue_booking_reminders(con, now=None):
    """Remind the location's mailbox and the administrators (a SuperSaaS location: its bookers) of slots still not
    booked REMIND_BEFORE before their deadline (or before the slot without one), once per slot. Run by the mail
    thread."""
    now = now or datetime.datetime.now(zone()).strftime(bookings.TIME_FORMAT)
    for r in con.execute(
            "SELECT s.booking_id, s.external, s.book_by, b.starts_at, b.ends_at, p.name AS place FROM operation_slots s"
            " JOIN bookings b ON b.id=s.booking_id JOIN places p ON p.id=s.place_id"
            " WHERE s.external_status='requested' AND s.reminded_at IS NULL AND b.ends_at>? AND b.status!='rejected'",
            (now,)).fetchall():
        due = local_time(r["book_by"] or r["starts_at"], -REMIND_BEFORE.total_seconds() / 3600)
        if now < due:
            continue
        con.execute("UPDATE operation_slots SET reminded_at=? WHERE booking_id=?", (utc_now(), r["booking_id"]))
        external_reminder(con, r)
    con.commit()


def external_reminder(con, r):
    if r["external"] == "supersaas":  # its bookers (the administrators when none gets it)
        mail_bookers(con, r["booking_id"], "reminder")
        return
    subject, body, reply_to = booking_mail(con, r["booking_id"], "reminder")
    to = con.execute("SELECT p.booking_mail_to FROM operation_slots s JOIN places p ON p.id=s.place_id"
                     " WHERE s.booking_id=?", (r["booking_id"],)).fetchone()[0]
    mail.queue_access(con, to, subject, body, reply_to=reply_to, copies=False, kind="booking")
    item_id = con.execute("SELECT thing_id FROM bookings WHERE id=?", (r["booking_id"],)).fetchone()[0]
    mail.notify_admins(con, subject, f"{r['place']}, {when(r['starts_at'], r['ends_at'])} is not booked yet"
                       + (f" (book by {r['book_by'].replace('T', ' ')})" if r["book_by"] else "")
                       + ". Enter the booking number in the slot once it is booked.",
                       f"/agenda?item={item_id}&slot={r['booking_id']}", key=f"booking-reminder:{r['booking_id']}")


def area_plan(place, height_m=None, flight_area=None):
    """The flight area and ground risk buffer of a team at a location: its own area and height, else the location's.
    {area, own_area, height_m, buffer_m, method, inside, margin_m}"""
    area = flight_area or place["flight_area"]
    height = height_m or place["max_height_m"]
    return dict(area=area, own_area=bool(flight_area), height_m=height,
                **ground_risk.assess(area, height, place["shape"]))


def parse_area_fields(body, place):
    """(height_m or None, own flight area or None) from a Plan flight body; the height at most the location's."""
    height = body.get("height_m")
    if height is not None and (type(height) is not int or not 1 <= height <= 1000):
        raise BookingError("The maximum height is a whole number of metres (1 to 1000).")
    if height and place["max_height_m"] and height > place["max_height_m"]:
        raise BookingError(f"At {place['name']} the maximum height is {place['max_height_m']} m.")
    try:
        area = ground_risk.parse_area(body.get("flight_area"))
    except ValueError as exc:
        raise BookingError(str(exc)) from exc
    return height, area


def team_rows(con, booking_id):
    return con.execute(
        "SELECT o.*, COALESCE(u.display_name,u.username) AS pic,"
        " COALESCE(c.display_name,c.username) AS creator FROM operation_teams o JOIN users u ON u.id=o.pic_id"
        " LEFT JOIN users c ON c.id=o.created_by WHERE o.booking_id=? ORDER BY o.id", (booking_id,)).fetchall()


def crew_of(con, team_id):
    return [dict(id=r[0], name=r[1]) for r in con.execute(
        "SELECT u.id, COALESCE(u.display_name,u.username) FROM operation_crew c JOIN users u ON u.id=c.user_id"
        " WHERE c.team_id=? ORDER BY 2", (team_id,))]


def projects_of(con, team_id):
    return [dict(id=r[0], name=r[1]) for r in con.execute(
        "SELECT p.id, p.name FROM operation_projects o JOIN projects p ON p.id=o.project_id WHERE o.team_id=?"
        " ORDER BY p.name COLLATE NOCASE", (team_id,))]


def drones_of(con, team_id):
    return [dict(id=r[0], name=r[1]) for r in con.execute(
        "SELECT d.id, d.name FROM operation_drones o JOIN drones d ON d.id=o.drone_id WHERE o.team_id=?"
        " ORDER BY d.name COLLATE NOCASE", (team_id,))]


def summaries(con, booking_ids):
    """{booking id: {place_id, place, teams, pending, pics}} for the agenda's slots (rejected teams not counted)."""
    out = {}
    if not booking_ids:
        return out
    marks = ",".join("?" * len(booking_ids))
    for r in con.execute(f"SELECT s.booking_id, s.place_id, p.name, s.external_status, s.external_ref FROM operation_slots s"
                         f" JOIN places p ON p.id=s.place_id"
                         f" WHERE s.booking_id IN ({marks})", booking_ids):
        out[r[0]] = dict(place_id=r[1], place=r[2], teams=0, pending=0, pics=[], external_status=r[3], external_ref=r[4])
    for r in con.execute(f"SELECT o.booking_id, o.status, COALESCE(u.display_name,u.username) FROM operation_teams o"
                         f" JOIN users u ON u.id=o.pic_id WHERE o.booking_id IN ({marks}) AND o.status!='rejected'"
                         f" ORDER BY o.id", booking_ids):
        s = out.get(r[0])
        if s:
            s["teams"] += 1
            s["pending"] += r[1] == "pending"
            s["pics"].append(r[2])
    return out


def sync_slot(con, booking_id):
    """After a team changed: the slot keeps its time while a team is not rejected (status approved), is 'rejected'
    when all are, and is removed without teams. Its description names the place and the teams' PICs."""
    teams = con.execute("SELECT o.status, COALESCE(u.display_name,u.username) FROM operation_teams o"
                        " JOIN users u ON u.id=o.pic_id WHERE o.booking_id=? ORDER BY o.id", (booking_id,)).fetchall()
    if not teams:
        con.execute("DELETE FROM bookings WHERE id=?", (booking_id,))
        return False
    place = con.execute("SELECT p.name FROM operation_slots s JOIN places p ON p.id=s.place_id WHERE s.booking_id=?",
                        (booking_id,)).fetchone()[0]
    live = [t for t in teams if t[0] != "rejected"]
    pics = ", ".join(dict.fromkeys(t[1] for t in (live or teams)))
    con.execute("UPDATE bookings SET status=?, description=? WHERE id=?",
                ("approved" if live else "rejected", f"{place}: {pics}"[:bookings.MAX_DESCRIPTION], booking_id))
    return True


def zone():
    """The time zone of the agenda's local times (LOGDB_TIME_ZONE)."""
    try:
        return ZoneInfo(env("TIME_ZONE") or "Europe/Amsterdam")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def udp_checks(start, end):
    """The daylight (UDP) check row for a slot of local times, when the agenda's time zone is Dutch; else none."""
    if zone_country() != "NL":
        return []
    parse = lambda t: datetime.datetime.strptime(t, bookings.TIME_FORMAT)  # noqa: E731
    return [daylight.check(parse(start), parse(end), zone())]


def zone_country():
    """The country (ISO code) of LOGDB_TIME_ZONE from the system's zone.tab, or None when it cannot be told."""
    import zoneinfo
    from pathlib import Path
    name = zone().key
    for folder in zoneinfo.TZPATH:
        table = Path(folder) / "zone.tab"
        if table.is_file():
            for line in table.read_text(encoding="utf-8", errors="replace").splitlines():
                cols = line.split("\t")
                if len(cols) >= 3 and cols[2] == name:
                    return cols[0]
            return None
    return None


def slot_window(start, end):
    """(first, last) UTC epoch seconds of takeoffs that belong to a slot of local times: the slot with MATCH_MARGIN."""
    z = zone()
    epoch = lambda t: datetime.datetime.strptime(t, bookings.TIME_FORMAT).replace(tzinfo=z).timestamp()  # noqa: E731
    return epoch(start) - MATCH_MARGIN.total_seconds(), epoch(end) + MATCH_MARGIN.total_seconds()


def flight_decisions(con):
    """{flight id: [(team id, 'linked' or 'unlinked')]} of the links made by hand, for the present flight ids; a link
    whose flight was renumbered by a re-parse (another takeoff time) is left out, as in links.resolved."""
    out = {}
    for r in con.execute(
            "SELECT k.team_id, k.decision, k.takeoff_utc AS kept, f.id AS flight_id, f.takeoff_utc FROM operation_flight_links k"
            " JOIN aircraft a ON a.log_id=k.log_id AND COALESCE(a.ac_id, ?)=k.ac_id"
            " JOIN flights f ON f.aircraft_id=a.id AND f.idx=k.flight_idx", (links.NO_AC_ID,)):
        kept, now = links._ts(r["kept"]), links._ts(r["takeoff_utc"])
        if kept is not None and now is not None and abs(kept - now) > links.STALE_S:
            continue
        out.setdefault(r["flight_id"], []).append((r["team_id"], r["decision"]))
    return out


def slot_teams(con, booking_id):
    """{team id: (people: PIC and crew, aircraft ids)} of a slot's teams that were not rejected."""
    return {t["id"]: ({t["pic_id"], *(c["id"] for c in crew_of(con, t["id"]))}, {d["id"] for d in drones_of(con, t["id"])})
            for t in con.execute("SELECT id, pic_id FROM operation_teams WHERE booking_id=? AND status!='rejected'"
                                 " ORDER BY id", (booking_id,))}


def slot_people(con, booking_id):
    """PICs and crew of a slot's teams that were not rejected."""
    return set().union(set(), *(people for people, _ in slot_teams(con, booking_id).values()))


def mail_booked(con, booking_id, ref=None):
    """Tell a slot's PICs and crew that its location booking is confirmed."""
    mail_slot(con, booking_id, slot_people(con, booking_id), "Booked",
              "The location is booked for your outdoor flight at {where}" + (f" (booking number {ref})." if ref else "."),
              key=f"operation-booked:{booking_id}:{ref or ''}")


def mail_slot(con, booking_id, people, subject, text, skip=None, key=None, gone=False):
    """Mail people (kind operations) about a slot: "{where}" in text becomes the place and time. Never to skip
    (who did it). gone: the slot is being removed, so the link opens its week."""
    r = con.execute("SELECT b.thing_id, b.starts_at, b.ends_at, p.name FROM bookings b JOIN operation_slots s"
                    " ON s.booking_id=b.id JOIN places p ON p.id=s.place_id WHERE b.id=?", (booking_id,)).fetchone()
    span = when(r["starts_at"], r["ends_at"])
    for uid in set(people) - {skip, None}:
        mail.notify(con, uid, "operations", f"{subject}: {r['name']}, {span}",
                    text.replace("{where}", f"{r['name']} for {span}"),
                    f"/agenda?item={r['thing_id']}&" + (f"week={r['starts_at'][:10]}" if gone else f"slot={booking_id}"),
                    key=key and f"{key}:{uid}")


def last_flown_project(rows, user_id, allowed):
    """The project of the user's latest real flight (PIC, PAC or GCS; telemetry or paper) among the logbook rows
    the user may see, if it is one of `allowed` project ids; else None."""
    best, best_key = None, None
    for r in rows:
        pid = r.get("project_id")
        if pid not in allowed or user_id not in flight_people(r) or not home.real_flight(r):
            continue
        key = (home.row_day(r), r.get("takeoff_utc") or r.get("takeoff_time") or "")
        if key[0] and (best_key is None or key > best_key):
            best, best_key = pid, key
    return best


def flight_people(entry):
    return {u["id"] for role in ("pic", "pac", "gcs") if (u := entry.get(role + "_user")) and u.get("id")}


def assign(entry, teams, decisions):
    """(team id or None, automatic) of a logbook entry among a slot's teams: the team it was linked to by hand, else the
    first team whose aircraft flew it, else the first whose PIC or crew flew it (unless kept out by hand); the aircraft
    goes first because one PIC may have several teams. A flight linked by hand to a team of another slot belongs to
    none of these."""
    mine = [d for s in entry["sources"] for d in decisions.get(s["flight_id"], [])]
    linked = [t for t, d in mine if d == "linked"]
    if linked:
        return next((t for t in linked if t in teams), None), False
    kept_out = {t for t, d in mine if d == "unlinked"}
    people, drone = flight_people(entry), entry.get("drone_id")
    open_teams = [(tid, p, d) for tid, (p, d) in teams.items() if tid not in kept_out]
    by_drone = next((tid for tid, _, team_drones in open_teams if drone and drone in team_drones), None)
    if by_drone is not None:
        return by_drone, True
    return next((tid for tid, team_people, _ in open_teams if people & team_people), None), True


def local_of(utc_iso):
    """A UTC time from a log as the agenda's local time (YYYY-MM-DDTHH:MM, LOGDB_TIME_ZONE), or None."""
    ts = links._ts(utc_iso)
    return datetime.datetime.fromtimestamp(ts, zone()).strftime(bookings.TIME_FORMAT) if ts is not None else None


def flight_brief(entry, automatic):
    return dict(flight_id=entry["flight_id"], takeoff_utc=entry.get("takeoff_utc"), duration_s=entry.get("duration_s"),
                takeoff_local=local_of(entry.get("takeoff_utc")),
                aircraft=entry.get("aircraft"), pic=(entry.get("pic_user") or {}).get("display_name") or entry.get("pic"),
                automatic=automatic)


def slot_flights(con, slot, rows):
    """({team id: [flights]}, [other flights]) of a slot: the logbook entries the viewer may see that took off or
    landed at its location within its time (MATCH_MARGIN around it), and those linked to one of its teams by hand.
    Other flights are there but match no team: for a person to link."""
    teams = slot_teams(con, slot["id"])
    first, last = slot_window(slot["starts_at"], slot["ends_at"])
    decisions = flight_decisions(con)
    linked_here = {fid for fid, ds in decisions.items() for t, d in ds if d == "linked" and t in teams}
    by_team, other = {t: [] for t in teams}, []
    for e in rows:
        if e.get("source_type") != "telemetry" or not e.get("flight_id"):
            continue
        ts = links._ts(e.get("takeoff_utc"))
        here = slot["place_id"] in (e.get("takeoff_place_id"), e.get("landing_place_id")) and ts is not None \
            and first <= ts <= last
        if not here and not {s["flight_id"] for s in e["sources"]} & linked_here:
            continue
        tid, automatic = assign(e, teams, decisions)
        (by_team[tid] if tid else other).append(flight_brief(e, automatic))
    for flights in (*by_team.values(), other):
        flights.sort(key=lambda f: f["takeoff_utc"] or "")
    return by_team, other


def chosen(con, rows):
    """{flight id of a logbook entry: (operator id, category, authorisation id)} for the entries that belong to a team
    (matched as in slot_flights) that chose an operator or category in Plan flight; for operators.apply and
    categories.apply. Teams that chose nothing leave their flights to the next rule."""
    if not enabled():
        return {}
    settings = {r["id"]: (r["operator_id"], r["category"], r["authorisation_id"]) for r in con.execute(
        "SELECT id, operator_id, category, authorisation_id FROM operation_teams"
        " WHERE status!='rejected' AND (operator_id IS NOT NULL OR category IS NOT NULL)")}
    if not settings:
        return {}
    slots = con.execute(
        f"SELECT DISTINCT b.id, b.starts_at, b.ends_at, s.place_id FROM operation_teams o JOIN bookings b ON b.id=o.booking_id"
        f" JOIN operation_slots s ON s.booking_id=b.id WHERE b.status!='rejected'"
        f" AND o.id IN ({','.join('?' * len(settings))})", tuple(settings)).fetchall()
    decisions = flight_decisions(con)
    telemetry = [e for e in rows if e.get("source_type") == "telemetry" and e.get("flight_id")]
    out = {}
    for slot in slots:
        teams = slot_teams(con, slot["id"])
        first, last = slot_window(slot["starts_at"], slot["ends_at"])
        linked_here = {fid for fid, ds in decisions.items() for t, d in ds if d == "linked" and t in teams}
        for e in telemetry:
            ts = links._ts(e.get("takeoff_utc"))
            here = slot["place_id"] in (e.get("takeoff_place_id"), e.get("landing_place_id")) and ts is not None \
                and first <= ts <= last
            if not here and not {src["flight_id"] for src in e["sources"]} & linked_here:
                continue
            tid, _ = assign(e, teams, decisions)
            if tid in settings:
                out[e["flight_id"]] = settings[tid]
    return out


def flight_operation(con, entry):
    """The outdoor operation a logbook entry belongs to, for the flight page: {booking_id, thing_id, place, start, end,
    team_id, pic, height_m, buffer_m, buffer_inside, automatic, map}; {missing: place, supersaas, map} for a flight at a
    bookable location without one (supersaas: its booking there, see supersaas_booking); None otherwise. map: {boundary, area, buffer_m, inside} to draw under the path: the team's
    flight area and buffer, or (missing) the location's default area with its maximum height; area None when unset."""
    if not enabled() or entry.get("source_type") != "telemetry":
        return None
    decisions = flight_decisions(con)
    linked = [t for s in entry["sources"] for t, d in decisions.get(s["flight_id"], []) if d == "linked"]
    slots = []
    if linked:
        slots = con.execute("SELECT booking_id FROM operation_teams WHERE id=?", (linked[0],)).fetchall()
    else:
        places = {entry.get("takeoff_place_id"), entry.get("landing_place_id")} - {None}
        ts = links._ts(entry.get("takeoff_utc"))
        if places and ts is not None:
            margin = MATCH_MARGIN.total_seconds()
            local = lambda t: datetime.datetime.fromtimestamp(t, zone()).strftime(bookings.TIME_FORMAT)  # noqa: E731
            slots = con.execute(
                f"SELECT s.booking_id FROM operation_slots s JOIN bookings b ON b.id=s.booking_id"
                f" WHERE s.place_id IN ({','.join('?' * len(places))}) AND b.status!='rejected'"
                f" AND b.starts_at<=? AND b.ends_at>=? ORDER BY b.starts_at",
                (*places, local(ts + margin), local(ts - margin))).fetchall()
    for row in slots:
        tid, automatic = assign(entry, slot_teams(con, row[0]), decisions)
        if tid is None:
            continue
        r = con.execute(
            "SELECT b.id, b.thing_id, b.starts_at, b.ends_at, p.name AS place, o.height_m, o.buffer_m, o.buffer_inside,"
            " o.flight_area, p.shape,"
            " COALESCE(u.display_name,u.username) AS pic FROM operation_teams o JOIN bookings b ON b.id=o.booking_id"
            " JOIN operation_slots s ON s.booking_id=b.id JOIN places p ON p.id=s.place_id JOIN users u ON u.id=o.pic_id"
            " WHERE o.id=?", (tid,)).fetchone()
        return dict(booking_id=r["id"], thing_id=r["thing_id"], place=r["place"], start=r["starts_at"], end=r["ends_at"],
                    team_id=tid, pic=r["pic"], height_m=r["height_m"], buffer_m=r["buffer_m"],
                    buffer_inside=None if r["buffer_inside"] is None else bool(r["buffer_inside"]), automatic=automatic,
                    map=dict(boundary=json.loads(r["shape"]), area=json.loads(r["flight_area"]) if r["flight_area"] else None,
                             buffer_m=r["buffer_m"],
                             inside=None if r["buffer_inside"] is None else bool(r["buffer_inside"])))
    bookable = con.execute(
        f"SELECT id FROM places WHERE bookable=1 AND id IN ({','.join('?' * 2)})",
        (entry.get("takeoff_place_id") or -1, entry.get("landing_place_id") or -1)).fetchall()
    if not bookable:
        return None
    place = place_geometry(con, bookable[0][0])
    a = area_plan(place)
    return {"missing": place["name"], "supersaas": supersaas_booking(con, place, entry),
            "map": dict(boundary=place["shape"], area=a["area"], buffer_m=a["buffer_m"], inside=a["inside"])}


def supersaas_booking(con, place, entry):
    """A flight without a planned slot at a location booked through SuperSaaS: our booking there during its takeoff
    (bookings made there by hand, or before the logbook booked): {provider, field, start, end, id} or None (also when
    SuperSaaS cannot be read)."""
    cfg = supersaas.config(con, place["id"])
    ts = links._ts(entry.get("takeoff_utc"))
    if not cfg or ts is None:
        return None
    t = datetime.datetime.fromtimestamp(ts, zone()).strftime(bookings.TIME_FORMAT)
    try:
        found = [b for b in supersaas.bookings_on(cfg, t[:10]) if b["start"] <= t < b["end"]]
    except supersaas.SuperSaasError:
        return None
    if not found:
        return None
    return dict(provider=place["booking"]["provider"] if place["booking"] else "", field=", ".join(dict.fromkeys(
        b["field"] for b in found)), start=min(b["start"] for b in found), end=max(b["end"] for b in found),
        ids=[b["id"] for b in found])


def register(app, connection, require_session, logbook=None):
    """logbook: the logbook read model of the signed-in user (app.logbook_rows), to match flights to slots."""
    def signed_in():
        require_session()
        if not enabled():
            abort(404)

    def operations_item(cid):
        row = item(cid)
        if row is None:
            ensure_item(cid)
            row = item(cid)
        return row

    def may_decide(cid, thing):
        return bookings.can_approve(cid, thing, g.user)

    def projects_for(cid, user):
        sql = "SELECT id, name, operator_id, category, authorisation_id FROM projects"
        if not user["is_admin"]:
            sql += " WHERE id IN (SELECT project_id FROM project_members WHERE user_id=?)"
        return [dict(r) for r in cid.execute(sql + " ORDER BY name COLLATE NOCASE", () if user["is_admin"] else (user["id"],))]

    def slot_row(cid, booking_id):
        row = cid.execute("SELECT b.*, s.place_id, p.name AS place FROM bookings b JOIN operation_slots s"
                          " ON s.booking_id=b.id JOIN places p ON p.id=s.place_id WHERE b.id=?", (booking_id,)).fetchone()
        if row is None:
            raise BookingError("No such slot.", 404)
        return row

    def parse_time_window(body):
        start = bookings.parse_time(body.get("start"), "Start")
        end = bookings.parse_time(body.get("end"), "End")
        if end <= start:
            raise BookingError("End must be after start.")
        if end - start > datetime.timedelta(days=1):
            raise BookingError("A slot can last at most one day.")
        return start.strftime(bookings.TIME_FORMAT), end.strftime(bookings.TIME_FORMAT)

    def bookable_place(cid, raw):
        if type(raw) is not int:
            raise BookingError("Choose a location.")
        row = cid.execute("SELECT id, name FROM places WHERE id=? AND bookable=1 AND indoor=0", (raw,)).fetchone()
        if row is None:
            raise BookingError("Choose a location that can be booked for outdoor operations.")
        return row

    def active_person(cid, raw, label):
        if type(raw) is not int or not cid.execute(
                "SELECT 1 FROM users WHERE id=? AND is_active=1 AND is_external=0", (raw,)).fetchone():
            raise BookingError(f"Choose an active account as {label}.")
        return raw

    def parse_choice(cid, body, pic, day, row=None):
        """(operator id, category, authorisation id) a team chose for its flights; None for each = the default (the
        PIC's operator, project, location, our own operator, OPEN). A new or changed choice must be one the booker and
        the PIC may make (choices.py), and an authorisation must be valid on the slot's day."""
        operator_id = operators.parse_id(cid, body.get("operator_id"))
        if operator_id is False:
            raise BookingError("Choose an existing operator.")
        try:
            category, authorisation_id = categories.parse(cid, body)
        except categories.CategoryError as exc:
            raise BookingError(str(exc)) from None
        choice = {}
        if row is None or operator_id != row["operator_id"]:
            choice["operator_id"] = operator_id
        if row is None or (category, authorisation_id) != (row["category"], row["authorisation_id"]):
            choice.update(category=category, authorisation_id=authorisation_id)
            auth = cid.execute("SELECT name, valid_from, valid_until FROM authorisations WHERE id=?",
                               (authorisation_id,)).fetchone() if authorisation_id else None
            if auth and not (auth["valid_from"] or "") <= day <= (auth["valid_until"] or "9999"):
                raise BookingError(f"{auth['name']} is not valid on {day}.")
        try:
            choices.check(cid, g.user, pic, **choice)
        except choices.ChoiceError as exc:
            raise BookingError(str(exc), exc.status) from None
        return operator_id, category, authorisation_id

    def parse_team(cid, thing, body, start, place, row=None):
        """(fields, crew ids, status) of a team from the form; checks who may book or join, and whether it waits for
        approval: the booker and the PIC each need a qualification of the rules (an administrator or approver
        books for anyone, without approval). row: the team being changed."""
        pic = active_person(cid, body.get("pic_id", g.user["id"]), "PIC")
        projects = body.get("projects")
        mine = {p["id"] for p in projects_for(cid, g.user)}
        if (not isinstance(projects, list) or not projects or any(type(p) is not int or p not in mine for p in projects)):
            raise BookingError("Choose one or more of your projects.")
        projects = list(dict.fromkeys(projects))
        drones = body.get("drones", [])
        if not isinstance(drones, list) or len(drones) > MAX_DRONES or any(type(d) is not int for d in drones):
            raise BookingError(f"drones must be a list of at most {MAX_DRONES} aircraft ids.")
        drones = list(dict.fromkeys(drones))
        if any(not cid.execute("SELECT 1 FROM drones WHERE id=?", (d,)).fetchone() for d in drones):
            raise BookingError("No such aircraft.")
        crew = body.get("crew", [])
        if not isinstance(crew, list) or len(crew) > MAX_CREW or any(type(c) is not int for c in crew):
            raise BookingError(f"crew must be a list of at most {MAX_CREW} account ids.")
        crew = [active_person(cid, c, "crew") for c in dict.fromkeys(crew) if c != pic]
        goal = bookings.clip(body.get("goal"), MAX_GOAL, "The goal", required=False)
        notam = body.get("notam") or {}
        if not isinstance(notam, dict) or type(notam.get("checked", False)) is not bool:
            raise BookingError("notam must be {checked, reference}.")
        reference = bookings.clip(notam.get("reference"), MAX_REFERENCE, "The NOTAM reference", required=False)
        decider = may_decide(cid, thing)
        mine = theirs = "direct"
        if not decider:
            if not thing["active"]:
                raise BookingError(f"{thing['name']} is not open for bookings.", 409)
            mine = rule_for(cid, thing["id"], g.user["id"])
            theirs = mine if pic == g.user["id"] else rule_for(cid, thing["id"], pic)
            if mine is None or theirs is None:
                names = " or ".join(r["name"] for r in rules(cid, thing["id"]))
                who = "you" if mine is None else person_name(cid, pic)
                raise BookingError(f"To plan an outdoor flight {who} need{'' if who == 'you' else 's'} a current "
                                   f"qualification: {names}.", 403)
        status = "approved" if decider or "approval" not in (mine, theirs) else "pending"
        height, area = parse_area_fields(body, place)
        operator_id, category, authorisation_id = parse_choice(cid, body, pic, start[:10], row)
        return dict(pic_id=pic, projects=projects, drones=drones, goal=goal, height_m=height, flight_area=area,
                    notam=dict(checked=bool(notam.get("checked")), reference=reference), operator_id=operator_id,
                    category=category, authorisation_id=authorisation_id), crew, status

    def preparation(cid, thing, place_id, start, end, team, crew):
        area = area_plan(place_geometry(cid, place_id), team["height_m"], team["flight_area"])
        return dict(prepared_at=utc_now(), weather=forecast(cid, place_id, start, end), area=area,
                    zones=uas_zones.check(cid, area["area"], area["buffer_m"], area["height_m"]),
                    checks=udp_checks(start, end) + checks(cid, thing["id"], start[:10], team["pic_id"], crew,
                                                          team["drones"]),
                    notam=team["notam"], notam_url=env("NOTAM_URL") or None)

    def area_columns(prep):
        """The flight area, height and buffer of a team as stored in its own columns (for audits and linking)."""
        a = prep["area"]
        return (a["height_m"], json.dumps(a["area"]) if a["area"] else None, a["buffer_m"], a["method"],
                None if a["inside"] is None else int(a["inside"]))

    def insert_team(cid, booking_id, team, crew, status, prep):
        tid = cid.execute(
            "INSERT INTO operation_teams(booking_id,pic_id,goal,status,created_by,created_at,"
            "preparation,height_m,flight_area,buffer_m,buffer_method,buffer_inside,operator_id,category,authorisation_id)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (booking_id, team["pic_id"], team["goal"], status, g.user["id"],
             utc_now(), json.dumps(prep), *area_columns(prep), team["operator_id"], team["category"],
             team["authorisation_id"])).lastrowid
        cid.executemany("INSERT INTO operation_crew(team_id,user_id) VALUES (?,?)", [(tid, c) for c in crew])
        cid.executemany("INSERT INTO operation_drones(team_id,drone_id) VALUES (?,?)", [(tid, d) for d in team["drones"]])
        cid.executemany("INSERT INTO operation_projects(team_id,project_id) VALUES (?,?)", [(tid, p) for p in team["projects"]])
        return tid

    def mail_waiting(cid, thing, slot, team_id, pic_id):
        who = person_name(cid, pic_id)
        span = when(slot["starts_at"], slot["ends_at"])
        for uid, is_admin in bookings.deciders(cid, thing):
            if uid == g.user["id"]:
                continue
            mail.notify(cid, uid, "booking_requests", f"Flight plan to approve: {slot['place']}, {span}",
                        f"{person_name(cid, g.user['id'])} plans an outdoor flight at {slot['place']} for {span}"
                        f" (PIC {who}). It waits for approval.",
                        "/people?tab=approvals&kind=operation" if is_admin
                        else f"/agenda?item={thing['id']}&week={slot['starts_at'][:10]}",
                        key=f"operation-request:{team_id}:{uid}")

    def team_people(cid, team_id):
        row = cid.execute("SELECT pic_id FROM operation_teams WHERE id=?", (team_id,)).fetchone()
        return {row[0], *(c["id"] for c in crew_of(cid, team_id))} if row else set()

    def mail_added(cid, booking_id, people):
        mail_slot(cid, booking_id, people, "Added", f"{person_name(cid, g.user['id'])} added you to a team for the"
                  " outdoor flight at {where}.", skip=g.user["id"])

    def mail_joined(cid, slot, team_id):
        team = team_people(cid, team_id)
        mail_added(cid, slot["id"], team)
        pic = cid.execute("SELECT pic_id FROM operation_teams WHERE id=?", (team_id,)).fetchone()[0]
        mail_slot(cid, slot["id"], slot_people(cid, slot["id"]) - team, "Joined",
                  f"{person_name(cid, pic)}'s team joined your slot at {{where}}.", skip=g.user["id"])

    def choice_label(cid, row):
        """What a team chose for its flights, as text ("" when nothing: the defaults)."""
        parts = []
        if row["operator_id"] is not None:
            o = cid.execute("SELECT name FROM operators WHERE id=?", (row["operator_id"],)).fetchone()
            parts.append(o["name"] if o else "?")
        if row["category"]:
            a = cid.execute("SELECT name FROM authorisations WHERE id=?", (row["authorisation_id"],)).fetchone() \
                if row["authorisation_id"] else None
            parts.append(("National rules" if row["category"] == "national" else categories.CATEGORIES[row["category"]])
                         + (" · " + a["name"] if a else ""))
        return " · ".join(parts)

    def team_json(cid, row, thing, decide):
        prep = json.loads(row["preparation"] or "{}")
        mine = g.user["id"] in (row["created_by"], row["pic_id"])
        return dict(id=row["id"], pic_id=row["pic_id"], pic=row["pic"], projects=projects_of(cid, row["id"]),
                    drones=drones_of(cid, row["id"]), goal=row["goal"],
                    crew=crew_of(cid, row["id"]), status=row["status"], created_by=row["created_by"],
                    height_m=row["height_m"], own_area=bool((prep.get("area") or {}).get("own_area")),
                    creator=row["creator"], created_at=row["created_at"], review_note=row["review_note"],
                    preparation=prep, can_edit=mine or bool(g.user["is_admin"]), operator_id=row["operator_id"],
                    category=row["category"], authorisation_id=row["authorisation_id"], choice=choice_label(cid, row),
                    can_decide=decide and row["status"] == "pending")

    def slot_json(cid, slot, thing, flights=False):
        """flights: also the flights matched to its teams and the other flights there (the logbook read model)."""
        decide = may_decide(cid, thing)
        teams = [team_json(cid, r, thing, decide) for r in team_rows(cid, slot["id"])
                 if r["status"] != "rejected" or g.user["id"] in (r["created_by"], r["pic_id"]) or decide]
        mine = any(t["can_edit"] and g.user["id"] in (t["created_by"], t["pic_id"]) for t in teams)
        live = [t for t in teams if t["status"] != "rejected"]
        by_team, other = slot_flights(cid, slot, logbook()) if flights and logbook else ({}, [])
        for t in teams:
            t["flights"] = by_team.get(t["id"], [])
            t["can_link"] = t["can_edit"] or decide
        ext = cid.execute("SELECT s.*, p.booking_mode, p.booking_provider, p.booking_mail_to,"
                          " COALESCE(u.display_name,u.username) AS booker"
                          " FROM operation_slots s JOIN places p ON p.id=s.place_id LEFT JOIN users u ON u.id=s.booked_by"
                          " WHERE s.booking_id=?", (slot["id"],)).fetchone()
        external = dict(status=ext["external_status"], ref=ext["external_ref"], provider=ext["booking_provider"],
                        mail_to=ext["booking_mail_to"], requested_at=ext["requested_at"], book_by=ext["book_by"],
                        booked_at=ext["booked_at"], booked_by=ext["booker"], reminded_at=ext["reminded_at"],
                        can_set=bool(g.user["is_admin"])) if ext["external"] == "mail" else None
        if ext["external"] == "supersaas" or (ext["external"] is None and ext["booking_mode"] == "supersaas"):
            booker = supersaas.is_booker(cid, slot["place_id"], g.user)
            blocks = json.loads(ext["supersaas_blocks"])
            external = dict(provider=ext["booking_provider"], status=ext["external_status"], book_by=ext["book_by"],
                            blocks=blocks, found=json.loads(ext["supersaas_found"]), error=ext["supersaas_error"],
                            checked_at=ext["supersaas_checked_at"],
                            trying=bool(ext["external_status"] == "requested" and blocks
                                        and ext["supersaas_attempted"] is None),
                            can_book=booker, can_retry=booker or bool(g.user["is_admin"]) or decide,
                            mode="supersaas")
        return dict(id=slot["id"], place_id=slot["place_id"], place=slot["place"], start=slot["starts_at"],
                    geometry=place_geometry(cid, slot["place_id"]), other_flights=other, external=external,
                    end=slot["ends_at"], user_id=slot["user_id"], teams=teams,
                    can_join=decide or rule_for(cid, thing["id"], g.user["id"]) is not None,  # also beside your own teams
                    can_move=bool(g.user["is_admin"]) or decide or (len(live) <= 1 and mine), can_decide=decide,
                    can_cancel=bool(g.user["is_admin"]) or decide
                    or bool(live) and all(g.user["id"] in (t["created_by"], t["pic_id"]) for t in live))

    @app.get("/api/operations/options")
    def operation_options():
        """What Plan flight offers: bookable locations, your projects, people, aircraft and whether you may book."""
        signed_in()
        cid = connection()
        thing = operations_item(cid)
        rule = "direct" if may_decide(cid, thing) else rule_for(cid, thing["id"], g.user["id"])
        projects = projects_for(cid, g.user)
        allowed = {p["id"] for p in projects}
        last_project = last_flown_project(logbook() if logbook else [], g.user["id"], allowed)
        if last_project is None:
            default = cid.execute("SELECT default_project_id FROM users WHERE id=?", (g.user["id"],)).fetchone()
            last_project = default[0] if default and default[0] in allowed else None
        return jsonify(
            item_id=thing["id"], rule=rule, rules=rules(cid, thing["id"]), notam_url=env("NOTAM_URL") or None,
            places=[place_geometry(cid, r[0]) for r in cid.execute(
                "SELECT id FROM places WHERE bookable=1 AND indoor=0 ORDER BY name")],
            projects=projects,
            last_project_id=last_project,
            people=[dict(r) for r in cid.execute("SELECT id, COALESCE(display_name, username) AS name FROM users"
                                                 " WHERE is_active=1 AND is_external=0 ORDER BY name COLLATE NOCASE")],
            drones=[dict(r) for r in cid.execute("SELECT id, name, status FROM drones WHERE COALESCE(status,'')!='Discard'"
                                                 " ORDER BY name COLLATE NOCASE")])

    @app.post("/api/operations/prepare")
    def operation_prepare():
        """Weather, checks and overlapping slots for the Plan flight form (nothing is stored)."""
        signed_in()
        cid = connection()
        body = request.get_json(silent=True) or {}
        thing = operations_item(cid)
        place = bookable_place(cid, body.get("place_id"))
        start, end = parse_time_window(body)
        pic = active_person(cid, body.get("pic_id", g.user["id"]), "PIC")
        crew = body.get("crew", [])
        if not isinstance(crew, list) or any(type(c) is not int for c in crew):
            raise BookingError("crew must be a list of account ids.")
        drones = body.get("drones", [])
        if not isinstance(drones, list) or any(type(d) is not int for d in drones):
            raise BookingError("drones must be a list of aircraft ids.")
        geometry = place_geometry(cid, place["id"])
        height, area = parse_area_fields(body, geometry)
        overlapping = [dict(id=r["id"], start=r["starts_at"], end=r["ends_at"], person=r["person"])
                       for r in cid.execute(
                           "SELECT b.id, b.starts_at, b.ends_at, COALESCE(u.display_name,u.username) AS person"
                           " FROM bookings b JOIN operation_slots s ON s.booking_id=b.id JOIN users u ON u.id=b.user_id"
                           " WHERE s.place_id=? AND b.starts_at<? AND b.ends_at>? AND b.status!='rejected'"
                           " AND b.id IS NOT ? ORDER BY b.starts_at", (place["id"], end, start, body.get("ignore_id")))]
        plan_area = area_plan(geometry, height, area)
        return jsonify(weather=forecast(cid, place["id"], start, end), area=plan_area,
                       zones=uas_zones.check(cid, plan_area["area"], plan_area["buffer_m"], plan_area["height_m"]),
                       checks=udp_checks(start, end) + checks(cid, thing["id"], start[:10], pic, [c for c in crew if c != pic], list(dict.fromkeys(drones))),
                       slots=overlapping, notam_url=env("NOTAM_URL") or None)

    @app.post("/api/operations")
    def plan_flight():
        """A new slot with the booker's team: {place_id, start, end, projects, pic_id, crew, drones, goal,
        notam: {checked, reference}, supersaas_blocks: [{field, start, end}] (a location booked through SuperSaaS)}."""
        signed_in()
        cid = connection()
        body = request.get_json(silent=True) or {}
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            thing = operations_item(cid)
            place = bookable_place(cid, body.get("place_id"))
            start, end = parse_time_window(body)
            team, crew, status = parse_team(cid, thing, body, start, place_geometry(cid, place["id"]))
            try:
                blocks = parse_blocks(cid, place["id"], body.get("supersaas_blocks"), start, end)
            except ValueError as exc:
                raise BookingError(str(exc)) from None
            stamp = utc_now()
            bid = cid.execute("INSERT INTO bookings(thing_id,user_id,description,starts_at,ends_at,created_at,status)"
                              " VALUES (?,?,?,?,?,?,'approved')",
                              (thing["id"], g.user["id"], place["name"], start, end, stamp)).lastrowid
            cid.execute("INSERT INTO operation_slots(booking_id, place_id, supersaas_blocks) VALUES (?,?,?)",
                        (bid, place["id"], json.dumps(blocks)))
            tid = insert_team(cid, bid, team, crew, status, preparation(cid, thing, place["id"], start, end, team, crew))
            sync_slot(cid, bid)
            external_event(cid, bid, "request")
            mail_added(cid, bid, team_people(cid, tid))
            if status == "pending":
                mail_waiting(cid, thing, slot_row(cid, bid), tid, team["pic_id"])
        return jsonify(ok=True, id=bid, team_id=tid, status=status), 201

    @app.get("/api/operations/<int:booking_id>")
    def get_slot(booking_id):
        signed_in()
        cid = connection()
        sync_supersaas(cid, booking_id=booking_id)  # a slot at a SuperSaaS location: look there now and then
        return jsonify(slot_json(cid, slot_row(cid, booking_id), operations_item(cid), flights=True))

    def supersaas_place(cid, place_id):
        cfg = supersaas.config(cid, place_id)
        if cfg is None:
            raise BookingError("This location is not booked through SuperSaaS.", 404)
        return cfg

    @app.get("/api/operations/places/<int:place_id>/free")
    def free_blocks(place_id):
        """Plan flight's block picker: a day's blocks, fields and free blocks at a SuperSaaS location (?date=)."""
        signed_in()
        cid = connection()
        cfg = supersaas_place(cid, place_id)
        day = request.args.get("date", "")
        try:
            datetime.date.fromisoformat(day)
        except ValueError:
            raise BookingError("date is YYYY-MM-DD.") from None
        try:
            rows = supersaas.free(cfg, day)
        except supersaas.SuperSaasError as exc:
            raise BookingError(f"SuperSaaS: {exc}", 502) from None
        return jsonify(**supersaas.grid(cfg, day, rows), form=supersaas.answers_brief(cfg))

    @app.get("/api/operations/supersaas/free")
    def free_week():
        """Free at the SuperSaaS locations for the Agenda (?from=YYYY-MM-DD&days=1..7): {places: [{id, name, provider,
        days: {day: [{start, end, fields: [{name, use, note}]}]}, error}]}; past days and blocks that have begun are left
        out. A location that cannot be read gets error (and no days)."""
        signed_in()
        cid = connection()
        try:
            first = datetime.date.fromisoformat(request.args.get("from", ""))
            n = int(request.args.get("days", 7))
        except ValueError:
            raise BookingError("from is YYYY-MM-DD; days is 1 to 7.") from None
        if not 1 <= n <= 7:
            raise BookingError("from is YYYY-MM-DD; days is 1 to 7.")
        now = datetime.datetime.now(zone()).strftime(bookings.TIME_FORMAT)
        days = [d for d in ((first + datetime.timedelta(days=i)).isoformat() for i in range(n)) if d >= now[:10]]
        out = []
        for r in cid.execute("SELECT * FROM places WHERE booking_mode='supersaas' ORDER BY name").fetchall():
            cfg = supersaas.settings_of(r)
            place = dict(id=r["id"], name=r["name"], provider=r["booking_provider"] or "", days={}, error=None)
            try:  # the days are asked at once (one SuperSaaS call each, unless cached)
                with concurrent.futures.ThreadPoolExecutor(max_workers=7) as pool:
                    rows = dict(zip(days, pool.map(lambda d: supersaas.free(cfg, d, stale=True), days)))
                for day in days:
                    g = supersaas.grid(cfg, day, rows[day])
                    fields = {f["name"]: f for f in g["fields"]}
                    order = sorted(fields.values(), key=lambda f: (f["rank"] is None, f["rank"] or 0))
                    place["days"][day] = [
                        dict(start=b["start"], end=b["end"], fields=[
                            dict(name=f["name"], use=f["use"], note=f["note"]) for f in order
                            if [f["name"], b["start"]] in g["free"]])
                        for b in g["blocks"] if b["start"] > now]
            except supersaas.SuperSaasError as exc:
                place["days"], place["error"] = {}, f"SuperSaaS: {exc}"
            out.append(place)
        return jsonify(places=out)

    @app.get("/api/operations/places/<int:place_id>/supersaas")
    def open_supersaas(place_id):
        """Book there: open the schedule (on ?date=) logged in as the shared login. Bookers and administrators only;
        the address carries the checksum, so it is never shown, only redirected to."""
        signed_in()
        cid = connection()
        cfg = supersaas_place(cid, place_id)
        if not supersaas.is_booker(cid, place_id, g.user):
            raise BookingError("Only this location's bookers open SuperSaaS logged in.", 403)
        day = request.args.get("date", "")
        try:
            day = datetime.date.fromisoformat(day).isoformat()
        except ValueError:
            day = None
        response = redirect(supersaas.login_url(cfg, day))
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    @app.get("/api/operations/places/<int:place_id>/map")
    def place_map(place_id):
        """The map of a SuperSaaS location's fields, as uploaded in its settings."""
        signed_in()
        cfg = supersaas_place(connection(), place_id)
        if cfg["map"] is None:
            abort(404)
        response = app.response_class(cfg["map"], mimetype=cfg["map_type"])
        response.headers["Cache-Control"] = "private, max-age=300"
        return response

    @app.post("/api/operations/<int:booking_id>/supersaas/retry")
    def retry_supersaas(booking_id):
        """Try again: the worker books the slot's missing blocks once more."""
        signed_in()
        cid = connection()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            thing = operations_item(cid)
            slot = slot_row(cid, booking_id)
            external = slot_json(cid, slot, thing)["external"]
            if not external or external.get("mode") != "supersaas" or external["status"] != "requested":
                raise BookingError("This slot is not waiting to be booked through SuperSaaS.", 409)
            if not external["can_retry"]:
                raise BookingError("Only bookers, approvers and administrators can try again.", 403)
            cid.execute("UPDATE operation_slots SET supersaas_attempted=NULL, supersaas_error=NULL WHERE booking_id=?",
                        (booking_id,))
            log_booking(cid, slot["place_id"], booking_id, "requested", blocks_text(external["blocks"]), reason="Try again")
        supersaas.wake()
        return jsonify(ok=True)

    @app.post("/api/operations/<int:booking_id>/teams")
    def join_slot(booking_id):
        """Join a slot with your team for its whole time (same fields as Plan flight, without place and time)."""
        signed_in()
        cid = connection()
        body = request.get_json(silent=True) or {}
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            thing = operations_item(cid)
            slot = slot_row(cid, booking_id)
            if slot["status"] == "rejected":
                raise BookingError("This slot was not approved; plan a new one.", 409)
            team, crew, status = parse_team(cid, thing, body, slot["starts_at"], place_geometry(cid, slot["place_id"]))
            tid = insert_team(cid, booking_id, team, crew, status,
                              preparation(cid, thing, slot["place_id"], slot["starts_at"], slot["ends_at"], team, crew))
            sync_slot(cid, booking_id)
            if status == "approved":
                external_event(cid, booking_id, "joined")
            mail_joined(cid, slot, tid)
            if status == "pending":
                mail_waiting(cid, thing, slot, tid, team["pic_id"])
        return jsonify(ok=True, team_id=tid, status=status), 201

    def own_team(cid, team_id):
        row = cid.execute("SELECT * FROM operation_teams WHERE id=?", (team_id,)).fetchone()
        if row is None:
            raise BookingError("No such team.", 404)
        if g.user["id"] not in (row["created_by"], row["pic_id"]) and not g.user["is_admin"]:
            raise BookingError("Only the team's PIC, the person who added it and administrators can change it.", 403)
        return row

    @app.put("/api/operations/teams/<int:team_id>")
    def edit_team(team_id):
        """Change a team (PIC, projects, crew, aircraft, goal, NOTAM check); the preparation is taken again. A team
        that waits for approval, or was rejected, waits again when its people still need approval."""
        signed_in()
        cid = connection()
        body = request.get_json(silent=True) or {}
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            thing = operations_item(cid)
            row = own_team(cid, team_id)
            slot = slot_row(cid, row["booking_id"])
            before = team_people(cid, team_id)
            team, crew, status = parse_team(cid, thing, body, slot["starts_at"], place_geometry(cid, slot["place_id"]), row)
            if row["status"] == "approved" and team["pic_id"] == row["pic_id"]:
                status = "approved"  # an approved team stays approved while its PIC is the same
            prep = preparation(cid, thing, slot["place_id"], slot["starts_at"], slot["ends_at"], team, crew)
            reset = status != row["status"]
            cid.execute("UPDATE operation_teams SET pic_id=?, project_id=NULL, drone_id=NULL, goal=?, status=?, preparation=?,"
                        " height_m=?, flight_area=?, buffer_m=?, buffer_method=?, buffer_inside=?, operator_id=?, category=?,"
                        " authorisation_id=?,"
                        " decided_by=CASE WHEN ? THEN NULL ELSE decided_by END,"
                        " decided_at=CASE WHEN ? THEN NULL ELSE decided_at END,"
                        " review_note=CASE WHEN ? THEN NULL ELSE review_note END WHERE id=?",
                        (team["pic_id"], team["goal"], status, json.dumps(prep), *area_columns(prep),
                         team["operator_id"], team["category"], team["authorisation_id"], reset, reset, reset, team_id))
            cid.execute("DELETE FROM operation_crew WHERE team_id=?", (team_id,))
            cid.executemany("INSERT INTO operation_crew(team_id,user_id) VALUES (?,?)", [(team_id, c) for c in crew])
            cid.execute("DELETE FROM operation_projects WHERE team_id=?", (team_id,))
            cid.executemany("INSERT INTO operation_projects(team_id,project_id) VALUES (?,?)",
                            [(team_id, p) for p in team["projects"]])
            cid.execute("DELETE FROM operation_drones WHERE team_id=?", (team_id,))
            cid.executemany("INSERT INTO operation_drones(team_id,drone_id) VALUES (?,?)",
                            [(team_id, d) for d in team["drones"]])
            sync_slot(cid, slot["id"])
            after = team_people(cid, team_id)
            mail_added(cid, slot["id"], after - before)
            mail_slot(cid, slot["id"], before - after, "Removed", f"{person_name(cid, g.user['id'])} took you out of"
                      " the team for the outdoor flight at {where}.", skip=g.user["id"])
            if status == "pending" and row["status"] != "pending":
                mail_waiting(cid, thing, slot, team_id, team["pic_id"])
        return jsonify(ok=True, status=status)

    @app.delete("/api/operations/teams/<int:team_id>")
    def leave_slot(team_id):
        """Take a team out of its slot; the slot goes when its last team leaves."""
        signed_in()
        cid = connection()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            row = own_team(cid, team_id)
            slot = slot_row(cid, row["booking_id"])
            team = team_people(cid, team_id)
            last = not cid.execute("SELECT 1 FROM operation_teams WHERE booking_id=? AND id!=? AND status!='rejected'",
                                   (slot["id"], team_id)).fetchone()
            if last:  # the slot goes: the mailbox cancels its booking
                external_event(cid, slot["id"], "cancelled")
            mail_slot(cid, slot["id"], team, "Removed", f"{person_name(cid, g.user['id'])} took your team out of the"
                      " slot at {where}" + ("; the slot is cancelled." if last else "."), skip=g.user["id"], gone=last)
            cid.execute("DELETE FROM operation_teams WHERE id=?", (team_id,))
            kept = sync_slot(cid, slot["id"])
            if kept and not last and row["status"] == "approved":
                external_event(cid, slot["id"], "left")
            if kept:
                mail_slot(cid, slot["id"], slot_people(cid, slot["id"]), "Left",
                          f"{person_name(cid, row['pic_id'])}'s team left your slot at {{where}}.", skip=g.user["id"])
        return jsonify(ok=True, slot_removed=not kept)

    @app.delete("/api/operations/<int:booking_id>")
    def cancel_slot(booking_id):
        """Cancel a whole slot with all its teams: administrators and approvers, or who planned or flies every team in
        it. The other teams' PICs get a mail, and a location booked by mail its cancellation."""
        signed_in()
        cid = connection()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            thing = operations_item(cid)
            slot = slot_row(cid, booking_id)
            if not slot_json(cid, slot, thing)["can_cancel"]:
                raise BookingError("Only administrators, approvers or who planned every team can cancel this slot.", 403)
            external_event(cid, booking_id, "cancelled")
            mail_slot(cid, booking_id, slot_people(cid, booking_id), "Cancelled", f"{person_name(cid, g.user['id'])}"
                      " cancelled the slot at {where} with all its teams.", skip=g.user["id"], gone=True)
            cid.execute("DELETE FROM operation_teams WHERE booking_id=?", (booking_id,))
            sync_slot(cid, booking_id)  # without teams: the slot goes
        return jsonify(ok=True)

    @app.put("/api/operations/<int:booking_id>")
    def move_slot(booking_id):
        """Change the time of a slot: administrators and approvers, or its only team. {start, end, supersaas_blocks}:
        with supersaas_blocks (a SuperSaaS location) these become the slot's blocks, else they move with its start."""
        signed_in()
        cid = connection()
        body = request.get_json(silent=True) or {}
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            thing = operations_item(cid)
            slot = slot_row(cid, booking_id)
            if not slot_json(cid, slot, thing)["can_move"]:
                raise BookingError("Only administrators, approvers or a slot's only team can change its time.", 403)
            start, end = parse_time_window(body)
            cid.execute("UPDATE bookings SET starts_at=?, ends_at=? WHERE id=?", (start, end, booking_id))
            old = cid.execute("SELECT supersaas_blocks FROM operation_slots WHERE booking_id=?", (booking_id,)).fetchone()[0]
            if "supersaas_blocks" in body:
                try:
                    blocks = parse_blocks(cid, slot["place_id"], body["supersaas_blocks"], start, end)
                except ValueError as exc:
                    raise BookingError(str(exc)) from None
                cid.execute("UPDATE operation_slots SET supersaas_blocks=? WHERE booking_id=?", (json.dumps(blocks), booking_id))
            changed = json.loads(old or "[]") != json.loads(cid.execute(
                "SELECT supersaas_blocks FROM operation_slots WHERE booking_id=?", (booking_id,)).fetchone()[0] or "[]")
            if (start, end) != (slot["starts_at"], slot["ends_at"]) or changed:  # new blocks stay where they are
                external_event(cid, booking_id, "moved", was=when(slot["starts_at"], slot["ends_at"]),
                               was_start=start if "supersaas_blocks" in body else slot["starts_at"])
            if (start, end) != (slot["starts_at"], slot["ends_at"]):
                mail_slot(cid, booking_id, slot_people(cid, booking_id), "New time",
                          f"{person_name(cid, g.user['id'])} changed the time of the outdoor flight: now at {{where}}"
                          f" (was {when(slot['starts_at'], slot['ends_at'])}).",
                          skip=g.user["id"])
        return jsonify(ok=True)

    @app.post("/api/operations/teams/<int:team_id>/review")
    def review_team(team_id):
        """Approve or reject a waiting team: administrators and the item's approvers. {action, reason}"""
        signed_in()
        body = request.get_json(silent=True) or {}
        action, reason = body.get("action"), body.get("reason") or ""
        if action not in ("approve", "reject"):
            raise BookingError("Choose approve or reject.")
        if not isinstance(reason, str) or len(reason.strip()) > bookings.MAX_DESCRIPTION:
            raise BookingError(f"The reason can be at most {bookings.MAX_DESCRIPTION} characters.")
        cid = connection()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            thing = operations_item(cid)
            if not may_decide(cid, thing):
                raise BookingError("Only administrators and the approvers of Outdoor operations decide flight plans.", 403)
            row = cid.execute("SELECT * FROM operation_teams WHERE id=?", (team_id,)).fetchone()
            if row is None:
                raise BookingError("No such team.", 404)
            if row["status"] != "pending":
                raise BookingError("Only a team waiting for approval can be approved or rejected.", 409)
            note = reason.strip() if action == "reject" else None
            cid.execute("UPDATE operation_teams SET status=?, decided_by=?, decided_at=?, review_note=? WHERE id=?",
                        ("approved" if action == "approve" else "rejected", g.user["id"], utc_now(), note, team_id))
            slot = slot_row(cid, row["booking_id"])
            sync_slot(cid, slot["id"])
            if action == "approve":  # the first approved team asks for the booking; later ones join it
                external_event(cid, slot["id"], "joined")
            elif supersaas.config(cid, slot["place_id"]) and not cid.execute(
                    "SELECT 1 FROM operation_teams WHERE booking_id=? AND status!='rejected'", (slot["id"],)).fetchone():
                external_event(cid, slot["id"], "cancelled")  # nobody flies: what was booked there is cancelled
            span = when(slot["starts_at"], slot["ends_at"])
            crew = {c["id"] for c in crew_of(cid, team_id)}
            for uid in {row["pic_id"], row["created_by"], *crew} - {g.user["id"], None}:
                mail.notify(cid, uid, "booking_requests",
                            f"{'Approved' if action == 'approve' else 'Not approved'}: {slot['place']}, {span}",
                            f"{person_name(cid, g.user['id'])} "
                            + ("approved" if action == "approve" else "did not approve")
                            + f" the outdoor flight at {slot['place']} for {span}."
                            + (f"\n\nReason: {note}" if note else ""),
                            f"/agenda?item={thing['id']}&week={slot['starts_at'][:10]}")
        return jsonify(ok=True)

    @app.post("/api/operations/<int:booking_id>/external")
    def set_external(booking_id):
        """Administrators enter the external booking number of a requested slot ({ref}): it is then booked;
        an empty ref makes it requested again."""
        signed_in()
        if not g.user["is_admin"]:
            raise BookingError("Only administrators enter the booking number.", 403)
        ref = (request.get_json(silent=True) or {}).get("ref")
        if ref is not None and (not isinstance(ref, str) or len(ref.strip()) > 80):
            raise BookingError("The booking number is text of at most 80 characters.")
        ref = (ref or "").strip() or None
        cid = connection()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            slot = slot_row(cid, booking_id)
            ext = cid.execute("SELECT external, external_ref FROM operation_slots WHERE booking_id=?", (booking_id,)).fetchone()
            if ext["external"] != "mail":
                raise BookingError("This slot was not requested by mail.", 409)
            cid.execute("UPDATE operation_slots SET external_ref=?, external_status=?, booked_by=?, booked_at=?"
                        " WHERE booking_id=?", (ref, "booked" if ref else "requested", g.user["id"] if ref else None,
                                                utc_now() if ref else None, slot["id"]))
            log_booking(cid, slot["place_id"], booking_id, "booked" if ref else "requested", slot_text(slot),
                        ref or "", "Booking number entered" if ref else "Booking number removed")
            if ref and ref != ext["external_ref"]:
                mail_booked(cid, booking_id, ref)
        return jsonify(ok=True)

    @app.post("/api/operations/teams/<int:team_id>/flights")
    def link_flight(team_id):
        """Link a flight to a team by hand ({flight_id, action: link}), which takes it from any other team, or keep a
        flight out of a team ({action: unlink}). The team's PIC, whoever added it, administrators and approvers."""
        signed_in()
        body = request.get_json(silent=True) or {}
        if body.get("action") not in ("link", "unlink") or type(body.get("flight_id")) is not int:
            raise BookingError("Send flight_id and action link or unlink.")
        cid = connection()
        if not any(body["flight_id"] in {s["flight_id"] for s in e.get("sources") or []} for e in logbook()):
            raise BookingError("No such flight.", 404)
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            row = cid.execute("SELECT * FROM operation_teams WHERE id=?", (team_id,)).fetchone()
            if row is None:
                raise BookingError("No such team.", 404)
            if g.user["id"] not in (row["created_by"], row["pic_id"]) and not g.user["is_admin"] \
                    and not may_decide(cid, operations_item(cid)):
                raise BookingError("Only the team's PIC, the person who added it, administrators and approvers link flights.", 403)
            log_id, ac_id, idx, takeoff = links.flight_key(cid, body["flight_id"])
            key = (log_id, ac_id, idx)
            if body["action"] == "link":  # one team per flight
                cid.execute("DELETE FROM operation_flight_links WHERE log_id=? AND ac_id=? AND flight_idx=?"
                            " AND decision='linked'", key)
            cid.execute("INSERT INTO operation_flight_links(team_id,log_id,ac_id,flight_idx,takeoff_utc,decision,"
                        "decided_by,decided_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(team_id,log_id,ac_id,flight_idx)"
                        " DO UPDATE SET decision=excluded.decision, takeoff_utc=excluded.takeoff_utc,"
                        " decided_by=excluded.decided_by, decided_at=excluded.decided_at",
                        (team_id, *key, takeoff, "linked" if body["action"] == "link" else "unlinked", g.user["id"],
                         utc_now()))
        return jsonify(ok=True)

    @app.get("/api/admin/operation-pending")
    def pending_teams():
        """Teams waiting for approval, oldest first, for the People approval queue."""
        signed_in()
        if not g.user["is_admin"]:
            raise BookingError("Administrator access required.", 403)
        cid = connection()
        out = []
        for r in cid.execute(
                "SELECT o.*, b.starts_at, b.ends_at, p.name AS place, COALESCE(u.display_name,u.username) AS person"
                " FROM operation_teams o JOIN bookings b ON b.id=o.booking_id"
                " JOIN operation_slots s ON s.booking_id=b.id JOIN places p ON p.id=s.place_id"
                " JOIN users u ON u.id=o.pic_id"
                " WHERE o.status='pending' ORDER BY o.created_at, o.id"):
            prep = json.loads(r["preparation"] or "{}")
            out.append(dict(id=r["id"], booking_id=r["booking_id"], user_id=r["pic_id"], person=r["person"],
                            place=r["place"], start=r["starts_at"], end=r["ends_at"],
                            project=", ".join(p["name"] for p in projects_of(cid, r["id"])),
                            drones=[d["name"] for d in drones_of(cid, r["id"])], goal=r["goal"], crew=[c["name"] for c in crew_of(cid, r["id"])],
                            checks=prep.get("checks") or [], notam=prep.get("notam") or {},
                            area={k: (prep.get("area") or {}).get(k) for k in ("height_m", "buffer_m", "method", "inside", "own_area")},
                            submitted_at=r["created_at"]))
        return jsonify(teams=out)


# ---- the agenda's parts of the base pages (hooks, modules.HOOKS) and its administration routes outside the agenda

def place_fields(con, row, admin):
    """A location's booking settings for Locations (the "place" hook); the mailbox, mail and SuperSaaS settings for
    administrators only."""
    out = dict(booking_mode=row["booking_mode"], booking_provider=row["booking_provider"],
               booking_lead_hours=row["booking_lead_hours"])
    if admin:
        out.update(booking_mail_to=row["booking_mail_to"], booking_mail_text=row["booking_mail_text"],
                   supersaas=supersaas_settings(con, row))
    return out


def place_save(con, body, place_id, row):
    """The booking settings of an edited location (the "place_save" hook): the places columns to save; the SuperSaaS
    settings and bookers are written here, in the caller's transaction. ValueError when invalid."""
    mode, provider, lead, to, text = parse_booking_settings(body, row)
    cfg = supersaas_from_body(con, body, place_id) if body.get("booking_mode") == "supersaas" else None
    parse_supersaas_settings(con, body, place_id, cfg)
    return dict(booking_mode=mode, booking_provider=provider, booking_lead_hours=lead, booking_mail_to=to,
                booking_mail_text=text)


def is_booker(user, con=None):
    """Who may choose the Location bookings mails: administrators and the bookers of a location."""
    return bool(user["is_admin"]) or bool(con and con.execute(
        "SELECT 1 FROM place_bookers WHERE user_id=?", (user["id"],)).fetchone())


def server_status(con):
    """The SuperSaaS worker for the Server tab of Statistics (the "server" hook); None when no location uses it."""
    one = lambda sql, *args: con.execute(sql, args).fetchone()[0]  # noqa: E731
    if not one("SELECT COUNT(*) FROM places WHERE booking_mode='supersaas'"):
        return dict(supersaas=None)
    return dict(supersaas=dict(
        enabled=True, last_round=LAST_ROUND["at"], error=LAST_ROUND["error"],
        requested=one("SELECT COUNT(*) FROM operation_slots s JOIN bookings b ON b.id=s.booking_id"
                      " WHERE s.external='supersaas' AND s.external_status='requested' AND b.ends_at>?",
                      datetime.datetime.now().strftime("%Y-%m-%dT%H:%M")),
        cancels=one("SELECT COUNT(*) FROM supersaas_cancels WHERE tries<3")))


def activity(con, since):
    """Agenda bookings and planned flights made since `since` (UTC), and what waits for approval now (the "activity"
    hook of the Server tab)."""
    one = lambda sql, *args: con.execute(sql, args).fetchone()[0]  # noqa: E731
    return dict(
        bookings=one("SELECT COUNT(*) FROM bookings b WHERE created_at>=? AND NOT EXISTS"
                     " (SELECT 1 FROM operation_slots s WHERE s.booking_id=b.id)", since),
        planned=one("SELECT COUNT(*) FROM operation_teams WHERE created_at>=?", since),
        waiting=dict(bookings=one("SELECT COUNT(*) FROM bookings WHERE status='pending'"),
                     plans=one("SELECT COUNT(*) FROM operation_teams WHERE status='pending'")))


def usage_metrics():
    """Bookings and flight plans per person for the usage statistics (the "usage" hook, usage.py); bookings that a
    planned flight made count as its plan."""
    return [dict(key="bookings", label="Bookings", help="Bookings made in the agenda (not those of a planned flight)",
                 sql="SELECT user_id, created_at, 1 FROM bookings b WHERE created_at>=? AND created_at<?"
                     " AND NOT EXISTS (SELECT 1 FROM operation_slots s WHERE s.booking_id=b.id)"),
            dict(key="flight_plans", label="Flight plans", help="Outdoor flights planned",
                 sql="SELECT created_by, created_at, 1 FROM operation_teams WHERE created_by IS NOT NULL"
                     " AND created_at>=? AND created_at<?")]


LOCATION_LOG_ACTIONS = {"booked": ("booked",), "cancelled": ("cancelled",), "failed": ("not_booked", "cancel_failed"),
                        "requested": ("requested",)}


def register_admin(app, connection, require_admin):
    """Administration routes of the agenda used by base pages: testing a location's SuperSaaS settings (Locations)
    and the log of what the logbook did at locations booked elsewhere (Statistics)."""

    @app.post("/api/admin/places/<int:place_id>/supersaas/test")
    def admin_test_supersaas(place_id):
        """Test a location's SuperSaaS settings as sent (not saved): what they reach, or why not."""
        require_admin()
        con = connection()
        if not con.execute("SELECT 1 FROM places WHERE id=?", (place_id,)).fetchone():
            abort(404)
        try:
            cfg = supersaas_from_body(con, request.get_json(silent=True) or {}, place_id)
        except ValueError as exc:
            return jsonify(error=str(exc))
        return jsonify(test_supersaas(cfg))

    @app.get("/api/admin/location-bookings")
    def admin_location_bookings():
        """What the logbook did at locations booked elsewhere (SuperSaaS and mail) for the Statistics page (admins),
        newest first; ?action=booked|cancelled|failed|requested."""
        require_admin()
        con = connection()
        actions = LOCATION_LOG_ACTIONS.get(request.args.get("action", ""))
        where, args = ("l.action IN (%s)" % ",".join("?" * len(actions)), list(actions)) if actions else ("1", [])
        offset = max(0, request.args.get("offset", 0, type=int))
        limit = min(100, max(1, request.args.get("limit", 25, type=int)))
        total = con.execute(f"SELECT COUNT(*) FROM location_booking_log l WHERE {where}", args).fetchone()[0]
        rows = con.execute(
            "SELECT l.*, p.name AS place, COALESCE(u.display_name, u.username) AS actor,"
            " EXISTS(SELECT 1 FROM bookings b WHERE b.id=l.booking_id) AS slot_exists FROM location_booking_log l"
            " LEFT JOIN places p ON p.id=l.place_id LEFT JOIN users u ON u.id=l.actor_id"
            f" WHERE {where} ORDER BY l.id DESC LIMIT ? OFFSET ?", args + [limit, offset]).fetchall()
        return jsonify(total=total, offset=offset, limit=limit, entries=[
            {"id": r["id"], "created_at": r["created_at"], "place": r["place"] or "", "slot": r["booking_id"],
             "slot_exists": bool(r["slot_exists"]), "action": r["action"], "blocks": r["blocks"], "refs": r["refs"],
             "reason": r["reason"], "actor": r["actor"] or ""} for r in rows])
