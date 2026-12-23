"""Named configurations of an aircraft (drone_configurations): a short name, a description and any lines of a part and
its value ("Battery": 2× "6S", "Mass": "18.2 kg"). A flight can have one: set by hand, with other values for that
flight alone when needed, else the answer in its PprzGCS checklist. What it lists goes before the parts fitted by date
(configuration.py)."""
import json
import re
from typing import NamedTuple

from flask import abort, g, jsonify, request

from core import db
from fleet import aircraft_shared as shared
from fleet.aircraft_shared import AircraftError, answers_errors
from logbook import mav_parse
import web

routes = web.Routes()
MAX_LINES = 40
MAX_FLIGHTS = 1000
NOT_IN_NAME = re.compile(r"[|:]")  # separators of the choices in a PprzGCS checklist
CHECKLIST_ITEM = "configuration"  # its name in the checklist: the log has "[PFC] configuration: B: Four batteries"
NO_PARTS = "[]"  # flights.configuration_parts of a flight set by hand to no configuration; NULL: not set by hand


# ---- Reading

def payload(row):
    return dict(id=row["id"], name=row["name"], description=row["description"], parts=json.loads(row["parts"]))


def of_drone(con, drone_id):
    """{id: configuration} by name."""
    rows = con.execute("SELECT * FROM drone_configurations WHERE drone_id=? ORDER BY name", (drone_id,))
    return {row["id"]: payload(row) for row in rows}


class Choice(NamedTuple):
    """The configuration of a flight."""
    configuration_id: int | None = None
    parts: list = []  # other values on this flight alone
    source: str | None = None  # "hand", "checklist" or None: never set
    unknown: str | None = None  # the checklist's answer, when the aircraft has no configuration of that name


def name_key(text):
    """A configuration name to compare: the part before the colon, without case and extra spaces."""
    return " ".join(text.split(":", 1)[0].split()).casefold()


def checklist_answer(checks, takeoff_time_s):
    """The last answer before a takeoff ("B: Four batteries"), or None. checks: aircraft.preflight_checks as JSON."""
    answer = None
    for check in json.loads(checks):
        item, _, value = (check.get("text") or "").partition(":")
        is_answer = item.strip().casefold() == CHECKLIST_ITEM and name_key(value)
        if is_answer and check.get("time_s") is not None and check["time_s"] <= takeoff_time_s:
            answer = " ".join(value.split())
    return answer


def choice_of(row, named, by_name):
    """The Choice of one recording. One of another aircraft, set before the flight was linked to this one, does not
    count."""
    if row["configuration_id"] in named:
        return Choice(row["configuration_id"], json.loads(row["configuration_parts"] or NO_PARTS), "hand")
    if row["configuration_id"] is None and row["configuration_parts"] == NO_PARTS:
        return Choice(source="hand")
    answer = checklist_answer(row["checks"], row["takeoff_time_s"]) if row["checks"] else None
    if answer is None:
        return Choice()
    configuration_id = by_name.get(name_key(answer))
    return Choice(configuration_id, source="checklist", unknown=answer if configuration_id is None else None)


def choices_of(con, named, flight_ids):
    """{flight number: Choice} of recordings. named: the configurations of their aircraft (of_drone)."""
    by_name = {name_key(row["name"]): key for key, row in named.items()}
    rows = con.execute(
        "SELECT f.id, f.configuration_id, f.configuration_parts, f.takeoff_time_s,"
        " CASE WHEN f.takeoff_time_s IS NOT NULL AND a.preflight_checks LIKE ?"
        "  AND COALESCE(l.parser_name, '') NOT IN (?,?) THEN a.preflight_checks END AS checks"
        " FROM flights f JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
        " WHERE f.id IN (SELECT value FROM json_each(?))",
        (f"%{CHECKLIST_ITEM}%", mav_parse.PARSER_NAME, mav_parse.BLACKBOX_PARSER_NAME, json.dumps(flight_ids)))
    return {row["id"]: choice_of(row, named, by_name) for row in rows}


def recordings_of(entry):
    return [source["flight_id"] for source in entry.get("sources") or []]


def choices_for(con, named, entries):
    """The Choice of each logbook entry: from the first of its recordings set by hand, else the first with an answer in
    its checklist."""
    choices = choices_of(con, named, [number for entry in entries for number in recordings_of(entry)])

    def choice_for(entry):
        found = [choices[number] for number in recordings_of(entry) if number in choices]
        by_source = {choice.source: choice for choice in reversed(found)}
        return by_source.get("hand") or by_source.get("checklist") or Choice()

    return [choice_for(entry) for entry in entries]


def parts_of(choice, named):
    """{part in lower case: its line, as in parts_field} of the configuration of a flight, its own values first."""
    if choice.configuration_id is None:
        return {}
    return {line["part"].casefold(): line for line in [*named[choice.configuration_id]["parts"], *choice.parts]}


