"""The configuration of an aircraft over time: its hardware, entered by hand (drone_parts, and the named configuration
of a flight: named_configurations.py), and its software, from the logs. A flight shows what it flew with."""
import json
import re
from datetime import date, datetime, timedelta, timezone

from flask import abort, g, jsonify, request

from core import db
from fleet import aircraft_shared as shared
from fleet import named_configurations as named
from fleet import technical_log
from fleet.aircraft_shared import AircraftError, answers_errors
import web

routes = web.Routes()
VERSION = re.compile(r'^\d+\s+"?(.+?)"?$')  # 60400 "v6.4_stable-12-g0123abc"
SOFTWARE = (("airframe", "Airframe"), ("autopilot", "Autopilot version"), ("flight_plan", "Flight plan"))
IDS_PER_QUERY = 500
SECOND = 19  # characters of 2026-12-21T10:38:00


# ---- Hardware

def part_rows(con, drone_id):
    """The changes of each part, oldest first: {part: [rows]}."""
    parts = {}
    for row in con.execute("SELECT * FROM drone_parts WHERE drone_id=? ORDER BY COALESCE(fitted_on,''), id",
                           (drone_id,)):
        parts.setdefault(row["part"].casefold(), []).append(row)
    return {rows[-1]["part"]: rows for _, rows in sorted(parts.items())}


def in_order(con, drone_id, names):
    """Part names in the order set by hand; those without a place in it follow as they were."""
    places = {row["part"].casefold(): row["position"]
              for row in con.execute("SELECT part, position FROM drone_part_order WHERE drone_id=?", (drone_id,))}
    return sorted(names, key=lambda name: places.get(name.casefold(), len(places)))


def fitted_at(rows, moment):
    """The row of a part that was fitted at a moment (a day or a UTC time, as text: a day counts from its start)."""
    earlier = [row for row in rows if (row["fitted_on"] or "")[:SECOND] <= moment[:SECOND]]
    return earlier[-1] if earlier and earlier[-1]["value"] else None


def flown(entries):
    """[(takeoff or None, number of flights, seconds, parts by its configuration)] of [(flight, parts)]; a paper
    record counts all its flights."""
    return [((f.get("takeoff_utc") or "")[:SECOND] or None, f.get("flight_count") or 1, f.get("duration_s") or 0, parts)
            for f, parts in entries]


def set_value(part, rows, takeoff, parts):
    """The value a flight's configuration gives a part, or None when it says nothing else than the part's history."""
    line = parts.get(part.casefold())
    if line is None:
        return None
    fitted = fitted_at(rows, takeoff) if takeoff else None
    return None if fitted and fitted["value"].casefold() == line["value"].casefold() else line["value"]


def part_payload(part, rows, entries):
    """entries: as from flown(). A flight counts for the value of its configuration (by_configuration), else for the one
    fitted at its takeoff (history)."""
    history, flights, by_configuration = [], [], {}
    for takeoff, count, seconds, parts in entries:
        value = set_value(part, rows, takeoff, parts)
        if value is not None:
            total = by_configuration.setdefault(value.casefold(), dict(value=value, flights=0, duration_s=0))
            total["flights"] += count
            total["duration_s"] += seconds
        elif takeoff:
            flights.append((takeoff, count, seconds))
    for row, following in zip(rows, [*rows[1:], None]):
        start = (row["fitted_on"] or "")[:SECOND]
        end = (following["fitted_on"] or "")[:SECOND] if following else None
        during = [(count, seconds) for takeoff, count, seconds in flights
                  if start <= takeoff and (end is None or takeoff < end)]
        history.append(dict(id=row["id"], value=row["value"], since=row["fitted_on"],
                            until=following["fitted_on"] if following else None, entry_id=row["entry_id"],
                            flights=sum(count for count, _ in during), duration_s=sum(s for _, s in during)))
    return dict(part=part, history=history[::-1], by_configuration=list(by_configuration.values()))


# ---- Software

def version_text(raw):
    match = VERSION.match(raw)
    return match.group(1) if match else raw


def software_of(con, flight_ids):
    """{flight number: {airframe, autopilot, flight_plan}} from the logs of these flights."""
    found = {}
    for start in range(0, len(flight_ids), IDS_PER_QUERY):
        ids = flight_ids[start:start + IDS_PER_QUERY]
        for row in con.execute("SELECT f.id, a.autopilot_versions, a.airframe_name, a.flight_plan_name FROM flights f"
                               f" JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id IN ({','.join('?' * len(ids))})",
                               ids):
            versions = json.loads(row["autopilot_versions"] or "[]")
            found[row["id"]] = dict(airframe=row["airframe_name"], flight_plan=row["flight_plan_name"],
                                    autopilot=", ".join(version_text(str(version)) for version in versions))
    return found


