"""The software an aircraft flew with, from its logs: airframe, autopilot version and flight plan. An airframe or flight
plan changes with its contents, also under the same name: its versions are numbered as they were first flown."""
import difflib
import json
import re

from flask import abort, jsonify, request

from core import db
from fleet import aircraft_shared as shared
import web

routes = web.Routes()
VERSION = re.compile(r'^\d+\s+"?(.+?)"?$')  # 60400 "v6.4_stable-12-g0123abc"
ITEMS = (("airframe", "Airframe"), ("autopilot", "Autopilot version"), ("flight_plan", "Flight plan"))
FILES = ("airframe", "flight_plan")  # those a log has the contents of
IDS_PER_QUERY = 500
CONTEXT_LINES = 3
REPOSITORY = re.compile(r"^[\w.-]+/[\w.-]+$")


# ---- Of flights

def version_text(raw):
    match = VERSION.match(raw)
    return match.group(1) if match else raw


def recording_software(row):
    """{airframe, autopilot, flight_plan: {value, hash, aircraft_id}} of a recording, without what its log lacks."""
    versions = json.loads(row["autopilot_versions"] or "[]")
    found = dict(airframe=dict(value=row["airframe_name"], hash=row["airframe_hash"]),
                 flight_plan=dict(value=row["flight_plan_name"], hash=row["flight_plan_hash"]),
                 autopilot=dict(value=", ".join(version_text(str(version)) for version in versions), hash=None))
    return {key: dict(item, aircraft_id=row["aircraft_id"]) for key, item in found.items() if item["value"]}


