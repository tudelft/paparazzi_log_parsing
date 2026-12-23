"""The technical log of an aircraft: dated entries on what was found, done or changed.

One kind of entry: a date, a text and optional files and flight. An entry can open an issue, which a later entry
resolves; an issue can ground the aircraft (status Maintenance) until then. A status change writes its own entry.
Entries are kept as long as flight records are (retention.py; UAS.SPEC.050(1)(g)(ii) of (EU) 2019/947).
"""
from datetime import date

from flask import abort, g, jsonify, request

from core import db
from core import retention
from core.config import env_int
from fleet import aircraft_shared as shared
from fleet.aircraft_shared import AircraftError, answers_errors
import web

routes = web.Routes()
MAX_TEXT = 5000
FILE_COLUMNS = ("filename", "stored_path", "compressed", "size_bytes")
IS_OPEN = "e.is_issue=1 AND NOT EXISTS (SELECT 1 FROM technical_log r WHERE r.resolves_id=e.id)"
ENTRY_SQL = ("SELECT e.*, COALESCE(u.display_name, u.username, e.created_by_name) AS by_name,"
             " (SELECT r.id FROM technical_log r WHERE r.resolves_id=e.id) AS resolved_by,"
             " (SELECT r.date FROM technical_log r WHERE r.resolves_id=e.id) AS resolved_on,"
             " (SELECT i.date FROM technical_log i WHERE i.id=e.resolves_id) AS resolves_date,"
             " (SELECT i.text FROM technical_log i WHERE i.id=e.resolves_id) AS resolves_text"
             " FROM technical_log e LEFT JOIN users u ON u.id=e.created_by")


# ---- Reading

def open_issues(con, drone_id):
    """For the aircraft list and page: how many issues are open, and whether one grounds the aircraft."""
    row = con.execute(f"SELECT COUNT(*) AS n, COALESCE(MAX(e.grounds), 0) AS grounded FROM technical_log e"
                      f" WHERE e.drone_id=? AND {IS_OPEN}", (drone_id,)).fetchone()
    return {"open_issues": row["n"], "grounded": bool(row["grounded"])}


def is_open(row):
    return bool(row["is_issue"]) and row["resolved_by"] is None


def entry_payload(con, row, flights, edit):
    """flights: flight_times() of the flights this user may see; edit: may change the aircraft."""
    flight_id, flight_utc = flights.get(row["flight_id"], (None, None))
    files = con.execute("SELECT * FROM technical_log_files WHERE entry_id=? ORDER BY id", (row["id"],))
    until = retention.kept_until(row["date"], env_int("RETENTION_YEARS"))
    keys = ("id", "drone_id", "date", "text", "status_from", "status_to", "resolved_by", "resolved_on", "resolves_id",
            "resolves_date", "resolves_text", "created_at", "edited_at", "edited_by_name")
    return {**{key: row[key] for key in keys},
            "by": row["by_name"], "automatic": bool(row["automatic"]),
            "is_issue": bool(row["is_issue"]), "is_open": is_open(row), "grounds": bool(row["grounds"]),
            "flight_id": flight_id, "flight_utc": flight_utc,
            "files": [shared.file_payload(f, f"/api/technical-log/files/{f['id']}") for f in files],
            "can_edit": edit or row["created_by"] == g.user["id"],
            "can_delete": (edit or row["created_by"] == g.user["id"])
            and (g.user["is_admin"] or not retention.still_kept(until)),
            "kept_until": retention.while_kept(until)}


def flight_times(rows):
    """{number of each recording: (flight number, takeoff time)}"""
    return {source["flight_id"]: (row["flight_id"], row.get("takeoff_utc"))
            for row in rows for source in row.get("sources") or []}


