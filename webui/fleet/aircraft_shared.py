"""What the Technical log, Configuration and Documents of an aircraft share: who may see and change them, and their
files (LOG_DIR/aircraft-files)."""
import uuid
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import quote

from flask import Response, abort, current_app, g, jsonify, request
from werkzeug.http import dump_options_header

from core import storage
import web

FOLDER = "aircraft-files"
MAX_FILENAME = 160
MAX_AMOUNT = 999


class AircraftError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def answers_errors(view):
    """An AircraftError in the view becomes its JSON answer."""
    def wrapped(*args, **kwargs):
        try:
            return view(*args, **kwargs)
        except AircraftError as exc:
            return jsonify(error=str(exc)), exc.status
    wrapped.__name__, wrapped.__doc__ = view.__name__, view.__doc__
    return wrapped


# ---- Access

def flights_of(drone_id):
    """The logbook entries of an aircraft that this user may see (shared rows: only read them)."""
    return [row for row in web.app_py.logbook_rows(copy=False) if row.get("drone_id") == drone_id]


def has_project_flight(con, drone_id, roles=None):
    """Whether a logged flight or log of the aircraft is in a project of this user (with one of roles). Paper records
    and logs without a project do not count: anyone can make those for any aircraft."""
    allowed = f" AND m.role IN ({','.join('?' * len(roles))})" if roles else ""
    return con.execute(
        "SELECT 1 FROM aircraft a JOIN logs l ON l.id=a.log_id LEFT JOIN flights f ON f.aircraft_id=a.id AND f.hidden=0"
        f" JOIN project_members m ON m.project_id={web.app_py.flight_project_expr()} AND m.user_id=?{allowed}"
        " WHERE a.drone_id=? LIMIT 1", (g.user["id"], *(roles or ()), drone_id)).fetchone() is not None


def run_start(values, is_same):
    """The index from which on all values are the same as the last one."""
    start = len(values) - 1
    while start and is_same(values[start - 1], values[-1]):
        start -= 1
    return start


def flight_ref(flight):
    return {key: flight[key] for key in ("flight_id", "takeoff_utc")}


def unchanged(steps, is_same):
    """{since: the flight from which on the value is the same, before: the value before it (left out when it was never
    another)} or None when it is new on the last flight. steps: [(flight, value)] by takeoff."""
    start = run_start([value for _, value in steps], is_same)
    if start == len(steps) - 1:
        return None
    before = dict(before=steps[start - 1][1]) if start else {}
    return dict(since=flight_ref(steps[start][0]), **before)


def visible_drone(con, drone_id):
    """The aircraft, or 404 for who may not see its technical log, configuration and documents: administrators, its
    manager, and members of a project the aircraft is or was in, or that has a flight of it."""
    drone = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if drone is None:
        abort(404)
    if g.user["is_admin"] or drone["manager_id"] == g.user["id"]:
        return drone
    in_project = con.execute(
        "SELECT 1 FROM project_members WHERE user_id=? AND (project_id IS ? OR project_id IN"
        " (SELECT project_id FROM drone_projects WHERE drone_id=?))",
        (g.user["id"], drone["default_project_id"], drone_id)).fetchone()
    if not in_project and not has_project_flight(con, drone_id):
        abort(404)
    return drone


def can_edit(con, drone):
    """Who may change the aircraft's details: administrators, managers of its project and its linked manager."""
    return bool(web.app_py.can_edit_drone_details(con, drone))


def can_add(con, drone):
    """Who may write in the technical log and change parts: also who may add flights to a project the aircraft is in
    now, or edit a flight of it in one of their projects (its pilots)."""
    if can_edit(con, drone):
        return True
    projects = web.app_py.drone_current_projects(con, drone)
    if any(web.app_py.role_on(con, project) in web.app_py.ADD_ROLES for project in projects):
        return True
    return has_project_flight(con, drone["id"], web.app_py.EDIT_ROLES)


def drone_to_change(con, drone_id, allowed):
    """The aircraft for a change: a browser session, and allowed(con, drone) (can_add or can_edit)."""
    web.session_required()
    drone = visible_drone(con, drone_id)
    if not allowed(con, drone):
        abort(403)
    return drone


# ---- Fields

def text_field(raw, label, limit, required=True):
    text = raw.strip() if isinstance(raw, str) else ""
    if required and not text:
        raise AircraftError(f"{label} is required.")
    if len(text) > limit:
        raise AircraftError(f"{label} can be at most {limit} characters.")
    return text


