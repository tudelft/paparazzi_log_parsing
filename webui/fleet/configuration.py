"""The configuration of an aircraft over time: its hardware, entered by hand (drone_parts), and its software, from the
logs. A flight shows what it flew with."""
import json
import re
from datetime import date

from flask import abort, g, jsonify, request

from core import db
from fleet import aircraft_shared as shared
from fleet import technical_log
from fleet.aircraft_shared import AircraftError, answers_errors
import web

routes = web.Routes()
VERSION = re.compile(r'^\d+\s+"?(.+?)"?$')  # 60400 "v6.4_stable-12-g0123abc"
SOFTWARE = (("airframe", "Airframe"), ("autopilot", "Autopilot version"), ("flight_plan", "Flight plan"))
IDS_PER_QUERY = 500


# ---- Hardware

def part_rows(con, drone_id):
    """The changes of each part, oldest first: {part: [rows]}."""
    parts = {}
    for row in con.execute("SELECT * FROM drone_parts WHERE drone_id=? ORDER BY COALESCE(fitted_on,''), id",
                           (drone_id,)):
        parts.setdefault(row["part"].casefold(), []).append(row)
    return {rows[-1]["part"]: rows for _, rows in sorted(parts.items())}


def fitted_on(rows, day):
    """The row of a part that was fitted on a day; a part changed that day counts as the new one."""
    earlier = [row for row in rows if (row["fitted_on"] or "") <= day]
    return earlier[-1] if earlier and earlier[-1]["value"] else None


def flight_days(flights):
    """[(day, number of flights)]; a paper record counts all its flights."""
    return [((f.get("takeoff_utc") or "")[:10], f.get("flight_count") or 1) for f in flights]


def part_payload(part, rows, days):
    history = []
    for row, following in zip(rows, [*rows[1:], None]):
        start, end = row["fitted_on"] or "", following["fitted_on"] or "" if following else None
        flown = sum(count for day, count in days if day and start <= day and (end is None or day < end))
        history.append(dict(id=row["id"], value=row["value"], since=row["fitted_on"], until=end or None,
                            entry_id=row["entry_id"], flights=flown))
    return dict(part=part, history=history[::-1])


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
                history.append(dict(value=value, since=day, until=day, flights=0))
            history[-1]["until"] = day
            history[-1]["flights"] += 1
        if history:
            items.append(dict(item=label, history=history[::-1]))
    return items


# ---- Reading

@routes.get("/api/drones/<int:drone_id>/configuration")
def drone_configuration(drone_id):
    con = web.conn()
    drone = shared.visible_drone(con, drone_id)
    flights = shared.flights_of(drone_id)
    days = flight_days(flights)
    return jsonify(hardware=[part_payload(part, rows, days) for part, rows in part_rows(con, drone_id).items()],
                   software=software_payload(con, flights), can_change=shared.can_add(con, drone))


def of_flight(con, entry):
    """What a flight flew with, for the flight page: the parts fitted on its date, and the software in its logs."""
    day = (entry.get("takeoff_utc") or "")[:10]
    parts = part_rows(con, entry["drone_id"]) if day and entry.get("drone_id") else {}
    fitted = {part: fitted_on(rows, day) for part, rows in parts.items()}
    software = flown_with(entry, software_of(con, [source["flight_id"] for source in entry.get("sources") or []]))
    return {"hardware": [dict(part=part, value=row["value"]) for part, row in fitted.items() if row],
            "software": [dict(item=label, value=software[key]) for key, label in SOFTWARE if software[key]]}


# ---- Changing parts

def part_fields(body):
    return (shared.text_field(body.get("value"), "What is fitted", 200, required=False),
            shared.date_field(body.get("fitted_on"), "The date", past=True))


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
    """{part, value (empty: removed), fitted_on, note, log: also write it in the technical log}. fitted_on may be in
    the past, also before the values already entered; empty: from the start."""
    con = web.conn()
    shared.drone_to_change(con, drone_id, shared.can_add)
    body = request.get_json(silent=True) or {}
    part = shared.text_field(body.get("part"), "The part", 60)
    value, day = part_fields(body)
    note = shared.text_field(body.get("note"), "The note", 1000, required=False)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        rows = next((rows for name, rows in part_rows(con, drone_id).items() if name.casefold() == part.casefold()), [])
        old = fitted_on(rows, day or "")
        if not value and old is None:
            raise AircraftError("Enter what is fitted.")
        if day is None and any(row["fitted_on"] is None for row in rows):
            raise AircraftError("The date is required: what was fitted from the start is already entered.")
        entry_id = None
        if body.get("log"):
            text = log_text(part, old and old["value"], value, note)
            entry_id = technical_log.insert_entry(con, drone_id, day or date.today().isoformat(), text)
        con.execute("INSERT INTO drone_parts(drone_id,part,value,fitted_on,entry_id,created_by,created_at)"
                    " VALUES (?,?,?,?,?,?,?)",
                    (drone_id, rows[-1]["part"] if rows else part, value, day, entry_id, g.user["id"], web.now()))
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
    """Correct what was entered: {value, fitted_on}, and {part} for the name of the part in its whole history."""
    con = web.conn()
    row = part_to_change(con, part_id)
    body = request.get_json(silent=True) or {}
    value, day = part_fields(body)
    if not value and row["value"]:
        raise AircraftError("Enter what is fitted; Change part removes it.")
    part = shared.text_field(body.get("part"), "The part", 60)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        names = {name.casefold() for name in part_rows(con, row["drone_id"])} - {row["part"].casefold()}
        if part.casefold() in names:
            raise AircraftError(f"This aircraft already has {part}.", 409)
        con.execute("UPDATE drone_parts SET part=? WHERE drone_id=? AND part=?", (part, row["drone_id"], row["part"]))
        con.execute("UPDATE drone_parts SET value=?, fitted_on=? WHERE id=?", (value, day, part_id))
    return jsonify(ok=True)


@routes.delete("/api/drone-parts/<int:part_id>")
def delete_part(part_id):
    """Take back one change entered by mistake; its technical log entry stays."""
    con = web.conn()
    part_to_change(con, part_id)
    with db.write_lock, con:
        con.execute("DELETE FROM drone_parts WHERE id=?", (part_id,))
    return jsonify(ok=True)