def of_flight(con, entry):
    """The entries linked to a flight (any of its recordings), for the flight page; None without an aircraft."""
    drone = con.execute("SELECT * FROM drones WHERE id=?", (entry.get("drone_id"),)).fetchone()
    if drone is None:
        return None
    flights = flight_times([entry])
    marks = ",".join("?" * len(flights))
    edit = shared.can_edit(con, drone)
    rows = con.execute(f"{ENTRY_SQL} WHERE e.drone_id=? AND e.flight_id IN ({marks}) ORDER BY e.date, e.id",
                       (drone["id"], *flights)).fetchall()
    return {"can_add": not g.via_key and shared.can_add(con, drone),
            "entries": [entry_payload(con, row, flights, edit) for row in rows]}


@routes.get("/api/drones/<int:drone_id>/technical-log")
def technical_log(drone_id):
    con = web.conn()
    drone = shared.visible_drone(con, drone_id)
    edit = shared.can_edit(con, drone)
    flights = flight_times(shared.flights_of(drone_id))
    rows = con.execute(f"{ENTRY_SQL} WHERE e.drone_id=? ORDER BY e.date DESC, e.id DESC", (drone_id,)).fetchall()
    return jsonify(entries=[entry_payload(con, row, flights, edit) for row in rows], status=drone["status"],
                   can_add=shared.can_add(con, drone), can_edit=edit, **open_issues(con, drone_id))


# ---- Status of the aircraft

def record_status(con, drone_id, old, new):
    """The entry of a status changed on the aircraft itself (its Edit dialog, the CSV import). The caller commits."""
    if (old or None) == (new or None):
        return
    insert_entry(con, drone_id, date.today().isoformat(), "Status changed.", automatic=1, status_from=old,
                 status_to=new)


def check_ready(con, drone_id, old, new):
    """An aircraft that an open issue grounds is not Ready before that issue is resolved."""
    if new == "Ready" and old != "Ready" and open_issues(con, drone_id)["grounded"]:
        raise AircraftError("An open issue in the technical log grounds this aircraft: resolve it first.", 409)


def set_status(con, entry_id, drone, status):
    if drone["status"] == status:
        return
    con.execute("UPDATE drones SET status=? WHERE id=?", (status, drone["id"]))
    con.execute("UPDATE technical_log SET status_from=?, status_to=? WHERE id=?", (drone["status"], status, entry_id))


def ground(con, entry_id, drone):
    if drone["status"] != "Discard":
        set_status(con, entry_id, drone, "Maintenance")


def release(con, entry_id, drone, issue):
    """Resolving a grounding issue gives the aircraft back the status from before it, unless another one grounds it."""
    if drone["status"] == "Maintenance" and not open_issues(con, drone["id"])["grounded"]:
        set_status(con, entry_id, drone, issue["status_from"] or "Ready")


# ---- Changing

def insert_entry(con, drone_id, day, text, **columns):
    values = dict(drone_id=drone_id, date=day, text=text, created_by=g.user["id"], created_by_name=shared.user_name(),
                  created_at=web.now(), **columns)
    return con.execute(f"INSERT INTO technical_log({','.join(values)}) VALUES ({','.join('?' * len(values))})",
                       tuple(values.values())).lastrowid


def is_ticked(name):
    return request.form.get(name) in ("1", "true", "on")


def number(name, label):
    raw = request.form.get(name)
    if not raw:
        return None
    if not (raw.isascii() and raw.isdigit()):
        raise AircraftError(f"No such {label}.")
    return int(raw)


def entry_fields(drone_id, old=None):
    """The checked columns from the form of Add entry and Edit entry."""
    day = shared.date_field(request.form.get("date"), "The date", past=True)
    if day is None:
        raise AircraftError("The date is required.")
    flight_id = number("flight_id", "flight")
    flights = flight_times(shared.flights_of(drone_id))
    if old is not None and old["flight_id"] and old["flight_id"] not in flights:
        flight_id = old["flight_id"]  # a flight this user cannot see stays linked
    elif flight_id is not None and flight_id not in flights:
        raise AircraftError("No such flight of this aircraft.")
    is_issue = is_ticked("is_issue")
    return dict(date=day, text=shared.text_field(request.form.get("text"), "The text", MAX_TEXT), flight_id=flight_id,
                is_issue=int(is_issue), grounds=int(is_issue and is_ticked("grounds")))