def totals(named, flights):
    """The configurations with their flights, then the unknown ones in the checklists (id None, unknown), then the
    flights without one (id None). flights: [(entry, Choice)]."""
    def empty(**fields):
        return dict(**fields, flights=0, duration_s=0, last=None)

    rows = {key: empty(**row) for key, row in named.items()}
    unknown, not_set = {}, empty(id=None)
    for entry, choice in flights:
        if choice.unknown:
            row = unknown.setdefault(name_key(choice.unknown), empty(id=None, unknown=choice.unknown))
        else:
            row = rows.get(choice.configuration_id, not_set)
        row["flights"] += entry.get("flight_count") or 1
        row["duration_s"] += entry.get("duration_s") or 0
        row["last"] = max(row["last"] or "", entry.get("takeoff_utc") or "") or None
    found = [*rows.values(), *(unknown[key] for key in sorted(unknown))]
    return found + [not_set] if found and not_set["flights"] else found


# ---- Changing configurations

def line_field(raw):
    line = {key: shared.text_field(raw.get(key), label, limit, required=False)
            for key, label, limit in (("part", "The part", 60), ("value", "The value", 200))}
    amount = shared.amount_field(raw.get("amount"))
    if amount > 1:
        line["amount"] = amount
    if arrangement := shared.arrangement_field(raw.get("arrangement")):
        line["arrangement"] = arrangement
    return line


def parts_field(raw):
    """[{part, value, amount when not 1, arrangement when it has one}] of a request as JSON; lines left empty are
    dropped."""
    if not isinstance(raw or [], list) or any(not isinstance(line, dict) for line in raw or []):
        raise AircraftError("The parts must be a list of a part and its value.")
    lines = [line for line in map(line_field, raw or []) if line["part"] or line["value"]]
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
    """Only one that no flight of the aircraft has, by hand or by its checklist."""
    con = web.conn()
    row = configuration_to_change(con, configuration_id)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        flight_ids = [flight["id"] for flight in con.execute(
            "SELECT f.id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE a.drone_id=?", (row["drone_id"],))]
        choices = choices_of(con, of_drone(con, row["drone_id"]), flight_ids)
        if any(choice.configuration_id == configuration_id for choice in choices.values()):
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
    for row in con.execute("SELECT f.configuration_parts FROM flights f JOIN drone_configurations c"
                           " ON c.id=f.configuration_id WHERE c.drone_id=?", (drone_id,)):
        lines += json.loads(row["configuration_parts"] or NO_PARTS)
    return any(line["part"].casefold() == part.casefold() for line in lines)


# ---- The configuration of flights

@routes.get("/api/drones/<int:drone_id>/flight-configurations")
def flight_configurations(drone_id):
    """The logged flights to set a configuration on, newest first."""
    con = web.conn()
    shared.visible_drone(con, drone_id)
    entries = [entry for entry in shared.flights_of(drone_id) if entry.get("sources")]
    choices = choices_for(con, of_drone(con, drone_id), entries)
    flights = [dict(flight_id=entry["sources"][0]["flight_id"], takeoff_utc=entry.get("takeoff_utc"),
                    duration_s=entry.get("duration_s"), goal=entry.get("goal"), **choice._asdict(),
                    can_edit=bool(entry.get("can_edit_comment"))) for entry, choice in zip(entries, choices)]
    return jsonify(flights=sorted(flights, key=lambda flight: flight["takeoff_utc"] or "", reverse=True))


@routes.put("/api/drones/<int:drone_id>/flight-configurations")
@answers_errors
def set_flight_configurations(drone_id):
    """{flight_ids, configuration_id (null: none; "checklist": no longer by hand, so as in their checklist), parts:
    other values on these flights alone}. Set on every recording of a flight."""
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
        numbers = recordings_of(entry)
        recordings.update({number: numbers for number in numbers})
    if any(number not in recordings for number in flight_ids):
        raise AircraftError("This aircraft has no such flight.", 404)
    numbers = sorted({number for flight_id in flight_ids for number in recordings[flight_id]})
    parts = parts_field(body.get("parts"))
    by_checklist = configuration_id == "checklist"
    if by_checklist:
        configuration_id = None
    if configuration_id is None and parts != NO_PARTS:
        raise AircraftError("Choose a configuration for the other values.")
    is_none_by_hand = configuration_id is None and not by_checklist
    stored_parts = parts if parts != NO_PARTS or is_none_by_hand else None
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        if configuration_id is not None and (type(configuration_id) is not int
                                             or configuration_id not in of_drone(con, drone_id)):
            raise AircraftError("Choose a configuration of this aircraft.")
        for number in numbers:
            if web.app_py.visible_editable_flight(con, number)[1]:
                raise AircraftError("You may not change all of these flights.", 403)
            con.execute("UPDATE flights SET configuration_id=?, configuration_parts=? WHERE id=?",
                        (configuration_id, stored_parts, number))
    return jsonify(ok=True)