def amount_field(raw):
    """How many of a part, 1 when left empty."""
    if raw in (None, ""):
        return 1
    if type(raw) is not int or not 1 <= raw <= MAX_AMOUNT:
        raise AircraftError(f"The amount must be a whole number from 1 to {MAX_AMOUNT}.")
    return raw


def arrangement_field(raw):
    """How the parts are connected or placed, such as 12S2P; optional."""
    return text_field(raw, "The arrangement", 60, required=False)


def fitted(line):
    """{value, amount, arrangement} of a row of drone_parts or a line of a configuration, which leaves out an amount of 1
    and an empty arrangement."""
    line = dict(line)
    return dict(value=line["value"], amount=line.get("amount", 1), arrangement=line.get("arrangement", ""))


def fitted_key(line):
    """The same for lines with the same fitted; upper and lower case do not count."""
    return line["value"].casefold(), line["amount"], line["arrangement"].casefold()


def fitted_text(line):
    """What is fitted as text: "4× 6S 11000mAh (12S2P)"; the amount only when there is more than one."""
    counted = f"{line['amount']}× {line['value']}" if line["amount"] > 1 else line["value"]
    return f"{counted} ({line['arrangement']})" if line["arrangement"] else counted


def date_field(raw, label, past=False):
    """An optional YYYY-MM-DD date or None; past: not after today (a day of slack for time zones)."""
    if raw in (None, ""):
        return None
    try:
        day = date.fromisoformat(str(raw))
    except ValueError:
        raise AircraftError(f"{label} must be a date (YYYY-MM-DD).") from None
    if past and day > date.today() + timedelta(days=1):
        raise AircraftError(f"{label} cannot be in the future.")
    return day.isoformat()


def user_name():
    return g.user["display_name"] or g.user["username"]


# ---- Files

def folder():
    return Path(web.STORAGE_DIR) / FOLDER


def limit_upload():
    """Call before request.form or request.files is read."""
    request.max_content_length = current_app.config["ATTACHMENT_MAX_BYTES"] + 2**20


def store_upload(uploaded):
    """Keep an uploaded file: its columns (filename, stored_path, compressed, size_bytes)."""
    limit = current_app.config["ATTACHMENT_MAX_BYTES"]
    folder().mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        staged, compressed, size, _, _ = storage.save_attachment(uploaded.stream, folder(), limit)
    except ValueError:
        raise AircraftError(f"A file must be non-empty and at most {limit // 10**6} MB.") from None
    stored = folder() / (uuid.uuid4().hex + (".gz" if compressed else ""))
    staged.rename(stored)
    name = Path(uploaded.filename.replace("\\", "/")).name[-MAX_FILENAME:]
    return dict(filename=name, stored_path=stored.name, compressed=int(compressed), size_bytes=size)


def drop_files(stored_paths):
    for name in stored_paths:
        (folder() / name).unlink(missing_ok=True)


def file_payload(row, url):
    """What the pages need to show a file: url is its address without /view or /download."""
    return dict(id=row["id"], filename=row["filename"], size_bytes=row["size_bytes"], download=f"{url}/download",
                view=f"{url}/view" if storage.view_type(row["filename"]) else None)


def send_file(row, inline):
    path = folder() / row["stored_path"]
    if problem := storage.stored_file_problem(path):
        current_app.logger.error("Missing aircraft file %s: %s", path, problem)
        raise AircraftError(storage.UNAVAILABLE, 503)
    mimetype = storage.view_type(row["filename"]) if inline else "application/octet-stream"
    if not mimetype:
        raise AircraftError("This file type cannot be viewed in the browser; download it instead.", 415)
    ascii_name = row["filename"].encode("ascii", "ignore").decode() or "file"
    disposition = dump_options_header("inline" if inline else "attachment", {"filename": ascii_name})
    headers = {"Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(row['filename'], safe='')}",
               "Content-Length": str(row["size_bytes"]), "Cache-Control": "private, no-store",
               "X-Content-Type-Options": "nosniff"}
    if mimetype != "application/pdf":
        headers["Content-Security-Policy"] = "sandbox; default-src 'none'; img-src 'self'; media-src 'self'"
    return Response(storage.chunks(path, bool(row["compressed"])), mimetype=mimetype, headers=headers)