def software_of(con, flight_ids):
    """{flight number: recording_software()} from the logs of these flights."""
    found = {}
    for start in range(0, len(flight_ids), IDS_PER_QUERY):
        ids = flight_ids[start:start + IDS_PER_QUERY]
        rows = con.execute("SELECT f.id, a.id AS aircraft_id, a.autopilot_versions, a.airframe_name,"
                           " a.airframe_hash, a.flight_plan_name, a.flight_plan_hash FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                           f" WHERE f.id IN ({','.join('?' * len(ids))})", ids)
        found.update({row["id"]: recording_software(row) for row in rows})
    return found


def flown_with(flight, software):
    """The software of a flight: each item from the first of its recordings that has it, or None."""
    recordings = [software.get(source["flight_id"], {}) for source in flight.get("sources") or []]
    return {key: next((item[key] for item in recordings if key in item), None) for key, _ in ITEMS}


# ---- Over time

def new_period(flight):
    return dict(since=flight["takeoff_utc"], until=flight["takeoff_utc"], flights=0, duration_s=0, flight_ids=[])


def add_flight(period, flight):
    period["until"] = flight["takeoff_utc"]
    period["flights"] += 1
    period["flight_ids"].append(flight["flight_id"])
    period["duration_s"] += flight.get("duration_s") or 0


def version_numbers(flown):
    """{name: {hash: number}}: the versions of each airframe or flight plan, numbered as they were first flown.
    flown: [(flight, item)] by takeoff."""
    numbers = {}
    for _, item in flown:
        if item["hash"]:
            known = numbers.setdefault(item["value"], {})
            known.setdefault(item["hash"], len(known) + 1)
    return numbers


def history_of(flown):
    """The successive values, the last flown first, each with its versions in the same order. flown: [(flight, item)]
    by takeoff. since and until are the takeoffs of the first and last flight. A version has its number among those of
    that name, and in previous the one of that name flown before."""
    history = []
    numbers = version_numbers(flown)
    last = {}  # by name: the version flown last
    for flight, item in flown:
        name = item["value"]
        if not history or history[-1]["value"] != name:
            history.append(dict(value=name, versions=[], **new_period(flight)))
        period = history[-1]
        add_flight(period, flight)
        if not item["hash"]:
            continue
        number = numbers[name][item["hash"]]
        before = last.get(name)
        if not period["versions"] or period["versions"][-1]["number"] != number:
            is_changed = before is not None and before["number"] != number
            previous = {key: before[key] for key in ("number", "aircraft_id")} if is_changed else None
            period["versions"].append(dict(number=number, aircraft_id=item["aircraft_id"], previous=previous,
                                           **new_period(flight)))
        last[name] = period["versions"][-1]
        add_flight(last[name], flight)
    for period in history:
        period["versions"].reverse()
        period["has_versions"] = len(numbers.get(period["value"], ())) > 1
    return history[::-1]


def commits_of(con, aircraft_id):
    """{version text: its commit on GitHub} of a recording, for the versions whose commit was found (firmware.py)."""
    row = con.execute("SELECT a.ac_id, l.timing FROM aircraft a JOIN logs l ON l.id=a.log_id WHERE a.id=?",
                      (aircraft_id,)).fetchone()
    found = {}
    for firmware in (json.loads(row["timing"] or "{}") or {}).get("firmware") or []:
        repository, commit = firmware.get("repository") or "", firmware.get("commit")
        if firmware.get("ac_id") == row["ac_id"] and commit and REPOSITORY.match(repository):
            found[version_text(str(firmware.get("raw")))] = f"https://github.com/{repository}/commit/{commit}"
    return found


def commit_links(value, commits):
    """[{text, url or None}] of an autopilot value, which can hold several versions."""
    return [dict(text=text, url=commits.get(text)) for text in value.split(", ")]


def add_commits(con, history, flown):
    """Gives each autopilot value the links to its commits, from the last recording that flew it."""
    recording = {item["value"]: item["aircraft_id"] for _, item in flown}
    commits = {value: commits_of(con, aircraft_id) for value, aircraft_id in recording.items()}
    for period in history:
        period["commits"] = commit_links(period["value"], commits[period["value"]])


def entries_of(con, flights):
    """[(flight, flown_with())] by takeoff, of the logbook entries that have a log and a takeoff time."""
    flights = sorted((f for f in flights if f.get("takeoff_utc") and f.get("sources")), key=lambda f: f["takeoff_utc"])
    software = software_of(con, [source["flight_id"] for f in flights for source in f["sources"]])
    return [(flight, flown_with(flight, software)) for flight in flights]


def payload(con, flights):
    """[{key, item, history}] of the logbook entries of an aircraft."""
    entries = entries_of(con, flights)
    items = []
    for key, label in ITEMS:
        flown = [(flight, found[key]) for flight, found in entries if found[key]]
        if not flown:
            continue
        history = history_of(flown)
        if key == "autopilot":
            add_commits(con, history, flown)
        items.append(dict(key=key, item=label, history=history))
    return items


def is_changed(item, last):
    """Whether an item differs from the last flight's; not when one of the two logs lacks it."""
    if not item or not last:
        return False
    return item["value"] != last["value"] or bool(item["hash"] and last["hash"] and item["hash"] != last["hash"])


def is_same(item, other):
    return not is_changed(item, other)


def software_side(key, item, entries):
    """What a flight flew with of one item: its value; number: of its version, None when the aircraft flew only one of
    that name; aircraft_id: of the log to open the file from, None without its contents."""
    known = version_numbers([(flight, found[key]) for flight, found in entries if found[key]]).get(item["value"], {})
    return dict(value=item["value"], number=known.get(item["hash"]) if len(known) > 1 else None,
                aircraft_id=item["aircraft_id"] if item["hash"] else None)


def unchanged_side(key, entry, entries):
    """shared.unchanged() of one item up to this flight, with before as software_side(). Flights whose log lacks the item
    do not count."""
    steps = [(flight, found[key]) for flight, found in entries
             if found[key] and flight["takeoff_utc"] <= entry["takeoff_utc"]]
    found = shared.unchanged(steps, is_same) if steps else None
    if found and "before" in found:
        found["before"] = software_side(key, found["before"], entries)
    return found


def of_flight(con, entry, last_flight, flights):
    """[{key, item, software_side(), commits, last, changed, unchanged}] of a flight. The last three: against
    last_flight, left out without one. flights: the logbook entries of the aircraft."""
    def of(flight):
        return flown_with(flight, software_of(con, [source["flight_id"] for source in flight.get("sources") or []]))

    entries = entries_of(con, flights)
    own, before = of(entry), of(last_flight or {})
    rows = []
    for key, label in ITEMS:
        item, last = own[key], before[key]
        if not item:
            continue
        row = dict(key=key, item=label, **software_side(key, item, entries))
        if key == "autopilot":
            row["commits"] = commit_links(item["value"], commits_of(con, item["aircraft_id"]))
        if last_flight:
            row.update(last=last and software_side(key, last, entries), changed=is_changed(item, last),
                       unchanged=unchanged_side(key, entry, entries))
        rows.append(row)
    return rows


# ---- The contents

def contents_of(aircraft_id, kind):
    """The airframe or flight plan in a log this user may see; 404 for another log and when it has none."""
    where, params = web.app_py.own_clause("l.")
    row = web.conn().execute("SELECT a.config_gz FROM aircraft a JOIN logs l ON l.id=a.log_id"
                             f" WHERE a.id=? AND {where}", (aircraft_id, *params)).fetchone()
    text = (((db.unpack(row["config_gz"]) if row else None) or {}).get("xml") or {}).get(kind)
    if not text:
        abort(404)
    return text


def changed_lines(old, new):
    """The lines around each change, as in `diff -u` without its header. Indentation and the case of attribute names do
    not count, as for the versions (db.contents_hash)."""
    old, new = ([line.rstrip() for line in text.splitlines()] for text in (old, new))
    old_keys, new_keys = ([db.lower_attribute_names(line).strip() for line in lines] for lines in (old, new))
    lines = []
    for group in difflib.SequenceMatcher(None, old_keys, new_keys).get_grouped_opcodes(CONTEXT_LINES):
        (_, old_start, _, new_start, _), (_, _, old_end, _, new_end) = group[0], group[-1]
        lines.append(f"@@ -{old_start + 1},{old_end - old_start} +{new_start + 1},{new_end - new_start} @@")
        for change, i1, i2, j1, j2 in group:
            if change == "equal":
                lines += [" " + line for line in new[j1:j2]]
                continue
            lines += ["-" + line for line in old[i1:i2]]
            lines += ["+" + line for line in new[j1:j2]]
    return lines


def versions_of(flown):
    """[{value, number, aircraft_id, aircraft_ids, since}], the last first flown first: every version of an airframe or
    flight plan of the aircraft. number: None when only one of that name was flown; aircraft_ids: of all logs with it;
    since: its first takeoff."""
    numbers = version_numbers(flown)
    versions = {}
    for flight, item in flown:
        if not item["hash"]:
            continue
        known = numbers[item["value"]]
        version = versions.setdefault((item["value"], item["hash"]), dict(
            value=item["value"], number=known[item["hash"]] if len(known) > 1 else None,
            aircraft_id=item["aircraft_id"], aircraft_ids=[], since=flight["takeoff_utc"]))
        version["aircraft_ids"].append(item["aircraft_id"])
    return list(versions.values())[::-1]


def version_before(items, start):
    """The log of the version flown before items[start]: of the same name, else of another; None for the first."""
    current = items[start]
    earlier = [item for item in items[:start][::-1] if item["hash"] and is_changed(item, current)]
    same_name = [item for item in earlier if item["value"] == current["value"]]
    return next((item["aircraft_id"] for item in [*same_name, *earlier]), None)


def flown_versions(con, ac_pk, kind):
    """{versions, run, previous} of the airframe or flight plan of a log, among the flights of its aircraft that this
    user may see. run: the flights in a row with the same version around it ({first, last, flights, is_latest}), None
    when it has no flight in the logbook; previous: version_before()."""
    drone_id = con.execute("SELECT drone_id FROM aircraft WHERE id=?", (ac_pk,)).fetchone()["drone_id"]
    entries = entries_of(con, shared.flights_of(drone_id)) if drone_id else []
    flown = [(flight, found[kind]) for flight, found in entries if found[kind]]
    items = [item for _, item in flown]
    place = max((index for index, item in enumerate(items) if item["aircraft_id"] == ac_pk), default=None)
    if place is None:
        return dict(versions=versions_of(flown), run=None, previous=None)
    start = shared.run_start(items[:place + 1], is_same)
    end = len(items) - 1 - shared.run_start(items[place:][::-1], is_same)
    run = dict(first=shared.flight_ref(flown[start][0]), last=shared.flight_ref(flown[end][0]),
               flights=end - start + 1, is_latest=end == len(items) - 1)
    return dict(versions=versions_of(flown), run=run, previous=version_before(items, start))


@routes.get("/api/aircraft/<int:ac_pk>/software/<kind>")
def software_contents(ac_pk, kind):
    """The airframe or flight_plan of a log: {text, versions, run, previous}, or with ?compare=<aircraft number of
    another log> {changes}: its lines that differ from those of that log."""
    if kind not in FILES:
        abort(404)
    text = contents_of(ac_pk, kind)
    other = request.args.get("compare", type=int)
    if other is not None:
        return jsonify(changes=changed_lines(contents_of(other, kind), text))
    return jsonify(text=text, **flown_versions(web.conn(), ac_pk, kind))