def issue_to_resolve(con, drone_id, issue_id):
    if issue_id is None:
        return None
    issue = con.execute(f"{ENTRY_SQL} WHERE e.id=? AND e.drone_id=?", (issue_id, drone_id)).fetchone()
    if issue is None or not issue["is_issue"]:
        raise AircraftError("No such open issue.")
    if issue["resolved_by"] is not None:
        raise AircraftError("This issue is already resolved.", 409)
    return issue


def store_uploads():
    """The files of the form, kept on disk: the caller drops them again when the change fails."""
    stored = []
    try:
        for uploaded in request.files.getlist("files"):
            if uploaded.filename:
                stored.append(shared.store_upload(uploaded))
    except Exception:
        shared.drop_files(item["stored_path"] for item in stored)
        raise
    return stored


def link_files(con, entry_id, stored):
    con.executemany(
        f"INSERT INTO technical_log_files(entry_id,{','.join(FILE_COLUMNS)},uploaded_at) VALUES (?,?,?,?,?,?)",
        [(entry_id, *(item[column] for column in FILE_COLUMNS), web.now()) for item in stored])


@routes.post("/api/drones/<int:drone_id>/technical-log")
@answers_errors
def add_technical_log_entry(drone_id):
    """Form: date, text, flight_id, is_issue, grounds, resolves_id, release (the status from before the issue) and
    files."""
    con = web.conn()
    shared.drone_to_change(con, drone_id, shared.can_add)
    shared.limit_upload()
    fields = entry_fields(drone_id)
    resolves_id = number("resolves_id", "open issue")
    stored = store_uploads()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            drone = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
            issue = issue_to_resolve(con, drone_id, resolves_id)
            if issue and fields["is_issue"]:
                raise AircraftError("An entry that resolves an issue cannot open one: add a second entry.")
            entry_id = insert_entry(con, drone_id, fields.pop("date"), fields.pop("text"), resolves_id=resolves_id,
                                    **fields)
            link_files(con, entry_id, stored)
            if fields["grounds"]:
                ground(con, entry_id, drone)
            if issue and issue["grounds"] and is_ticked("release") and shared.can_edit(con, drone):
                release(con, entry_id, drone, issue)
    except Exception:
        shared.drop_files(item["stored_path"] for item in stored)
        raise
    return jsonify(ok=True, id=entry_id), 201


def entry_to_change(con, entry_id):
    """An entry its author or an editor of the aircraft may change, and its aircraft."""
    row = con.execute(f"{ENTRY_SQL} WHERE e.id=?", (entry_id,)).fetchone()
    if row is None:
        abort(404)
    drone = shared.drone_to_change(con, row["drone_id"], lambda *_: True)
    if row["created_by"] != g.user["id"] and not shared.can_edit(con, drone):
        abort(403)
    return row, drone


@routes.put("/api/technical-log/<int:entry_id>")
@answers_errors
def edit_technical_log_entry(entry_id):
    """Form: date, text, flight_id, is_issue, grounds, new files and remove_file (numbers of files)."""
    con = web.conn()
    row, drone = entry_to_change(con, entry_id)
    shared.limit_upload()
    fields = entry_fields(drone["id"], row)
    if row["resolved_by"] is not None or row["resolves_id"] is not None:
        fields.update(is_issue=row["is_issue"], grounds=row["grounds"])  # settled: only the text can change
    remove = {int(number) for number in request.form.getlist("remove_file") if number.isascii() and number.isdigit()}
    stored = store_uploads()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            sets = ",".join(f"{column}=?" for column in fields)
            con.execute(f"UPDATE technical_log SET {sets}, edited_by_name=?, edited_at=? WHERE id=?",
                        (*fields.values(), shared.user_name(), web.now(), entry_id))
            link_files(con, entry_id, stored)
            dropped = [f for f in con.execute("SELECT * FROM technical_log_files WHERE entry_id=?", (entry_id,))
                       if f["id"] in remove]
            con.executemany("DELETE FROM technical_log_files WHERE id=?", [(f["id"],) for f in dropped])
            if fields["grounds"] and not row["grounds"]:
                ground(con, entry_id, drone)
    except Exception:
        shared.drop_files(item["stored_path"] for item in stored)
        raise
    shared.drop_files(f["stored_path"] for f in dropped)
    return jsonify(ok=True)


