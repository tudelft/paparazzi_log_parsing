"""Named configurations of an aircraft (drone_configurations): a short name, a description and any lines of a part and
its value ("Battery": "2x 6S", "Mass": "18.2 kg"). A flight can have one, with other values for that flight alone. What
it lists goes before the parts fitted by date (configuration.py)."""
import json
import re

from flask import abort, g, jsonify, request

from core import db
from fleet import aircraft_shared as shared
from fleet.aircraft_shared import AircraftError, answers_errors
import web

routes = web.Routes()
MAX_LINES = 40
MAX_FLIGHTS = 1000
NOT_IN_NAME = re.compile(r"[|:]")  # separators of the choices in a PprzGCS checklist


# ---- Reading

def payload(row):
    return dict(id=row["id"], name=row["name"], description=row["description"], parts=json.loads(row["parts"]))


def of_drone(con, drone_id):
    """{id: configuration} by name."""
    rows = con.execute("SELECT * FROM drone_configurations WHERE drone_id=? ORDER BY name", (drone_id,))
    return {row["id"]: payload(row) for row in rows}


def chosen_of(con, drone_id):
    """{flight number: (configuration id, its own parts)} of the recordings with a configuration of this aircraft; one
    of another aircraft, from before the flight was linked to this one, does not count."""
    rows = con.execute("SELECT f.id, f.configuration_id, f.configuration_parts FROM flights f"
                       " JOIN drone_configurations c ON c.id=f.configuration_id WHERE c.drone_id=?", (drone_id,))
    return {row["id"]: (row["configuration_id"], json.loads(row["configuration_parts"] or "[]")) for row in rows}


def chosen_for(entry, chosen):
    """(configuration id, own parts) of a logbook entry: from the first of its recordings that has one."""
    found = (chosen.get(source["flight_id"]) for source in entry.get("sources") or [])
    return next((choice for choice in found if choice), (None, []))


def parts_of(choice, named):
    """{part in lower case: {part, value}} a flight flew with by its configuration, its own values first."""
    configuration_id, own = choice
    if configuration_id is None:
        return {}
    return {line["part"].casefold(): line for line in [*named[configuration_id]["parts"], *own]}


def totals(named, flights):
    """The configurations with their flights, then the flights without one (id None). flights: [(entry, choice)]."""
    rows = {key: dict(row, flights=0, duration_s=0, last=None) for key, row in named.items()}
    rows[None] = dict(id=None, flights=0, duration_s=0, last=None)
    for entry, (configuration_id, _) in flights:
        row = rows[configuration_id]
        row["flights"] += entry.get("flight_count") or 1
        row["duration_s"] += entry.get("duration_s") or 0
        row["last"] = max(row["last"] or "", entry.get("takeoff_utc") or "") or None
    return [row for key, row in rows.items() if key is not None or named and row["flights"]]


# ---- Changing configurations

def parts_field(raw):
    """[{part, value}] of a request as JSON; lines left empty are dropped."""
    if not isinstance(raw or [], list) or any(not isinstance(line, dict) for line in raw or []):
        raise AircraftError("The parts must be a list of a part and its value.")
    lines = [{key: shared.text_field(line.get(key), label, limit, required=False)
              for key, label, limit in (("part", "The part", 60), ("value", "The value", 200))} for line in raw or []]
    lines = [line for line in lines if line["part"] or line["value"]]
    if any(not line["part"] or not line["value"] for line in lines):
        raise AircraftError("Enter both a name and a value on each line.")
    if len({line["part"].casefold() for line in lines}) < len(lines):
        raise AircraftError("Each name can be on one line only.")
    if len(lines) > MAX_LINES:
        raise AircraftError(f"At most {MAX_LINES} lines.")
    return json.dumps(lines)


def fields(con, drone_id, body, own_id=None):
    name = " ".join(shared.text_field(body.get("name"), "The name", 40).split())
    if NOT_IN_NAME.search(name):
        raise AircraftError("The name cannot have : or | in it; use the description.")
    if con.execute("SELECT 1 FROM drone_configurations WHERE drone_id=? AND name=? AND id IS NOT ?",
                   (drone_id, name, own_id)).fetchone():
        raise AircraftError(f"This aircraft already has a configuration {name}.", 409)
    return name, shared.text_field(body.get("description"), "The description", 200, required=False), \
        parts_field(body.get("parts"))


@routes.post("/api/drones/<int:drone_id>/configurations")
@answers_errors
def add_configuration(drone_id):
    """{name, description, parts: [{part, value}]}"""
    con = web.conn()
    shared.drone_to_change(con, drone_id, shared.can_add)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        values = fields(con, drone_id, request.get_json(silent=True) or {})
        added = con.execute("INSERT INTO drone_configurations(drone_id,name,description,parts,created_by,created_at)"
                            " VALUES (?,?,?,?,?,?)", (drone_id, *values, g.user["id"], web.now()))
    return jsonify(id=added.lastrowid), 201


def configuration_to_change(con, configuration_id):
    row = con.execute("SELECT * FROM drone_configurations WHERE id=?", (configuration_id,)).fetchone()
    if row is None:
        abort(404)
    shared.drone_to_change(con, row["drone_id"], shared.can_add)
    return row


