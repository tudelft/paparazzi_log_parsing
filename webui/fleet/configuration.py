"""The configuration of an aircraft over time: its hardware, entered by hand (drone_parts, and the named configuration
of a flight: named_configurations.py), and its software, from the logs (software.py). A flight shows what it flew
with."""
from datetime import date, datetime, timedelta, timezone

from flask import abort, g, jsonify, request

from core import db
from fleet import aircraft_shared as shared
from fleet import named_configurations as named
from fleet import software
from fleet import technical_log
from fleet.aircraft_shared import AircraftError, answers_errors
import web

routes = web.Routes()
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
    """{value, amount, arrangement} a flight's configuration gives a part, or None when it says nothing else than the
    part's history."""
    line = parts.get(part.casefold())
    if line is None:
        return None
    row = fitted_at(rows, takeoff) if takeoff else None
    given = shared.fitted(line)
    is_as_fitted = row and shared.fitted_key(row) == shared.fitted_key(given)
    return None if is_as_fitted else given


def part_payload(part, rows, entries):
    """entries: as from flown(). A flight counts for the value of its configuration (by_configuration), else for the one
    fitted at its takeoff (history)."""
    history, flights, by_configuration = [], [], {}
    for takeoff, count, seconds, parts in entries:
        given = set_value(part, rows, takeoff, parts)
        if given is not None:
            total = by_configuration.setdefault(shared.fitted_key(given), dict(given, flights=0, duration_s=0))
            total["flights"] += count
            total["duration_s"] += seconds
        elif takeoff:
            flights.append((takeoff, count, seconds))
    for row, following in zip(rows, [*rows[1:], None]):
        start = (row["fitted_on"] or "")[:SECOND]
        end = (following["fitted_on"] or "")[:SECOND] if following else None
        during = [(count, seconds) for takeoff, count, seconds in flights
                  if start <= takeoff and (end is None or takeoff < end)]
        history.append(dict(shared.fitted(row), id=row["id"], since=row["fitted_on"],
                            until=following["fitted_on"] if following else None, entry_id=row["entry_id"],
                            flights=sum(count for count, _ in during), duration_s=sum(s for _, s in during)))
    return dict(part=part, history=history[::-1], by_configuration=list(by_configuration.values()))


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
                   configurations=named.totals(configurations, choices), software=software.payload(con, flights),
                   can_change=shared.can_add(con, drone))


def hardware_of(parts, configurations, choice, takeoff):
    """{part in lower case: {part, value, amount, arrangement}} on a flight: fitted at its takeoff, then its
    configuration."""
    rows_then = {part: fitted_at(rows, takeoff) for part, rows in parts.items()}
    hardware = {part.casefold(): dict(shared.fitted(row), part=part) for part, row in rows_then.items() if row}
    hardware.update({key: dict(shared.fitted(line), part=line["part"])
                     for key, line in named.parts_of(choice, configurations).items()})
    return hardware


def compared(hardware, before):
    """The parts with last {value, amount, arrangement} (None: not fitted) and changed; also those only fitted on
    the flight before (value None)."""
    def is_same(line, last):
        return bool(line and last) and shared.fitted_key(line) == shared.fitted_key(last)

    def last_of(key):
        return shared.fitted(before[key]) if key in before else None

    removed = {key: dict(part=line["part"], value=None, amount=1, arrangement="") for key, line in before.items()
               if key not in hardware}
    return {key: dict(line, last=last_of(key), changed=not is_same(hardware.get(key), before.get(key)))
            for key, line in {**hardware, **removed}.items()}


def flights_before(entry, flights):
    """The logbook entries with a log that took off before this one, by takeoff."""
    takeoff = entry.get("takeoff_utc")
    earlier = [f for f in flights if takeoff and f.get("sources") and (f.get("takeoff_utc") or takeoff) < takeoff]
    return sorted(earlier, key=lambda f: f["takeoff_utc"])


def same_part(line, other):
    """Whether a part was the same on two flights; None: not fitted."""
    if not line or not other:
        return line == other
    return shared.fitted_key(line) == shared.fitted_key(other)


def unchanged_part(key, steps):
    """shared.unchanged() of a part. steps: [(flight, its hardware_of())] by takeoff."""
    fitted = [(flight, shared.fitted(hardware[key]) if key in hardware else None) for flight, hardware in steps]
    return shared.unchanged(fitted, same_part)


def unchanged_named(flights, chosen, configurations):
    """shared.unchanged() of the named configuration, with the names; None: not set."""
    def name_of(choice):
        row = configurations.get(choice.configuration_id)
        return row["name"] if row else choice.unknown or None

    names = [name_of(choice) for choice in chosen]
    return shared.unchanged(list(zip(flights, names)), lambda name, other: name == other)