def flown_with(flight, software):
    """The software of a flight: each item from the first of its recordings that has it."""
    recordings = [software.get(source["flight_id"], {}) for source in flight.get("sources") or []]
    return {key: next((item[key] for item in recordings if item.get(key)), None) for key, _ in SOFTWARE}


def software_payload(con, flights):
    """Each item with its successive values, the last flown first."""
    flights = sorted((f for f in flights if f.get("takeoff_utc") and f.get("sources")), key=lambda f: f["takeoff_utc"])
    software = software_of(con, [source["flight_id"] for f in flights for source in f["sources"]])
    items = []
    for key, label in SOFTWARE:
        history = []
        for flight in flights:
            value, day = flown_with(flight, software)[key], flight["takeoff_utc"][:10]
            if not value:
                continue
            if not history or history[-1]["value"] != value:
                history.append(dict(value=value, since=day, until=day, flights=0, duration_s=0))
            history[-1]["until"] = day
            history[-1]["flights"] += 1
            history[-1]["duration_s"] += flight.get("duration_s") or 0
        if history:
            items.append(dict(item=label, history=history[::-1]))
    return items


# ---- Reading

@routes.get("/api/drones/<int:drone_id>/configuration")
def drone_configuration(drone_id):
    con = web.conn()
    drone = shared.visible_drone(con, drone_id)
    flights = shared.flights_of(drone_id)
    configurations = named.of_drone(con, drone_id)
    choices = list(zip(flights, named.choices_for(con, configurations, flights)))
    entries = [(flight, named.parts_of(choice, configurations)) for flight, choice in choices]
    counted, parts = flown(entries), part_rows(con, drone_id)
    known = {part.casefold() for part in parts}
    only_configured = {key: line["part"] for _, lines in entries for key, line in lines.items() if key not in known}
    parts.update({part: [] for part in only_configured.values()})
    return jsonify(hardware=[part_payload(part, parts[part], counted) for part in in_order(con, drone_id, parts)],
                   configurations=named.totals(configurations, choices), software=software_payload(con, flights),
                   can_change=shared.can_add(con, drone))


def of_flight(con, entry):
    """What a flight flew with, for the flight page: the parts fitted at its takeoff, and the software in its logs."""
    takeoff = entry.get("takeoff_utc") or ""
    parts = part_rows(con, entry["drone_id"]) if takeoff and entry.get("drone_id") else {}
    fitted = {part: fitted_at(rows, takeoff) for part, rows in parts.items()}
    hardware = {part.casefold(): dict(part=part, value=row["value"]) for part, row in fitted.items() if row}
    named_payload = {}
    order = []
    if entry.get("drone_id"):
        configurations = named.of_drone(con, entry["drone_id"])
        chosen = named.choices_for(con, configurations, [entry])[0]
        hardware.update(named.parts_of(chosen, configurations))
        order = in_order(con, entry["drone_id"], hardware)
        choices = [{key: row[key] for key in ("id", "name", "description")} for row in configurations.values()]
        named_payload = dict(named=configurations.get(chosen.configuration_id), source=chosen.source,
                             unknown=chosen.unknown, choices=choices)
    software = flown_with(entry, software_of(con, [source["flight_id"] for source in entry.get("sources") or []]))
    return {**named_payload, "hardware": [hardware[part] for part in order],
            "software": [dict(item=label, value=software[key]) for key, label in SOFTWARE if software[key]]}


# ---- Changing parts

def moment_field(raw):
    """When a part was fitted: a day (YYYY-MM-DD), a time with its zone (kept in UTC), or None (from the start)."""
    if not isinstance(raw, str) or "T" not in raw:
        return shared.date_field(raw, "The date", past=True)
    try:
        moment = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if moment.tzinfo is None:
            raise ValueError("no time zone")
        moment = moment.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise AircraftError("The time must be a date and time with a time zone.") from None
    if moment > datetime.now(timezone.utc) + timedelta(days=1):
        raise AircraftError("The time cannot be in the future.")
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def part_fields(body):
    return (shared.text_field(body.get("value"), "What is fitted", 200, required=False),
            moment_field(body.get("fitted_on")))


def check_order(rows, moment):
    """A day alone counts from its start: on a day that has a change with a time, that would put this one before it
    without anyone noticing."""
    if moment and len(moment) == 10 and any((row["fitted_on"] or "").startswith(moment + "T") for row in rows):
        raise AircraftError("This part has another change with a time on that day: enter a time here too.")


def rows_of(con, drone_id, part):
    return next((rows for name, rows in part_rows(con, drone_id).items() if name.casefold() == part.casefold()), [])


def log_text(part, old, new, note):
    if not old:
        change = f"{part}: {new} fitted."
    elif not new:
        change = f"{part}: {old} removed."
    else:
        change = f"{part}: {old} replaced by {new}."
    return f"{change} {note}".strip()