@routes.put("/api/drone-configurations/<int:configuration_id>")
@answers_errors
def change_configuration(configuration_id):
    """{name, description, parts}: also for the flights that have it."""
    con = web.conn()
    row = configuration_to_change(con, configuration_id)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        values = fields(con, row["drone_id"], request.get_json(silent=True) or {}, configuration_id)
        con.execute("UPDATE drone_configurations SET name=?, description=?, parts=? WHERE id=?",
                    (*values, configuration_id))
    return jsonify(ok=True)


@routes.delete("/api/drone-configurations/<int:configuration_id>")
@answers_errors
def delete_configuration(configuration_id):
    """Only one that no flight of the aircraft has."""
    con = web.conn()
    row = configuration_to_change(con, configuration_id)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        if con.execute("SELECT 1 FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.configuration_id=?"
                       " AND a.drone_id=?", (configuration_id, row["drone_id"])).fetchone():
            raise AircraftError("Flights have this configuration: set another one on them first.", 409)
        con.execute("UPDATE flights SET configuration_id=NULL, configuration_parts=NULL WHERE configuration_id=?",
                    (configuration_id,))
        con.execute("DELETE FROM drone_configurations WHERE id=?", (configuration_id,))
    return jsonify(ok=True)


def rename_in_parts(con, drone_id, part, name):
    """Another name for a part in all configurations of an aircraft and on their flights; whether one had it."""
    has_part = False
    for table, column, where in (
            ("drone_configurations", "parts", "drone_id=?"),
            ("flights", "configuration_parts",
             "configuration_id IN (SELECT id FROM drone_configurations WHERE drone_id=?)")):
        for row in con.execute(f"SELECT id, {column} AS parts FROM {table} WHERE {where}", (drone_id,)).fetchall():
            lines = json.loads(row["parts"] or "[]")
            matching = [line for line in lines if line["part"].casefold() == part.casefold()]
            if not matching:
                continue
            has_part = True
            for line in matching:
                line["part"] = name
            con.execute(f"UPDATE {table} SET {column}=? WHERE id=?", (json.dumps(lines), row["id"]))
    return has_part


def lists_part(con, drone_id, part):
    lines = [line for row in of_drone(con, drone_id).values() for line in row["parts"]]
    lines += [line for _, own in chosen_of(con, drone_id).values() for line in own]
    return any(line["part"].casefold() == part.casefold() for line in lines)


# ---- The configuration of flights

@routes.get("/api/drones/<int:drone_id>/flight-configurations")
def flight_configurations(drone_id):
    """The logged flights to set a configuration on, newest first."""
    con = web.conn()
    shared.visible_drone(con, drone_id)
    chosen = chosen_of(con, drone_id)
    flights = []
    for entry in shared.flights_of(drone_id):
        if not entry.get("sources"):
            continue
        configuration_id, own = chosen_for(entry, chosen)
        flights.append(dict(flight_id=entry["sources"][0]["flight_id"], takeoff_utc=entry.get("takeoff_utc"),
                            duration_s=entry.get("duration_s"), goal=entry.get("goal"), parts=own,
                            configuration_id=configuration_id, can_edit=bool(entry.get("can_edit_comment"))))
    return jsonify(flights=sorted(flights, key=lambda flight: flight["takeoff_utc"] or "", reverse=True))


@routes.put("/api/drones/<int:drone_id>/flight-configurations")
@answers_errors
def set_flight_configurations(drone_id):
    """{flight_ids, configuration_id (null: none), parts: other values on these flights alone}. Set on every recording
    of a flight."""
    web.session_required()
    con = web.conn()
    shared.visible_drone(con, drone_id)
    body = request.get_json(silent=True) or {}
    flight_ids, configuration_id = body.get("flight_ids"), body.get("configuration_id")
    if not isinstance(flight_ids, list) or not flight_ids or any(type(number) is not int for number in flight_ids):
        raise AircraftError("Choose the flights.")
    if len(flight_ids) > MAX_FLIGHTS:
        raise AircraftError(f"At most {MAX_FLIGHTS} flights at once.")
    recordings = {}
    for entry in shared.flights_of(drone_id):
        numbers = [source["flight_id"] for source in entry.get("sources") or []]
        recordings.update({number: numbers for number in numbers})
    if any(number not in recordings for number in flight_ids):
        raise AircraftError("This aircraft has no such flight.", 404)
    numbers = sorted({number for flight_id in flight_ids for number in recordings[flight_id]})
    parts = parts_field(body.get("parts"))
    if configuration_id is None and parts != "[]":
        raise AircraftError("Choose a configuration for the other values.")
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        if configuration_id is not None and (type(configuration_id) is not int
                                             or configuration_id not in of_drone(con, drone_id)):
            raise AircraftError("Choose a configuration of this aircraft.")
        for number in numbers:
            if web.app_py.visible_editable_flight(con, number)[1]:
                raise AircraftError("You may not change all of these flights.", 403)
            con.execute("UPDATE flights SET configuration_id=?, configuration_parts=? WHERE id=?",
                        (configuration_id, None if parts == "[]" else parts, number))
    return jsonify(ok=True)
