"""Overview pages: Home (home.py builds its cards), Statistics, Review (conflicts to resolve) and missing preflight checks.

app.py adds the routes (web.Routes).
"""
import bisect
from datetime import datetime, timezone
import json
import re

from flask import current_app, g, jsonify, request, send_from_directory

from logbook import attachments
from core import db
from logbook import historical
from logbook import home
from logbook import incomplete
from logbook import unregistered
from logbook import links
from logbook import weather
import web
from accounts import welcome
from core.config import env_bool

routes = web.Routes()


@routes.get("/review")
def review_page():
    return send_from_directory(web.PAGES_DIR, "review.html")


def review_entry(r):
    """What the review page shows of a logbook row."""
    crew = {role: (r.get(role + "_user") or {}).get("display_name") or r.get(role) for role in web.app_py.ROLES}
    return dict({k: r.get(k) for k in ("takeoff_utc", "landing_utc", "duration_s", "verdict", "aircraft", "drone_id",
                                        "project_name", "takeoff_place", "takeoff_place_short", "goal", "comment", "flight_count",
                                        "record_kind", "reference")},
                **crew, flight_ids=[s["flight_id"] for s in r.get("sources") or []],
                log_types=sorted({s["log_type"] for s in r.get("sources") or []}),
                record_id=r.get("manual_id"), can_edit=bool(r.get("can_edit_record") if r.get("manual_id")
                                                            else r.get("can_edit_project")))


@routes.get("/api/review")
def review_queue():
    """Open paper <-> log cases a person has to decide (#49): possible duplicates, paper records where only another
    aircraft flew at that time, and conflicts nobody accepted yet. Built from the rows the user can see, from the
    same read model as the logbook; decisions go through /api/links and need edit rights."""
    con = web.conn()
    rows = web.app_py.logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"), copy=False)
    telemetry = [r for r in rows if r["source_type"] == "telemetry"]
    by_flight = {s["flight_id"]: r for r in telemetry for s in r["sources"]}
    decided = {(d["record_id"], d["flight_id"]) for d in links.resolved(con)}
    cases = []
    timed_telemetry = None
    for p in rows:
        if p["source_type"] != "paper":
            continue
        paper = review_entry(p)
        if p.get("possible_duplicates"):
            candidates = [review_entry(by_flight[d["flight_ids"][0]]) for d in p["possible_duplicates"]
                          if d["flight_ids"] and d["flight_ids"][0] in by_flight]
            cases.append(dict(kind="possible duplicate", paper=paper, candidates=candidates))
            continue
        window = links.paper_window(dict(date=p["takeoff_utc"][:10], takeoff_time=p["takeoff_utc"][11:19] or None,
                                         kind=p["record_kind"], duration_s=p["duration_s"]))
        if window is None:
            continue
        if timed_telemetry is None:
            timed_telemetry = []
            for i, r in enumerate(telemetry):
                if r.get("takeoff_utc") and not r.get("linked_records"):
                    start = links._ts(r["takeoff_utc"])
                    if start is not None:
                        timed_telemetry.append((start, i))
            timed_telemetry.sort()
        left = bisect.bisect_left(timed_telemetry, (window[0], -1))
        right = bisect.bisect_right(timed_telemetry, (window[1], len(telemetry)))
        # Keep the original logbook order, not the index's chronological order.
        nearby = (telemetry[i] for i in sorted(i for _, i in timed_telemetry[left:right]))
        others = [review_entry(r) for r in nearby
                  if r["drone_id"] != p["drone_id"]
                  and not any((p["manual_id"], s["flight_id"]) in decided for s in r["sources"])]
        if others:
            cases.append(dict(kind="other aircraft", paper=paper, candidates=others))
    for r in telemetry:
        open_conflicts = [c for c in r.get("conflicts") or [] if not c.get("reviewed_by")]
        if open_conflicts:
            cases.append(dict(kind="conflict", entry=review_entry(r), conflicts=open_conflicts,
                              linked_records=r["linked_records"]))
    cases.sort(key=lambda c: ((c.get("paper") or c.get("entry"))["aircraft"] or "",
                              (c.get("paper") or c.get("entry"))["takeoff_utc"] or ""))
    visible = {p["manual_id"] for p in rows if p["source_type"] == "paper"} | {
        l["id"] for r in telemetry for l in r.get("linked_records") or []}
    recent = [dict(r) for r in con.execute(
        "SELECT k.record_id, k.same, k.created_at, COALESCE(u.display_name, u.username) AS by_name,"
        " (SELECT reference FROM flight_records WHERE id=k.record_id) AS reference, f.id AS flight_id"
        " FROM flight_links k LEFT JOIN users u ON u.id=k.created_by"
        " JOIN aircraft a ON a.log_id=k.log_id AND COALESCE(a.ac_id, ?)=k.ac_id"
        " JOIN flights f ON f.aircraft_id=a.id AND f.idx=k.idx"
        " WHERE k.origin='manual' ORDER BY k.created_at DESC, k.id DESC LIMIT 200", (links.NO_AC_ID,))
        if r["record_id"] in visible][:30]
    return jsonify(cases=cases, recent=recent)


