"""The software an aircraft flew with, from its logs: airframe, autopilot version and flight plan. An airframe or flight
plan changes with its contents, also under the same name: its versions are numbered as they were first flown."""
import difflib
import json
import re

from flask import abort, jsonify, request

from core import db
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


def history_of(flown):
    """The successive values, the last flown first, each with its versions in the same order. flown: [(flight, item)]
    by takeoff. since and until are the takeoffs of the first and last flight. A version has its number among those of
    that name, and in previous the one of that name flown before."""
    history = []
    numbers, last = {}, {}  # by name: {hash: number}, and the version flown last
    for flight, item in flown:
        name = item["value"]
        if not history or history[-1]["value"] != name:
            history.append(dict(value=name, versions=[], **new_period(flight)))
        period = history[-1]
        add_flight(period, flight)
        if not item["hash"]:
            continue
        known = numbers.setdefault(name, {})
        number = known.setdefault(item["hash"], len(known) + 1)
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


def add_commits(con, history, flown):
    """Gives each autopilot value the links to its commits, from the last recording that flew it."""
    recording = {item["value"]: item["aircraft_id"] for _, item in flown}
    commits = {value: commits_of(con, aircraft_id) for value, aircraft_id in recording.items()}
    for period in history:
        period["commits"] = [dict(text=text, url=commits[period["value"]].get(text))
                             for text in period["value"].split(", ")]


def payload(con, flights):
    """[{key, item, history}] of the logbook entries of an aircraft."""
    flights = sorted((f for f in flights if f.get("takeoff_utc") and f.get("sources")), key=lambda f: f["takeoff_utc"])
    software = software_of(con, [source["flight_id"] for f in flights for source in f["sources"]])
    entries = [(flight, flown_with(flight, software)) for flight in flights]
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
    """The lines around each change, as in `diff -u` without its header."""
    old, new = ([line.rstrip() for line in text.splitlines()] for text in (old, new))
    return list(difflib.unified_diff(old, new, lineterm="", n=CONTEXT_LINES))[2:]


@routes.get("/api/aircraft/<int:ac_pk>/software/<kind>")
def software_contents(ac_pk, kind):
    """{text, changes}: the airframe or flight_plan of a log; changes: its lines that differ from those of another log
    (?compare=<its aircraft number>)."""
    if kind not in FILES:
        abort(404)
    text = contents_of(ac_pk, kind)
    other = request.args.get("compare", type=int)
    return jsonify(text=text, changes=None if other is None else changed_lines(contents_of(other, kind), text))