@routes.post("/api/drones/<int:drone_id>/parts")
@answers_errors
def change_part(drone_id):
    """{part, value (empty: removed), fitted_on, note, log: also write it in the technical log}. fitted_on: a day
    or a time, also before the values already entered; empty: from the start."""
    con = web.conn()
    shared.drone_to_change(con, drone_id, shared.can_add)
    body = request.get_json(silent=True) or {}
    part = shared.text_field(body.get("part"), "The part", 60)
    value, moment = part_fields(body)
    note = shared.text_field(body.get("note"), "The note", 1000, required=False)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        rows = rows_of(con, drone_id, part)
        old = fitted_at(rows, moment or "")
        if not value and old is None:
            raise AircraftError("Enter what is fitted.")
        if moment is None and any(row["fitted_on"] is None for row in rows):
            raise AircraftError("The date is required: what was fitted from the start is already entered.")
        check_order(rows, moment)
        entry_id = None
        if body.get("log"):
            text = log_text(part, old and old["value"], value, note)
            entry_id = technical_log.insert_entry(con, drone_id, (moment or date.today().isoformat())[:10], text)
        con.execute("INSERT INTO drone_parts(drone_id,part,value,fitted_on,entry_id,created_by,created_at)"
                    " VALUES (?,?,?,?,?,?,?)",
                    (drone_id, rows[-1]["part"] if rows else part, value, moment, entry_id, g.user["id"], web.now()))
    return jsonify(ok=True), 201


def part_to_change(con, part_id):
    row = con.execute("SELECT * FROM drone_parts WHERE id=?", (part_id,)).fetchone()
    if row is None:
        abort(404)
    shared.drone_to_change(con, row["drone_id"], shared.can_add)
    return row


@routes.put("/api/drone-parts/<int:part_id>")
@answers_errors
def correct_part(part_id):
    """Correct what was entered: {value, fitted_on}."""
    con = web.conn()
    row = part_to_change(con, part_id)
    value, moment = part_fields(request.get_json(silent=True) or {})
    if not value and row["value"]:
        raise AircraftError("Enter what is fitted; Change part removes it.")
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        others = [other for other in rows_of(con, row["drone_id"], row["part"]) if other["id"] != part_id]
        check_order(others, moment)
        con.execute("UPDATE drone_parts SET value=?, fitted_on=? WHERE id=?", (value, moment, part_id))
    return jsonify(ok=True)


@routes.put("/api/drones/<int:drone_id>/parts")
@answers_errors
def rename_part(drone_id):
    """{part, name}: another name for a part, in its whole history and in the configurations."""
    con = web.conn()
    shared.drone_to_change(con, drone_id, shared.can_add)
    body = request.get_json(silent=True) or {}
    part = shared.text_field(body.get("part"), "The part", 60)
    name = shared.text_field(body.get("name"), "The name", 60)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        rows = rows_of(con, drone_id, part)
        if name.casefold() != part.casefold() and (rows_of(con, drone_id, name)
                                                   or named.lists_part(con, drone_id, name)):
            raise AircraftError(f"This aircraft already has {name}.", 409)
        if not named.rename_in_parts(con, drone_id, part, name) and not rows:
            raise AircraftError(f"This aircraft has no {part}.", 404)
        con.executemany("UPDATE drone_parts SET part=? WHERE id=?", [(name, row["id"]) for row in rows])
        # Replaces the place of a part of that name that is no longer there
        con.execute("UPDATE OR REPLACE drone_part_order SET part=? WHERE drone_id=? AND part=?",
                    (name, drone_id, part))
    return jsonify(ok=True)


@routes.put("/api/drones/<int:drone_id>/part-order")
@answers_errors
def order_parts(drone_id):
    """{parts: [names]}: the order in which the parts show, here and on the flight page."""
    con = web.conn()
    shared.drone_to_change(con, drone_id, shared.can_add)
    names = (request.get_json(silent=True) or {}).get("parts")
    if not isinstance(names, list):
        raise AircraftError("The parts must be a list of names.")
    names = [shared.text_field(name, "The part", 60) for name in names]
    if len({name.casefold() for name in names}) < len(names):
        raise AircraftError("Each part can be in the order only once.")
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        fitted = {part.casefold() for part in part_rows(con, drone_id)}
        for name in names:
            if name.casefold() not in fitted and not named.lists_part(con, drone_id, name):
                raise AircraftError(f"This aircraft has no {name}.", 409)
        con.execute("DELETE FROM drone_part_order WHERE drone_id=?", (drone_id,))
        con.executemany("INSERT INTO drone_part_order(drone_id,part,position) VALUES (?,?,?)",
                        [(drone_id, name, position) for position, name in enumerate(names)])
    return jsonify(ok=True)


@routes.delete("/api/drone-parts/<int:part_id>")
def delete_part(part_id):
    """Take back one change entered by mistake; its technical log entry stays."""
    con = web.conn()
    part_to_change(con, part_id)
    with db.write_lock, con:
        con.execute("DELETE FROM drone_parts WHERE id=?", (part_id,))
    return jsonify(ok=True)