@routes.post("/api/review/conflicts")
def accept_conflict():
    """Accept the log value for one conflict (record, field, both values as shown); other values reopen it."""
    body = request.get_json(silent=True) or {}
    record_id, field = body.get("record_id"), body.get("field")
    paper, log = body.get("paper"), body.get("log")
    if type(record_id) is not int or field not in ("aircraft", "project", "place", "PIC", "PAC", "GCS"):
        return jsonify(error="record_id and field are required"), 400
    con = web.conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = historical.visible(con, g.user, record_id)
            if not historical.can_edit(con, g.user, row["project_id"]):
                raise historical.RecordError("Edit access to the project is required to change this record.", 403)
            con.execute("INSERT OR REPLACE INTO conflict_reviews(record_id, field, paper, log, reviewed_by, reviewed_at)"
                        " VALUES (?,?,?,?,?,?)", (record_id, field, str(paper), str(log), g.user["id"], web.now()))
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@routes.get("/home")
def home_page():
    return send_from_directory(web.PAGES_DIR, "home.html")


def home_place_choices(con, rows):
    today = datetime.now(timezone.utc).date()
    choices = home.places(con, rows, g.user, today)
    stored = con.execute("SELECT home_place_id FROM users WHERE id=?", (g.user["id"],)).fetchone()[0]
    return choices, stored


@routes.get("/api/home")
def home_data():
    """The Home page's read model for the current user; everything comes from what they can already see (the
    logbook rows, visible attachments, their own qualifications, logs and bookings). Trainings and admin queues
    are read by the page from their own endpoints."""
    con = web.conn()
    today = datetime.now(timezone.utc).date()
    rows = web.app_py.logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"), copy=False)
    choices, stored = home_place_choices(con, rows)
    where, params = web.app_py.list_clause("l.")
    mine, mine_params = web.app_py.uploader_clause("l.")
    open_flights = incomplete.missing(con)[0]
    failed = con.execute(f"SELECT COUNT(*) FROM logs l WHERE {where} AND {mine} AND l.status='error'",
                         (*params, *mine_params)).fetchone()[0]
    return jsonify(
        user=dict(id=g.user["id"], display_name=g.user["display_name"] or g.user["username"],
                  is_admin=bool(g.user["is_admin"])),
        projects=home.projects(con, rows, g.user["id"]),
        logbook=web.app_py.has_logbook(con),  # without: the flight cards are left out (also when switched on)
        flying=home.flying(rows, g.user["id"], today),
        all_flying=home.flying(rows, None, today),
        recent=home.recent(rows),
        media=home.media(con, g.user, attachments.visible),
        messages=welcome.home_messages(con, g.user),
        qualifications=home.qualification_alerts(con, g.user["id"], today),
        aircraft=home.my_aircraft(con, rows, g.user["id"]),
        cards=home_cards(con),
        logs=dict(failed=failed),
        incomplete=dict(flights=len(open_flights), date=sum(bool(e["date_log_ids"]) for e in open_flights),
                        location=sum(bool(e["location"]) for e in open_flights)),
        review=len(review_queue().get_json()["cases"]),
        preflight=len(web.app_py.preflight_missing(con)),  # your own flights to confirm (PIC or uploader)
        preflight_overdue=web.app_py.preflight_overdue(con),  # administrators only
        unregistered=len(unregistered.missing(con)),  # your own flights without a fleet aircraft (PIC or uploader)
        unregistered_overdue=unregistered.overdue(con),  # administrators only
        category_check=home.category_checks(rows, today) if g.user["is_admin"] else None,
        **web.MODULES.extend("home", con, g.user),  # e.g. the agenda's bookings
        places=[dict(id=p["id"], name=p["name"]) for p in choices],
        place_id=home.default_place(choices, stored), place_saved=stored if stored in {p["id"] for p in choices} else None,
        thumbnails=bool(current_app.config.get("ATTACHMENT_FFMPEG")))