def of_flight(con, entry, flights=()):
    """What a flight flew with, for the flight page: the parts fitted at its takeoff and the software in its logs, each
    with that of the aircraft's flight before it. flights: the logbook entries of the aircraft."""
    drone_id = entry.get("drone_id")
    earlier = flights_before(entry, flights) if drone_id else []
    last_flight = earlier[-1] if earlier else None
    payload = dict(hardware=[], software=software.of_flight(con, entry, last_flight, flights))
    if last_flight:
        payload["last_flight"] = shared.flight_ref(last_flight)
    if not drone_id:
        return payload
    configurations = named.of_drone(con, drone_id)
    choices = named.choices_for(con, configurations, [*earlier, entry])
    chosen = choices[-1]
    takeoff = entry.get("takeoff_utc") or ""
    parts = part_rows(con, drone_id) if takeoff else {}
    hardware = hardware_of(parts, configurations, chosen, takeoff)
    if last_flight:
        steps = [(flight, hardware_of(parts, configurations, choice, flight["takeoff_utc"]))
                 for flight, choice in zip([*earlier, entry], choices)]
        hardware = {key: dict(line, unchanged=unchanged_part(key, steps))
                    for key, line in compared(hardware, steps[-2][1]).items()}
        before = configurations.get(choices[-2].configuration_id)
        payload.update(last_named=before and before["name"],
                       unchanged_named=unchanged_named([*earlier, entry], choices, configurations))
    known = [{key: row[key] for key in ("id", "name", "description")} for row in configurations.values()]
    return dict(payload, named=configurations.get(chosen.configuration_id), source=chosen.source,
                unknown=chosen.unknown, choices=known,
                hardware=[hardware[part] for part in in_order(con, drone_id, hardware)])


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
    """({value, amount, arrangement}, when fitted)"""
    value = shared.text_field(body.get("value"), "What is fitted", 200, required=False)
    new = dict(value=value, amount=1, arrangement="")
    if value:
        new.update(amount=shared.amount_field(body.get("amount")),
                   arrangement=shared.arrangement_field(body.get("arrangement")))
    return new, moment_field(body.get("fitted_on"))


def check_order(rows, moment):
    """A day alone counts from its start: on a day that has a change with a time, that would put this one before it
    without anyone noticing."""
    if moment and len(moment) == 10 and any((row["fitted_on"] or "").startswith(moment + "T") for row in rows):
        raise AircraftError("This part has another change with a time on that day: enter a time here too.")


def rows_of(con, drone_id, part):
    return next((rows for name, rows in part_rows(con, drone_id).items() if name.casefold() == part.casefold()), [])


def log_text(part, old, new, note):
    """old: None when nothing was fitted; new: with an empty value when the part is removed."""
    if not old:
        change = f"{part}: {shared.fitted_text(new)} fitted."
    elif not new["value"]:
        change = f"{part}: {shared.fitted_text(old)} removed."
    elif shared.fitted_key(dict(old, arrangement="")) == shared.fitted_key(dict(new, arrangement="")) \
            and shared.fitted_key(old) != shared.fitted_key(new):
        change = f"{part} ({shared.fitted_text(dict(new, arrangement=''))}): arrangement changed from" \
                 f" {old['arrangement'] or 'none'} to {new['arrangement'] or 'none'}."
    else:
        change = f"{part}: {shared.fitted_text(old)} replaced by {shared.fitted_text(new)}."
    return f"{change} {note}".strip()


@routes.post("/api/drones/<int:drone_id>/parts")
@answers_errors
def change_part(drone_id):
    """{part, value (empty: removed), amount, arrangement, fitted_on, note, log: also in the technical log}.
    fitted_on: a day or a time, also before the values already entered; empty: from the start."""
    con = web.conn()
    shared.drone_to_change(con, drone_id, shared.can_add)
    body = request.get_json(silent=True) or {}
    part = shared.text_field(body.get("part"), "The part", 60)
    new, moment = part_fields(body)
    note = shared.text_field(body.get("note"), "The note", 1000, required=False)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        rows = rows_of(con, drone_id, part)
        old = fitted_at(rows, moment or "")
        if not new["value"] and old is None:
            raise AircraftError("Enter what is fitted.")
        if moment is None and any(row["fitted_on"] is None for row in rows):
            raise AircraftError("The date is required: what was fitted from the start is already entered.")
        check_order(rows, moment)
        entry_id = None
        if body.get("log"):
            text = log_text(part, old and shared.fitted(old), new, note)
            entry_id = technical_log.insert_entry(con, drone_id, (moment or date.today().isoformat())[:10], text)
        con.execute("INSERT INTO drone_parts(drone_id,part,value,amount,arrangement,fitted_on,entry_id,created_by,"
                    "created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (drone_id, rows[-1]["part"] if rows else part, new["value"], new["amount"], new["arrangement"],
                     moment, entry_id, g.user["id"], web.now()))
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
    """Correct what was entered: {value, amount and arrangement (as they were when left out), fitted_on}."""
    con = web.conn()
    row = part_to_change(con, part_id)
    body = request.get_json(silent=True) or {}
    new, moment = part_fields({"amount": row["amount"], "arrangement": row["arrangement"], **body})
    if not new["value"] and row["value"]:
        raise AircraftError("Enter what is fitted; Change part removes it.")
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        others = [other for other in rows_of(con, row["drone_id"], row["part"]) if other["id"] != part_id]
        check_order(others, moment)
        con.execute("UPDATE drone_parts SET value=?, amount=?, arrangement=?, fitted_on=? WHERE id=?",
                    (new["value"], new["amount"], new["arrangement"], moment, part_id))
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