@routes.delete("/api/technical-log/<int:entry_id>")
@answers_errors
def delete_technical_log_entry(entry_id):
    """Within the retention period only an administrator, with a reason; a copy goes to deleted_records."""
    con = web.conn()
    row, drone = entry_to_change(con, entry_id)
    until = retention.kept_until(row["date"], env_int("RETENTION_YEARS"))
    try:
        reason = retention.check_delete(until, g.user, request.get_json(silent=True))
    except retention.RetentionError as exc:
        text = str(exc) if exc.status == 400 else (f"Technical log entries are kept until {exc.kept_until}: correct "
                                                   "the text instead, or ask an administrator.")
        return jsonify(error=text, kept_until=exc.kept_until), exc.status
    files = [dict(f) for f in con.execute("SELECT * FROM technical_log_files WHERE entry_id=?", (entry_id,))]
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        if reason:
            label = f"{drone['name']}, {row['date']}: {row['text'][:80]}"
            retention.record_deletion(con, "technical_log", entry_id, label, dict(entry=dict(row), files=files), reason,
                                      g.user, web.now())
        con.execute("DELETE FROM technical_log WHERE id=?", (entry_id,))
    shared.drop_files(f["stored_path"] for f in files)
    return jsonify(ok=True)


def send_entry_file(file_id, inline):
    con = web.conn()
    row = con.execute("SELECT f.*, e.drone_id FROM technical_log_files f JOIN technical_log e ON e.id=f.entry_id"
                      " WHERE f.id=?", (file_id,)).fetchone()
    if row is None:
        abort(404)
    shared.visible_drone(con, row["drone_id"])
    return shared.send_file(row, inline)


@routes.get("/api/technical-log/files/<int:file_id>/view")
@answers_errors
def view_technical_log_file(file_id):
    return send_entry_file(file_id, inline=True)


@routes.get("/api/technical-log/files/<int:file_id>/download")
@answers_errors
def download_technical_log_file(file_id):
    return send_entry_file(file_id, inline=False)


# ---- Re-parse and deletion of the aircraft

def snapshot(con, log_id):
    """The links to the flights of a log, which a re-parse replaces (as attachments.snapshot)."""
    return [dict(r) for r in con.execute(
        "SELECT e.id, f.id AS flight_id, f.idx, f.takeoff_time_s, a.ac_id FROM technical_log e"
        " JOIN flights f ON f.id=e.flight_id JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id=?", (log_id,))]


def restore(con, log_id, saved):
    """Link the entries again: to the flight that kept its number (db.store_parsed), else to one with the same
    takeoff. An entry whose flight is gone stays, without a flight."""
    for old in saved:
        match = con.execute(
            "SELECT f.id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id=? AND (f.id=? OR"
            " (a.ac_id IS ? AND f.idx IS ? AND f.takeoff_time_s IS ?)) ORDER BY f.id=? DESC",
            (log_id, old["flight_id"], old["ac_id"], old["idx"], old["takeoff_time_s"], old["flight_id"])).fetchone()
        if match:
            con.execute("UPDATE technical_log SET flight_id=? WHERE id=?", (match["id"], old["id"]))


def kept_entries(con, drone_id):
    """How many entries people wrote that are still kept: with one, the aircraft cannot be deleted."""
    years = env_int("RETENTION_YEARS")
    return sum(retention.still_kept(retention.kept_until(r["date"], years)) for r in con.execute(
        "SELECT date FROM technical_log WHERE drone_id=? AND automatic=0", (drone_id,)))