@routes.get("/api/home/weather")
def home_weather():
    """Forecast for the next hours at a place the user can pick on the Home page (browser session only: it may
    call the weather service)."""
    web.session_required()
    con = web.conn()
    place_id = request.args.get("place", "")
    choices, _ = home_place_choices(con, web.app_py.logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"), copy=False))
    if not place_id.isdigit() or int(place_id) not in {p["id"] for p in choices}:
        return jsonify(error="Choose one of your places."), 404
    row = con.execute("SELECT name, shape FROM places WHERE id=?", (int(place_id),)).fetchone()
    try:
        lat, lon = home.place_centre(row["shape"])
        return jsonify(place=row["name"], **weather.forecast(lat, lon))
    except weather.WeatherError as exc:
        return jsonify(error=str(exc)), exc.status
    except (KeyError, IndexError, TypeError, ValueError):
        return jsonify(error="The place has no usable position."), 400


# The cards of the Home page that each user may show, hide and order (Customize); the notices and Needs your attention
# stay at the top for everyone. By default only the original cards are on (Flying, Today, Recent flights, Latest
# media) and Your projects; the others are added with Customize. Someone whose logbook is empty (has_logbook) gets
# Your qualifications, Training and Documents on by default instead, and the page leaves out the flight cards
# (Flying, Recent flights, Latest media) for them whatever they chose, until a log or paper record is there. Flying has an Only mine tick box (flying_mine, default on), kept with
# the cards. Modules add their cards with the home_cards hook (the agenda: Coming up, with coming_mine).
HOME_CARDS = ("flying", "weather", "recent", "media", "projects", "qualifications", "training", "aircraft", "documents")


HOME_CARDS_OFF = ("qualifications", "training", "aircraft", "documents")
HOME_CARDS_OFF_NO_LOGBOOK = ("aircraft",)


HOME_OPTIONS = {"flying_mine": True}


def home_card_set(logbook=True):
    """(cards, off by default, Only mine options): the base cards with those of modules after the card they name."""
    cards, off, options = list(HOME_CARDS), list(HOME_CARDS_OFF if logbook else HOME_CARDS_OFF_NO_LOGBOOK), dict(HOME_OPTIONS)
    for c in web.MODULES.collect("home_cards"):
        cards.insert(cards.index(c["after"]) + 1 if c.get("after") in cards else len(cards), c["key"])
        off += [c["key"]] if c.get("off") else []
        options.update(c.get("options") or {})
    return cards, off, options


def home_saved(con):
    raw = con.execute("SELECT home_cards FROM users WHERE id=?", (g.user["id"],)).fetchone()[0]
    try:
        saved = json.loads(raw) if raw else {}
    except ValueError:
        saved = {}
    return saved if isinstance(saved, dict) else {}


def home_cards(con):
    """The user's Home cards: {order, off, saved} and the Only mine choices; the default when none is saved. Cards
    added later are appended, off when they are off by default; cards no longer offered are dropped."""
    saved = home_saved(con)
    cards, default_off, defaults = home_card_set()
    options = {k: bool(saved.get(k, v)) for k, v in defaults.items()}
    if not isinstance(saved.get("order"), list):
        if not web.app_py.has_logbook(con):  # the default of someone with an empty logbook
            default_off = home_card_set(logbook=False)[1]
        return dict(order=cards, off=default_off, saved=False, **options)
    order = [c for c in saved["order"] if c in cards]
    new = [c for c in cards if c not in order]
    off = [c for c in saved.get("off") or [] if c in cards] + [c for c in new if c in default_off]
    return dict(order=order + new, off=off, saved=True, **options)


@routes.put("/api/home/cards")
def set_home_cards():
    """Save the current user's Home cards ({order, off}; {"default": true} goes back to the default cards) and/or an
    Only mine choice ({"flying_mine": bool} or {"coming_mine": bool}); what is not sent is kept."""
    web.session_required()
    body = request.get_json(silent=True) or {}
    con = web.conn()
    saved = home_saved(con)
    cards, _, options = home_card_set()
    if body.get("default"):
        saved.pop("order", None)
        saved.pop("off", None)
    elif "order" in body or "off" in body:
        order, off = body.get("order"), body.get("off")
        if not (isinstance(order, list) and isinstance(off, list) and all(c in cards for c in order + off)
                and len(set(order)) == len(order)):
            return jsonify(error="Unknown Home cards."), 400
        saved.update(order=order, off=sorted(set(off)))
    for key in options:
        if key in body:
            if not isinstance(body[key], bool):
                return jsonify(error=f"{key} must be true or false."), 400
            saved[key] = body[key]
    con.execute("UPDATE users SET home_cards=? WHERE id=?", (json.dumps(saved) if saved else None, g.user["id"]))
    con.commit()
    return jsonify(ok=True, cards=home_cards(con))


@routes.put("/api/account/home")
def set_home_place():
    """The Home page's weather place for the current user; null goes back to the most-flown place."""
    web.session_required()
    con = web.conn()
    value = (request.get_json(silent=True) or {}).get("place_id")
    if value is not None:
        choices, _ = home_place_choices(con, web.app_py.logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"), copy=False))
        if type(value) is not int or value not in {p["id"] for p in choices}:
            return jsonify(error="Choose one of your outdoor places."), 400
    con.execute("UPDATE users SET home_place_id=? WHERE id=?", (value, g.user["id"]))
    con.commit()
    return jsonify(ok=True, place_id=value)


@routes.get("/stats")
def stats_page():
    return send_from_directory(web.PAGES_DIR, "stats.html")


@routes.get("/api/stats")
def stats():
    """Flight hours by aircraft, project, PIC and PAC.

    Visibility matches the logbook (see flight_own_clause): admins get every flight; everyone else only
    flights on projects they belong to, plus logs they uploaded that are not in a project yet. An SD log
    and a GCS log of the same flight are counted once. Hours are only from those visible flights.
    """
    keys = ("aircraft", "aircraft_uid", "drone_id", "project_id", "project_name",
            "duration_s", "distance_m", "from_takeoff_m", "max_from_takeoff_m",
            "takeoff_utc", "date_ok", "date_override", "date_estimated", "verdict", "indoor", "simulation", "flight_count", "source_type",
            "pic", "pac", "pic_user", "pac_user", "operator_id", "operator_name", "operator_own",
            "category", "category_label", "authorisation_name", "tags", "tags_hidden")
    hide_unlinked = env_bool("HIDE_UNLINKED_AIRCRAFT")

    def payload():
        rows = web.app_py.logbook_rows(hide_unlinked=hide_unlinked, copy=False)
        logs = {s["log_id"]: s.get("size_bytes") for r in rows for s in r["sources"]}
        return dict(all=bool(g.user["is_admin"]),
                    logs=[{"id": identity, "size_bytes": size} for identity, size in logs.items()],
                    flights=[{**{k: r.get(k) for k in keys},
                              "log_ids": sorted({s["log_id"] for s in r["sources"]})} for r in rows])

    return web.app_py.logbook_response(web.app_py.logbook_key(False, hide_unlinked), ("stats",), payload)


@routes.get("/api/preflight/missing")
def preflight_missing_route():
    """The signed-in person's flights still without a pre-flight inspection (see preflight_missing); ?since= limits
    them to logs uploaded since then (the dialog after an upload). ?visit=1: the question when the person opens the
    site (theme.js), never while an administrator views as someone else or with an API key."""
    since = request.args.get("since") or None
    if since and not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", since):
        return jsonify(error="since must be a UTC time like 2026-01-31T12:00:00Z"), 400
    if request.args.get("visit") == "1" and (g.get("real_user") or g.get("via_key")):
        return jsonify(flights=[], days=web.app_py.PREFLIGHT_REMIND_DAYS)
    return jsonify(flights=web.app_py.preflight_missing(web.conn(), since), days=web.app_py.PREFLIGHT_REMIND_DAYS)
