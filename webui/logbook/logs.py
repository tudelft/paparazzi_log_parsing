"""Logs: the Logs page and API (list, detail, date, project, aircraft link, downloads, MATLAB export, reparse, delete),
uploads and their reservations, date suggestions, source links and the ingest status.

Parsing and ingestion stay in app.py (reached as web.app_py.<name>). app.py adds the routes (web.Routes).
"""
import contextlib
from datetime import datetime, timedelta, timezone
import errno
import json
from pathlib import Path
import posixpath
import shutil
import threading
import time
import uuid

from flask import Response, abort, current_app, g, jsonify, request, stream_with_context

from logbook import attachments
from logbook import chunked
from logbook import date_suggest
from logbook import firmware
from logbook import flights as flights_page
from core import db
from logbook import historical
from logbook import links
from logbook import mav_parse
from logbook import message_series
from core import retention
from core import storage
from logbook import tags
import web
from core.config import env_int

routes = web.Routes()


def new_stage_rel():
    return str(Path("local") / uuid.uuid4().hex)


def pending_upload_work(con):
    return dict(con.execute(
        "SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes),0) AS bytes FROM ("
        " SELECT size_bytes FROM ingest WHERE status IN ('accepted','hashing')"
        " UNION ALL SELECT size_bytes FROM logs WHERE status IN ('queued','parsing'))").fetchone())


@routes.post("/api/upload-reservations")
def reserve_bulk_upload():
    con = web.conn()
    if not web.app_py.can_upload_any(con):
        return jsonify(error="you cannot add logs"), 403
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify(error="Send a JSON object."), 400
    token, size = body.get("token"), body.get("size_bytes")
    if (not isinstance(token, str) or len(token) != 32 or any(c not in "0123456789abcdef" for c in token)
            or type(size) is not int or not 0 < size <= 2**63 - 1):
        return jsonify(error="Supply a 32-character hex token and positive size_bytes."), 400
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        con.execute("DELETE FROM bulk_reservations WHERE expires_at<?", (time.time(),))
        existing = con.execute("SELECT * FROM bulk_reservations WHERE token=?", (token,)).fetchone()
        if existing:
            if existing["user_id"] != g.user["id"] or existing["size_bytes"] != size:
                return jsonify(error="Reservation token conflict."), 409
            return jsonify(token=token)
        backlog = pending_upload_work(con)
        held = con.execute("SELECT COUNT(*) AS count,COALESCE(SUM(size_bytes),0) AS bytes"
                           " FROM bulk_reservations WHERE ingest_id IS NULL").fetchone()
        count, size_pending = backlog["count"] + held["count"], backlog["bytes"] + held["bytes"]
        if count and (count >= env_int("BULK_MAX_PENDING") or size_pending + size > env_int("BULK_MAX_BYTES")):
            return jsonify(error="Bulk upload budget is full; retry later."), 429, {"Retry-After": "5"}
        try:
            storage.ensure_space(web.DATA_DIR, 2 * size + held["bytes"], env_int("LOCAL_MIN_FREE_BYTES"))
        except OSError as exc:
            if exc.errno != errno.ENOSPC:
                raise
            return jsonify(error=str(exc)), 429, {"Retry-After": "5"}
        con.execute("INSERT INTO bulk_reservations(token,user_id,size_bytes,expires_at) VALUES (?,?,?,?)",
                    (token, g.user["id"], size, time.time() + 3600))
    return jsonify(token=token), 201


def upload_reserved_pair(con, token):
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT * FROM bulk_reservations WHERE token=? AND user_id=?",
                          (token, g.user["id"])).fetchone()
        if row is None or row["expires_at"] < time.time():
            return jsonify(error="Bulk reservation expired; rerun the script."), 409
        if row["ingest_id"] is not None:
            return jsonify(results=[dict(status="accepted", ingest_id=row["ingest_id"])])
        if row["uploading"]:
            return jsonify(error="This upload is still being received."), 429, {"Retry-After": "5"}
        con.execute("UPDATE bulk_reservations SET uploading=1 WHERE token=?", (token,))
    request.max_content_length = row["size_bytes"] + (1 << 20)
    stage_rel = new_stage_rel()
    stage = web.app_py.ingest_stage(stage_rel)
    stage.mkdir(parents=True, exist_ok=True)
    accepted = False
    try:
        given_tags = upload_tags(con)
        files, names = request.files.getlist("files"), request.form.getlist("names")
        if (len(files) != 2 or len(names) != 2 or not names[0].endswith(".data")
                or names[1] != names[0][:-5] + ".log"):
            return jsonify(error="Reserved uploads require exactly one .data/.log pair."), 400
        storage.ensure_space(stage, row["size_bytes"], env_int("LOCAL_MIN_FREE_BYTES"))
        storage.copy_local(files[0].stream, stage / "log.data", env_int("LOCAL_MIN_FREE_BYTES"))
        storage.copy_local(files[1].stream, stage / "log.log", env_int("LOCAL_MIN_FREE_BYTES"))
        size = sum((stage / name).stat().st_size for name in ("log.data", "log.log"))
        if size != row["size_bytes"]:
            return jsonify(error="Files changed size after reservation; rerun the script."), 400
        iid = web.app_py.insert_ingest(con, "pair", web.app_py.clean_relpath(names[0]), stage_rel, "log.data", "log.log",
                            size, g.user["id"], reservation=token, tags=given_tags)
        accepted = True
        web.app_py.ingest_jobs.put(iid)
        return jsonify(results=[dict(status="accepted", ingest_id=iid)])
    except tags.TagError as exc:
        return jsonify(error=str(exc)), exc.status
    except OSError as exc:
        current_app.logger.exception("Could not stage reserved upload")
        return jsonify(error=f"Could not stage upload: {exc}"), 503, {"Retry-After": "5"}
    finally:
        if not accepted:
            web.app_py.drop_stage(stage)
            with db.write_lock, con:
                con.execute("DELETE FROM bulk_reservations WHERE token=? AND ingest_id IS NULL", (token,))


def upload_tags(con):
    """Tags given with an upload (form field "tags", comma-separated, or several): new names create tags (tags.py).
    The logs' flights get them once parsed; a log that was already there gets them on its flights."""
    names = [t for value in request.form.getlist("tags") for t in value.split(",") if t.strip()]
    if not names:
        return None
    def go():
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            return tags.dump(tags.resolve(con, names, g.user["id"], web.now()))
    return db.retry_locked(go, con)


@routes.post("/api/upload")
def upload():
    """Save files to disk and return immediately. Hashing, duplicates and parse run in the background."""
    con = web.conn()
    if not web.app_py.can_upload_any(con):
        return jsonify(error="you cannot add logs"), 403
    reservation = request.headers.get("X-Bulk-Reservation")
    if reservation:
        return upload_reserved_pair(con, reservation)
    try:
        given_tags = upload_tags(con)
    except tags.TagError as exc:
        return jsonify(error=str(exc)), exc.status
    files = request.files.getlist("files")
    names = request.form.getlist("names")
    # large files sent in pieces beforehand (chunked.py), by id, with their names
    pieces, piece_names = request.form.getlist("chunked"), request.form.getlist("chunked_names")
    if not files and not pieces:
        return jsonify(error="no files"), 400
    if len(piece_names) != len(pieces):
        return jsonify(error="Give a name for every chunked upload."), 400
    stage_rel = new_stage_rel()
    stage = web.app_py.ingest_stage(stage_rel)
    stage.mkdir(parents=True, exist_ok=True)
    saved = []
    try:
        for i, f in enumerate(files):
            rel = web.app_py.clean_relpath(names[i] if i < len(names) else f.filename or f"file{i}")
            if not rel:
                continue
            dest_name = f"{i}_{web.app_py.safe_filename(posixpath.basename(rel))}"
            dest = stage / dest_name
            storage.copy_local(f.stream, dest, env_int("LOCAL_MIN_FREE_BYTES"))
            saved.append((rel, dest_name, dest))
        for i, (piece, name) in enumerate(zip(pieces, piece_names), len(files)):
            rel = web.app_py.clean_relpath(name)
            if not rel:
                continue
            taken, _ = chunked.take(piece, g.user["id"])
            dest_name = f"{i}_{web.app_py.safe_filename(posixpath.basename(rel))}"
            dest = stage / dest_name
            shutil.move(str(taken), dest)
            saved.append((rel, dest_name, dest))
    except chunked.Error as exc:
        web.app_py.drop_stage(stage)
        return jsonify(error=str(exc)), exc.status
    except OSError as exc:
        web.app_py.drop_stage(stage)
        current_app.logger.exception("Could not stage upload")
        return jsonify(error=f"Could not stage upload: {exc}"), 503, {"Retry-After": "5"}
    if not saved:
        web.app_py.drop_stage(stage)
        return jsonify(error="no files"), 400
    results = []
    zips = [(rel, dest_name, dest) for rel, dest_name, dest in saved if rel.lower().endswith(".zip")]
    others = [(rel, dest_name, dest) for rel, dest_name, dest in saved if not rel.lower().endswith(".zip")]
    for rel, dest_name, dest in zips:
        zip_rel = new_stage_rel()
        zip_dir = web.app_py.ingest_stage(zip_rel)
        zip_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(str(dest), zip_dir / dest_name)
        iid = web.app_py.insert_ingest(con, "zip", rel, zip_rel, dest_name, None,
                            (zip_dir / dest_name).stat().st_size, g.user["id"], tags=given_tags)
        web.app_py.ingest_jobs.put(iid)
        results.append({"name": rel, "status": "accepted", "ingest_id": iid})
    found = {}
    ignored = []
    for rel, dest_name, dest in others:
        d, base = posixpath.split(rel)
        stem, ext = posixpath.splitext(base)
        ext = ext.lower()
        if ext in mav_parse.MAV_SINGLE_EXTS:
            iid, size = web.app_py.enqueue_staged_log(con, stage_rel, rel, dest, g.user["id"], tags=given_tags)
            results.append({"name": rel, "status": "accepted", "ingest_id": iid, "size_bytes": size})
            continue
        if ext not in (".data", ".log"):
            ignored.append(rel)
            continue
        found.setdefault((d, stem), {})[ext] = dest_name
    for rel in ignored:
        results.append({"name": rel, "status": "rejected", "reason": "not a recognised log or zip file"})
    for (d, stem), parts in sorted(found.items()):
        name = posixpath.join(d, stem + ".data") if d else stem + ".data"
        if ".data" in parts and ".log" in parts:
            iid, size = web.app_py.enqueue_staged_log(con, stage_rel, name, stage / parts[".data"], g.user["id"],
                                           companion=stage / parts[".log"], tags=given_tags)
            results.append({"name": name, "status": "accepted", "ingest_id": iid, "size_bytes": size})
            continue
        if ".log" in parts and ".data" not in parts:
            log_name = posixpath.join(d, stem + ".log") if d else stem + ".log"
            iid, size = web.app_py.enqueue_staged_log(con, stage_rel, log_name, stage / parts[".log"], g.user["id"], tags=given_tags)
            results.append({"name": log_name, "status": "accepted", "ingest_id": iid, "size_bytes": size})
            continue
        if ".data" in parts:
            results.append({"name": name, "status": "rejected", "reason": "no matching .log file"})
        else:
            results.append({"name": posixpath.join(d, stem + ".log") if d else stem + ".log",
                            "status": "rejected", "reason": "no matching .data file"})
    for _, _, dest in saved:
        dest.unlink(missing_ok=True)  # files that were not part of a pair
    with contextlib.suppress(OSError):
        stage.rmdir()
    return jsonify(results=results)


@routes.post("/api/logs/check")
def check_logs():
    """Which of these .data hashes are already stored, and uploaded by this user? Lets a client skip uploading them.
    For logs the user may see (as GET /api/logs/<id>), also the log id, name, status and its flights, so a client that
    knows a file only by its hash can attach files to the log or comment on its flights."""
    hashes = (request.get_json(silent=True) or {}).get("sha256")
    if not isinstance(hashes, list) or len(hashes) > 5000:
        return jsonify(error="send {\"sha256\": [up to 5000 hashes]}"), 400
    wanted = [h.lower() for h in hashes if isinstance(h, str) and len(h) == 64]
    con = web.conn()
    where, params = web.app_py.own_clause()
    known = {}
    for i in range(0, len(wanted), 500):
        chunk = wanted[i:i + 500]
        done = {}
        marks = ",".join("?" * len(chunk))
        for r in con.execute(f"SELECT id, sha256, name, status, uploaded_by, log_path IS NOT NULL AS has_log,"
                             f" ({where}) AS visible FROM logs WHERE sha256 IN ({marks})", (*params, *chunk)):
            # mine=False: a client uploads the file anyway, which proves it has it and adds a co-uploader.
            entry = {"has_log": bool(r["has_log"]), "mine": web.app_py.is_uploader(con, r["id"], r["uploaded_by"])}
            if r["visible"]:
                entry.update(id=r["id"], name=r["name"], status=r["status"], flights=[])
                if r["status"] == "done":
                    done[r["id"]] = entry
            known[r["sha256"]] = entry
        if done:
            for f in con.execute(
                    "SELECT f.id, f.idx, f.takeoff_utc, f.duration_s, f.hidden, f.comment, a.log_id FROM flights f"
                    f" JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id IN ({','.join('?' * len(done))})"
                    " ORDER BY a.log_id, f.takeoff_time_s IS NULL, f.takeoff_time_s, a.ac_id, f.idx", list(done)):
                done[f["log_id"]]["flights"].append({k: f[k] for k in f.keys() if k != "log_id"})
    return jsonify(known=known)


@routes.put("/api/admin/logs/<int:log_id>/aircraft/<int:ac_id>")
def admin_log_aircraft_link(log_id, ac_id):
    web.session_required()
    web.admin_required()
    con = web.conn()
    if not con.execute("SELECT 1 FROM aircraft WHERE log_id=? AND ac_id=?", (log_id, ac_id)).fetchone():
        abort(404)
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or "drone_id" not in body:
        return jsonify(error="send drone_id (or null to clear the manual assignment)"), 400
    drone_id = body["drone_id"]
    if drone_id is not None and (type(drone_id) is not int or not con.execute(
            "SELECT 1 FROM drones WHERE id=?", (drone_id,)).fetchone()):
        return jsonify(error="choose an existing fleet aircraft or clear the manual assignment"), 400
    with con:
        con.execute("DELETE FROM log_aircraft_links WHERE log_id=? AND ac_id=?", (log_id, ac_id))
        if drone_id is not None:
            con.execute("INSERT INTO log_aircraft_links(log_id,ac_id,drone_id) VALUES(?,?,?)",
                        (log_id, ac_id, drone_id))
        web.app_py.link_log_aircraft(con, log_id, ac_id=ac_id)
    return jsonify(ok=True)


@routes.put("/api/logs/<int:log_id>/project")
def set_log_project(log_id):
    web.admin_required()
    con = web.conn()
    web.app_py.visible_log(con, log_id, "id")
    raw = (request.get_json(silent=True) or {}).get("project_id")
    project_id = int(raw) if isinstance(raw, int) or (isinstance(raw, str) and raw.isdigit()) else None
    if raw not in (None, "") and project_id is None:
        return jsonify(error="no such project"), 400
    if project_id is not None and not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        return jsonify(error="no such project"), 404
    con.execute("UPDATE logs SET project_id=? WHERE id=?", (project_id, log_id))
    con.commit()
    return jsonify(ok=True)


@routes.put("/api/logs/<int:log_id>/date")
def set_log_date(log_id):
    """Set or clear the calendar date used when the file clock is missing or 1980. Time of day is kept."""
    con = web.conn()
    row = web.app_py.visible_log(con, log_id)
    if not web.app_py.can_set_log_date(con, row):
        return jsonify(error="you cannot set the date of this log"), 403
    value = web.app_py.parse_date_override((request.get_json(silent=True) or {}).get("date_override"))
    if value is False:
        return jsonify(error="enter a date as YYYY-MM-DD"), 400
    con.execute("UPDATE logs SET date_override=?, date_override_by=?, date_override_note=NULL WHERE id=?",
                (value, g.user["id"] if value else None, log_id))
    web.app_py.redo_undated_projects(con, log_id=log_id)
    web.app_py.assign_log_flights(con, log_id)
    con.commit()
    out = web.app_py.log_dict(con.execute("SELECT * FROM logs WHERE id=?", (log_id,)).fetchone())
    out["can_edit_date"] = True
    return jsonify(ok=True, date_override=value, date_ok=out["date_ok"], start_utc=out.get("start_utc"))


def date_suggestions(con):
    return date_suggest.suggestions(con, web.app_py.clock_implausible)


def accept_date_suggestion(con, log_id, suggestion):
    con.execute("UPDATE logs SET date_override=?, date_override_by=?, date_override_note=? WHERE id=?",
                (suggestion["date"], g.user["id"], "suggested: " + suggestion["reason"], log_id))
    web.app_py.redo_undated_projects(con, log_id=log_id)
    web.app_py.assign_log_flights(con, log_id)


def log_folder(name):
    return (name or "").replace("\\", "/").rpartition("/")[0]


def folder_suggestions(con, row, found):
    """The suggestions for the logs in the same upload folder as row that this user may date (row's own included)."""
    folder = log_folder(row["name"])
    rows = con.execute(f"SELECT * FROM logs WHERE id IN ({','.join('?' * len(found))})", list(found)).fetchall() \
        if found else []
    return {r["id"]: found[r["id"]] for r in rows if log_folder(r["name"]) == folder and web.app_py.can_set_log_date(con, r)}


@routes.post("/api/logs/<int:log_id>/date/suggestion")
def accept_log_date_suggestion(log_id):
    """Accept the date suggestion of this log (see date_suggest), or with {"folder": true} those of every log in its
    upload folder that the user may date; sets the date override."""
    con = web.conn()
    row = web.app_py.visible_log(con, log_id)
    if not web.app_py.can_set_log_date(con, row):
        return jsonify(error="you cannot set the date of this log"), 403
    whole_folder = bool((request.get_json(silent=True) or {}).get("folder"))
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        found = date_suggestions(con)
        if log_id not in found:
            return jsonify(error="there is no date suggestion for this log"), 409
        chosen = folder_suggestions(con, row, found) if whole_folder else {log_id: found[log_id]}
        for i, suggestion in chosen.items():
            accept_date_suggestion(con, i, suggestion)
    return jsonify(ok=True, date_override=found[log_id]["date"], accepted=len(chosen))


@routes.get("/api/admin/date-suggestions")
def admin_date_suggestions():
    """List the date suggestions for logs without a usable date."""
    web.admin_required()
    con = web.conn()
    found = date_suggestions(con)
    names = {r["id"]: r["name"] for r in con.execute(
        f"SELECT id, name FROM logs WHERE id IN ({','.join('?' * len(found))})", list(found))} if found else {}
    return jsonify(suggestions=[dict(s, log_id=i, log_name=names.get(i)) for i, s in sorted(found.items())])


@routes.post("/api/admin/date-suggestions")
def admin_accept_date_suggestions():
    """Accept the date suggestions: all, or only {"log_ids": [...]}."""
    web.admin_required()
    con = web.conn()
    wanted = (request.get_json(silent=True) or {}).get("log_ids")
    if wanted is not None and (not isinstance(wanted, list) or not all(isinstance(i, int) for i in wanted)):
        return jsonify(error="log_ids must be a list of log ids"), 400
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        found = date_suggestions(con)
        if wanted is not None:
            found = {i: found[i] for i in wanted if i in found}
        for log_id, suggestion in found.items():
            accept_date_suggestion(con, log_id, suggestion)
    return jsonify(ok=True, accepted=len(found))


@routes.post("/api/sources/links")
def decide_source_link():
    """Correct the automatic SD/GCS merging by hand. same=true: all flight_ids are one flight (join);
    same=false: the first flight is not the same flight as each of the others (split it off).
    Needs edit rights on every flight."""
    web.session_required()
    body = request.get_json(silent=True) or {}
    flight_ids, same = body.get("flight_ids"), body.get("same")
    if (type(same) is not bool or not isinstance(flight_ids, list) or not 2 <= len(flight_ids) <= 20
            or any(type(f) is not int for f in flight_ids) or len(set(flight_ids)) < len(flight_ids)):
        return jsonify(error="flight_ids (2-20 different flights) and same (true/false) are required"), 400
    con = web.conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            for flight_id in flight_ids:
                _, err = web.app_py.visible_editable_flight(con, flight_id)
                if err:
                    raise historical.RecordError("No such editable flight.", 404 if err == "missing" else 403)
            if same:
                rows = con.execute(
                    "SELECT a.log_id, a.drone_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                    f" WHERE f.id IN ({','.join('?' * len(flight_ids))})", flight_ids).fetchall()
                if len({r["log_id"] for r in rows}) < len(rows):
                    raise historical.RecordError("Two flights from one log cannot be one flight.", 400)
                if len({r["drone_id"] for r in rows} - {None}) > 1:
                    raise historical.RecordError("These recordings belong to different fleet aircraft.", 400)
                for other in flight_ids[1:]:  # join every pair, so the group holds whatever else is decided
                    links.decide_sources(con, other, [f for f in flight_ids if f != other], True, g.user["id"], web.now())
            links.decide_sources(con, flight_ids[0], flight_ids[1:], same, g.user["id"], web.now())
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


def outdated_sql():
    """Match logs whose stored parser version is not the one that would parse them today."""
    return ("((COALESCE(parser_name,'') = ? AND COALESCE(parser_version,'') != ?)"
            " OR (COALESCE(parser_name,'') = ? AND COALESCE(parser_version,'') != ?)"
            " OR (COALESCE(parser_name,'') != ? AND COALESCE(parser_name,'') != ?"
            " AND COALESCE(parser_version,'') != ?))",
            (mav_parse.PARSER_NAME, mav_parse.PARSER_VERSION,
             mav_parse.BLACKBOX_PARSER_NAME, mav_parse.BLACKBOX_PARSER_VERSION,
             mav_parse.PARSER_NAME, mav_parse.BLACKBOX_PARSER_NAME, web.app_py.current_version() or ""))


def log_kept_until(con, log_id):
    """The last day a log must be kept (retention.py): RETENTION_YEARS after its latest real flight (not a ground run
    or a simulation) as dated in the logbook, or after the upload when the file clock has no calendar date. None when
    it has no real flight or the rule is off."""
    years = env_int("RETENTION_YEARS")
    log = con.execute("SELECT start_utc, date_override, uploaded_at FROM logs WHERE id=?", (log_id,)).fetchone()
    if years <= 0 or log is None:
        return None
    days = web.app_py.clock_shift_days(log["start_utc"], log["date_override"])
    latest = None
    for f in con.execute("SELECT f.takeoff_utc, a.simulation FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
                         " WHERE a.log_id=? AND COALESCE(f.verdict_override, f.verdict, 'flight') != 'ground'", (log_id,)):
        if f["simulation"] and (json.loads(f["simulation"]) or {}).get("detected"):
            continue
        takeoff = web.app_py.shift_iso(f["takeoff_utc"], days)
        if takeoff and not web.app_py.clock_implausible(takeoff):
            day = takeoff[:10]
        else:  # no calendar date in the file: the date set by hand, else the upload
            day = log["date_override"] or (log["uploaded_at"] or "")[:10]
        latest = max(latest or day, day)
    return retention.kept_until(latest, years)


def deleted_log_snapshot(con, log_id):
    log = dict(con.execute(
        "SELECT l.id, l.name, l.sha256, l.size_bytes, l.log_type, l.start_utc, l.date_override, l.uploaded_at,"
        " l.project_id, p.name AS project_name, COALESCE(u.display_name, u.username) AS uploaded_by"
        " FROM logs l LEFT JOIN projects p ON p.id = l.project_id LEFT JOIN users u ON u.id = l.uploaded_by"
        " WHERE l.id=?", (log_id,)).fetchone())
    log["flights"] = [dict(r) for r in con.execute(
        "SELECT f.id, f.idx, f.takeoff_utc, f.landing_utc, f.duration_s, COALESCE(f.verdict_override, f.verdict) AS verdict,"
        " COALESCE(d.name, a.name) AS aircraft, a.pic, a.pac, a.gcs, f.pic_user_id, f.project_id, f.comment"
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id LEFT JOIN drones d ON d.id = a.drone_id"
        " WHERE a.log_id=? ORDER BY f.takeoff_utc, f.id", (log_id,))]
    return log


@routes.get("/logs")
def index():
    return web.send_page("index.html")


@routes.get("/api/status")
def status():
    con = web.conn()
    where, params = web.app_py.list_clause()
    counts = {r["status"]: r["n"] for r in
              con.execute(f"SELECT status, COUNT(*) n FROM logs WHERE {where} GROUP BY status", params)}
    od_sql, od_params = outdated_sql()
    outdated = con.execute(f"SELECT COUNT(*) FROM logs WHERE {where} AND status='done' AND {od_sql}",
                           (*params, *od_params)).fetchone()[0]
    date_unknown = con.execute(
        f"SELECT COUNT(*) FROM logs WHERE {where} AND status='done' AND date_override IS NULL"
        " AND (start_utc IS NULL OR start_utc < ?)", (*params, f"{web.app_py.CLOCK_MIN_YEAR:04d}-01-01")).fetchone()[0]
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    if g.user["is_admin"]:
        ingest_waiting = con.execute(
            "SELECT COUNT(*) FROM ingest WHERE status IN ('accepted','hashing')").fetchone()[0]
        ingest_counts = {r["status"]: r["n"] for r in
                         con.execute("SELECT status, COUNT(*) n FROM ingest WHERE uploaded_at>=? GROUP BY status",
                                     (cutoff,))}
    else:
        ingest_waiting = con.execute(
            "SELECT COUNT(*) FROM ingest WHERE status IN ('accepted','hashing') AND uploaded_by=?",
            (g.user["id"],)).fetchone()[0]
        ingest_counts = {r["status"]: r["n"] for r in
                         con.execute("SELECT status, COUNT(*) n FROM ingest WHERE uploaded_by=? AND uploaded_at>=?"
                                     " GROUP BY status", (g.user["id"], cutoff))}
    backlog = pending_upload_work(con)
    co_uploaded = [dict(r) for r in con.execute(
        "SELECT i.log_id, l.name FROM ingest i JOIN logs l ON l.id=i.log_id WHERE i.uploaded_by=? AND i.uploaded_at>=?"
        " AND i.status='duplicate' AND i.error LIKE ? GROUP BY i.log_id ORDER BY MAX(i.id) DESC LIMIT 20",
        (g.user["id"], cutoff, web.app_py.CO_UPLOADED + "%"))]
    return jsonify(parser_version=web.app_py.current_version(), path_rate_hz=web.app_py.PATH_RATE, queue=web.app_py.jobs.qsize(), counts=counts,
                   outdated=outdated, date_unknown=date_unknown, ingest=ingest_counts, ingest_waiting=ingest_waiting,
                   ingest_queue=web.app_py.ingest_jobs.qsize(), backlog=dict(backlog), co_uploaded=co_uploaded)


@routes.get("/api/ingest/<int:ingest_id>")
def ingest_result(ingest_id):
    """Upload receipts remain accessible to their uploader after automatic project assignment."""
    row = web.conn().execute(
        "SELECT i.id,i.status,i.error,i.log_id,l.status AS log_status,l.error AS log_error"
        " FROM ingest i LEFT JOIN logs l ON l.id=i.log_id"
        " WHERE i.id=? AND (? OR i.uploaded_by=?)",
        (ingest_id, g.user["is_admin"], g.user["id"])).fetchone()
    if row is None:
        abort(404)
    out = dict(row)
    if row["log_status"] == "done":  # the flights found in the log, e.g. to download them right after the upload
        out["flight_ids"] = [r[0] for r in web.conn().execute(
            "SELECT f.id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id=? ORDER BY f.id",
            (row["log_id"],))]
    return jsonify(out)


@routes.get("/api/logs")
def list_logs():
    where, params = web.app_py.list_clause("l.")
    search = request.args.get("q", "").strip()
    if search:
        where += " AND instr(lower(l.name), lower(?))>0"
        params = (*params, search)
    status_filter = request.args.get("status", "all")
    if status_filter not in ("all", "errors", "unfinished", "failures", "outdated", "date_unknown"):
        return jsonify(error="Invalid log status filter"), 400
    if status_filter in ("errors", "failures"):
        where += " AND l.status='error'"
    elif status_filter == "unfinished":
        where += " AND l.status IN ('queued','parsing','error')"
    elif status_filter == "outdated":  # the same logs /api/status counts as outdated
        od_sql, od_params = outdated_sql()
        where += " AND l.status='done' AND " + od_sql.replace("parser_", "l.parser_")
        params = (*params, *od_params)
    elif status_filter == "date_unknown":
        where += " AND l.status='done' AND l.date_override IS NULL AND (l.start_utc IS NULL OR l.start_utc < ?)"
        params = (*params, f"{web.app_py.CLOCK_MIN_YEAR:04d}-01-01")
    if request.args.get("mine") == "1":  # the upload dialog's "Your recent uploads"
        mine, mine_params = web.app_py.uploader_clause("l.")
        where += " AND " + mine
        params = (*params, *mine_params)
    if request.args.get("log", "").isdigit():  # /logs#log<id> opens that one log, wherever it is in the list
        where += " AND l.id=?"
        params = (*params, int(request.args["log"]))
    con = web.conn()
    try:
        limit = min(max(int(request.args.get("limit", 100)), 1), 200)
    except (TypeError, ValueError):
        limit = 100
    try:
        offset = max(int(request.args.get("offset", 0)), 0)
    except (TypeError, ValueError):
        offset = 0
    page = None
    receipts = {}
    row_offset = offset
    if status_filter == "failures":
        receipt_where = "i.status IN ('error','rejected') AND (? OR i.uploaded_by=?)"
        receipt_params = (g.user["is_admin"], g.user["id"])
        if search:
            receipt_where += " AND instr(lower(i.name), lower(?))>0"
            receipt_params = (*receipt_params, search)
        if request.args.get("project", "").isdigit():
            receipt_where += " AND 0=1"
        candidates = (
            "WITH results AS (SELECT 'log' AS row_type,l.id,l.uploaded_at FROM logs l WHERE " + where +
            " UNION ALL SELECT 'ingest',i.id,i.uploaded_at FROM ingest i WHERE " + receipt_where +
            " AND NOT EXISTS (SELECT 1 FROM logs l WHERE l.id=i.log_id AND " + where + ")) ")
        candidate_params = (*params, *receipt_params, *params)
        total = con.execute(candidates + "SELECT COUNT(*) FROM results", candidate_params).fetchone()[0]
        page = con.execute(
            candidates + "SELECT * FROM results ORDER BY uploaded_at DESC,id DESC,row_type LIMIT ? OFFSET ?",
            (*candidate_params, limit, offset)).fetchall()
        log_ids = [r["id"] for r in page if r["row_type"] == "log"]
        ingest_ids = [r["id"] for r in page if r["row_type"] == "ingest"]
        if ingest_ids:
            receipts = {r["id"]: {**dict(r), "row_type": "ingest"} for r in con.execute(
                "SELECT id,name,size_bytes,status,error,uploaded_at FROM ingest WHERE id IN (" +
                ",".join("?" for _ in ingest_ids) + ")", ingest_ids)}
        where = "l.id IN (" + ",".join("?" for _ in log_ids) + ")" if log_ids else "0=1"
        params = tuple(log_ids)
        row_offset = 0
    else:
        total = con.execute("SELECT COUNT(*) FROM logs l WHERE " + where, params).fetchone()[0]
    rows = con.execute(
        "SELECT l.*, p.name AS project_name,"
        " (SELECT COALESCE(u.display_name, u.username) FROM users u WHERE u.id = l.uploaded_by) AS uploaded_by_name,"
        " (SELECT f.id FROM flights f JOIN aircraft a ON a.id = f.aircraft_id WHERE a.log_id = l.id"
        "  ORDER BY f.takeoff_time_s, f.id LIMIT 1) AS first_flight_id,"
        " (SELECT COUNT(*) FROM flights f JOIN aircraft a ON a.id = f.aircraft_id WHERE a.log_id = l.id) AS flight_rows,"
        " (SELECT group_concat(COALESCE(u.display_name, u.username), ', ') FROM log_uploaders x"
        " JOIN users u ON u.id = x.user_id WHERE x.log_id = l.id) AS co_uploaders,"
        " (SELECT group_concat(DISTINCT COALESCE(d.name, a.name, '?')) FROM aircraft a"
        " LEFT JOIN drones d ON d.id = a.drone_id WHERE a.log_id = l.id) AS aircraft_names,"
        " (SELECT SUM(a.num_flights) FROM aircraft a WHERE a.log_id = l.id) AS num_flights,"
        " (SELECT SUM(a.total_flight_time_s) FROM aircraft a WHERE a.log_id = l.id) AS flight_time_s"
        " FROM logs l LEFT JOIN projects p ON p.id = l.project_id WHERE " + where +
        " ORDER BY l.id DESC LIMIT ? OFFSET ?",
        (*params, limit, row_offset)).fetchall()
    logs = [{**web.app_py.log_dict(r), "row_type": "log", "can_delete": web.app_py.can_delete_log(con, r),
             "can_edit_date": web.app_py.can_edit_log_date(con, r),
             "can_reparse": web.app_py.can_reparse_log(con, r)} for r in rows]
    for log in logs:
        log["kept_until"] = retention.while_kept(log_kept_until(con, log["id"])) if log["can_delete"] else None
    if page is not None:
        by_id = {r["id"]: r for r in logs}
        logs = [by_id[r["id"]] if r["row_type"] == "log" else receipts[r["id"]] for r in page]
    return jsonify(logs=logs, total=total, limit=limit, offset=offset)


@routes.get("/api/logs/<int:log_id>")
def get_log(log_id):
    con = web.conn()
    row = web.app_py.visible_log(con, log_id)
    out = web.app_py.log_dict(row)
    out["can_delete"] = web.app_py.can_delete_log(con, row)
    out["kept_until"] = retention.while_kept(log_kept_until(con, log_id)) if out["can_delete"] else None
    out["can_edit_date"] = web.app_py.can_set_log_date(con, row)
    out["can_reparse"] = web.app_py.can_reparse_log(con, row)
    found = (date_suggestions(con) if out["can_edit_date"] and (not out["date_ok"] or row["date_estimated"])
             and not row["date_override"] else {})
    out["date_suggestion"] = found.get(log_id)
    if out["date_suggestion"]:
        out["date_suggestion"] = dict(out["date_suggestion"], folder_count=len(folder_suggestions(con, row, found))
                                     if log_folder(row["name"]) else 1)
    out["date_override_by_name"] = (con.execute("SELECT COALESCE(display_name, username) FROM users WHERE id=?",
                                                (row["date_override_by"],)).fetchone() or [None])[0]
    out["uploaded_by_name"] = (con.execute("SELECT COALESCE(display_name, username) FROM users WHERE id=?",
                                           (row["uploaded_by"],)).fetchone() or [None])[0]
    out["co_uploaders"] = [dict(r) for r in con.execute(
        "SELECT COALESCE(u.display_name, u.username) AS name, x.uploaded_at FROM log_uploaders x"
        " JOIN users u ON u.id=x.user_id WHERE x.log_id=? ORDER BY x.uploaded_at", (log_id,))]
    days = web.app_py.clock_shift_days(row["start_utc"], row["date_override"])
    out["project_name"] = con.execute("SELECT name FROM projects WHERE id=?", (row["project_id"],)).fetchone()
    out["project_name"] = out["project_name"]["name"] if out["project_name"] else None
    resolve = web.app_py.person_resolver(con)
    out["aircraft"] = []
    for a in con.execute("SELECT * FROM aircraft WHERE log_id=? ORDER BY ac_id", (log_id,)):
        ad = {k: a[k] for k in a.keys() if k not in ("config_gz", "info_messages_gz")}
        ad["info_messages"] = db.info_messages(a)
        ad["uploaded_by"] = row["uploaded_by"]
        if a["drone_id"]:
            dn = con.execute("SELECT name, unique_id FROM drones WHERE id=?", (a["drone_id"],)).fetchone()
            ad["drone_name"] = dn["name"] if dn else None
            ad["drone_uid"] = dn["unique_id"] if dn else None
        else:
            ad["drone_name"] = None
            ad["drone_uid"] = None
        web.app_py.add_people([ad], resolve)
        ad["preflight_checks"] = json.loads(ad["preflight_checks"]) if ad["preflight_checks"] else []
        ad["simulation"] = json.loads(a["simulation"]) if a["simulation"] is not None else None
        ad["autopilot_versions"], ad["autopilot_versions_from_gcs"] = web.app_py.with_gcs_autopilot_fallback(
            json.loads(ad["autopilot_versions"]) if ad["autopilot_versions"] else [], row["log_path"])
        if days:
            ad["first_utc"] = web.app_py.shift_iso(ad.get("first_utc"), days)
            ad["last_utc"] = web.app_py.shift_iso(ad.get("last_utc"), days)
        flights = []
        for f in con.execute("SELECT * FROM flights WHERE aircraft_id=? ORDER BY idx", (a["id"],)):
            fd = {k: f[k] for k in f.keys() if k not in ("path_idx", "takeoff_json", "landing_json")}
            fd["takeoff"] = json.loads(f["takeoff_json"] or "null")
            fd["landing"] = json.loads(f["landing_json"] or "null")
            web.app_py.endpoint_location_fallback(fd)
            if days:
                fd["takeoff_utc"] = web.app_py.shift_iso(fd.get("takeoff_utc"), days)
                fd["landing_utc"] = web.app_py.shift_iso(fd.get("landing_utc"), days)
                web.app_py.apply_clock_to_obj(fd["takeoff"], days)
                web.app_py.apply_clock_to_obj(fd["landing"], days)
            pid = f["project_id"]
            pn = con.execute("SELECT name FROM projects WHERE id=?", (pid,)).fetchone() if pid else None
            fd["project_name"] = pn["name"] if pn else None
            flights.append(fd)
        ad["flights"] = flights
        ad["setting_changes"] = [dict(c) for c in con.execute(
            "SELECT time_s, utc, previous_report_s, idx, var, from_value, to_value, in_flight"
            " FROM setting_changes WHERE aircraft_id=? ORDER BY time_s", (a["id"],))]
        if days:
            web.app_py.apply_clock_to_obj(ad["setting_changes"], days)
        flights_page.name_setting_values(ad["setting_changes"], (db.unpack(a["config_gz"]) or {}).get("settings"))
        out["aircraft"].append(ad)
    return jsonify(out)


@routes.get("/api/aircraft/<int:ac_pk>/config")
def get_config(ac_pk):
    where, params = web.app_py.own_clause("l.")
    row = web.conn().execute("SELECT a.config_gz FROM aircraft a JOIN logs l ON l.id = a.log_id"
                         f" WHERE a.id=? AND {where}", (ac_pk, *params)).fetchone()
    if row is None:
        abort(404)
    return jsonify(db.unpack(row["config_gz"]))


MATLAB_SCOPES = ("flight", "flights", "log")


@routes.post("/api/logs/<int:log_id>/matlab")
def request_matlab_export(log_id):
    """Export a log: one flight, its flights or the whole log (``scope`` flight, flights or log; a log without
    flights only has the whole log). ``{"check": true}`` (or form/query ``check=1``) only reports the job id and
    status, as for flights, so MATLAB's pprz_fetch('log', n) and ml.fetch(log=n) keep a local copy until it would
    change."""
    matlab_export = web.app_py.matlab_module()
    con = web.conn()
    row = web.app_py.visible_log(con, log_id, web.app_py.MATLAB_LOG_COLUMNS)
    body = request.get_json(silent=True) or {}
    scope = body.get("scope")
    if scope not in MATLAB_SCOPES:
        return jsonify(error="scope must be flight, flights or log"), 400
    if problem := web.app_py.matlab_unsupported(row):
        return jsonify(error=problem), 409
    flights = all_flights = web.app_py.matlab_flights(con, log_id)
    if scope == "flight":
        flights = [f for f in flights if f["id"] == body.get("flight_id")]
        if not flights:
            return jsonify(error="That flight is not part of this log."), 404
    elif scope == "flights":
        flights = [f for f in flights if f["verdict"] != "ground"]
        if not flights:
            return jsonify(error="This log has no detected flights to export."), 409
    check = body.get("check") is True or request.values.get("check") == "1"
    try:
        job = web.app_py.submit_log_export(matlab_export, con, row, scope, flights, all_flights, check=check)
    except matlab_export.ExportError as error:
        return jsonify(error=str(error)), 503
    return jsonify(dict(web.app_py.matlab_job_json(job), log_id=log_id)), 200 if check else 202


@routes.get("/api/logs/<int:log_id>/download/<kind>")
def download(log_id, kind):
    row = web.app_py.visible_log(web.conn(), log_id, "data_path, log_path")
    rel = row["data_path"] if kind == "data" else row["log_path"] if kind == "log" else None
    if not rel:
        abort(404)
    if not rel.endswith(".gz"):
        return jsonify(error="Uncompressed legacy storage is unsupported; delete and re-upload this test log."), 409
    headers = {"Content-Disposition": f'attachment; filename="{web.app_py.safe_filename(Path(rel).name[:-3])}"',
               "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"}
    response = storage.send_stored(web.STORAGE_DIR / rel, True, "application/octet-stream")
    response.headers.update(headers)
    return response


@routes.get("/api/logs/<int:log_id>/download")
def download_both(log_id):
    """Zip with the .data and .log file of a log."""
    row = web.app_py.visible_log(web.conn(), log_id, "name, data_path, log_path")
    if any(not rel.endswith(".gz") for rel in (row["data_path"], row["log_path"]) if rel):
        return jsonify(error="Uncompressed legacy storage is unsupported; delete and re-upload this test log."), 409
    files = [(posixpath.basename(rel)[:-3], web.STORAGE_DIR / rel, True, 1)
             for rel in (row["data_path"], row["log_path"]) if rel]
    if len(files) == 1:
        return download(log_id, "data")
    stem = posixpath.splitext(posixpath.basename(row["name"]))[0]
    headers = {"Content-Disposition": f'attachment; filename="{web.app_py.safe_filename(stem)}.zip"'}
    return Response(stream_with_context(web.app_py.zip_stream(files)), mimetype="application/zip", headers=headers)


# ---------------------------------------------------------------------------------------------------------------------
# Maintenance
# ---------------------------------------------------------------------------------------------------------------------
@routes.post("/api/logs/<int:log_id>/reparse")
def reparse(log_id):
    """Parse a log again: who may edit it or one of its flights, and its uploaders."""
    con = web.conn()
    if not web.app_py.can_reparse_log(con, web.app_py.visible_log(con, log_id)):
        return jsonify(error="Only who may edit this log or uploaded it can re-parse it."), 403

    def queue_one():
        n = con.execute("UPDATE logs SET status='queued' WHERE id=? AND status IN ('done','error')", (log_id,)).rowcount
        con.commit()
        return n

    if db.retry_locked(queue_one, con):
        web.app_py.jobs.put(log_id)
        return jsonify(queued=[log_id])
    return jsonify(queued=[])


@routes.post("/api/reparse-unknown-dates")
def reparse_unknown_dates():
    """Retry completed logs whose effective calendar date is still unknown."""
    web.admin_required()
    con = web.conn()
    where, params = web.app_py.list_clause()

    def queue_unknown():
        ids = []
        for row in con.execute(
                f"SELECT id, start_utc FROM logs WHERE {where} AND status='done'"
                " AND (date_override IS NULL OR date_override='')", params).fetchall():
            if web.app_py.clock_implausible(row["start_utc"]):
                changed = con.execute(
                    "UPDATE logs SET status='queued' WHERE id=? AND status='done'", (row["id"],)).rowcount
                if changed:
                    ids.append(row["id"])
        con.commit()
        return ids

    ids = db.retry_locked(queue_unknown, con)
    for log_id in ids:
        web.app_py.jobs.put(log_id)
    return jsonify(queued=ids)


_firmware_retry = threading.Lock()  # one round at a time
_firmware_progress = {"running": False, "failed": False, "done": 0, "total": 0, "found": 0,
                      "unanswered": 0, "waiting": False}  # of the last round


@routes.get("/api/retry-firmware-commits")
def firmware_commits_progress():
    """How far the current round is, or how the last one since the start of the server ended."""
    web.admin_required()
    return jsonify(_firmware_progress)


@routes.post("/api/retry-firmware-commits")
def retry_firmware_commits():
    """Look up the firmware commits not found before again, in the background and without re-parsing."""
    web.admin_required()
    con = web.conn()
    where, params = web.app_py.list_clause()
    rows = con.execute(f"SELECT id, timing FROM logs WHERE {where} AND status='done'"
                       " AND timing LIKE '%\"revision\"%'"
                       " ORDER BY COALESCE(date_override, start_utc) DESC, id DESC", params).fetchall()
    ids = [row["id"] for row in rows if firmware.unresolved(json.loads(row["timing"]))]
    if not ids:
        return jsonify(logs=0)
    if not _firmware_retry.acquire(blocking=False):
        return jsonify(error="The firmware commits are already being looked up."), 409
    logger = current_app.logger
    _firmware_progress.update(running=True, failed=False, done=0, total=len(ids), found=0, unanswered=0,
                              waiting=False)

    def progress(done, found, unanswered):
        _firmware_progress.update(done=done, found=found, unanswered=unanswered)

    def waiting(is_waiting):
        _firmware_progress["waiting"] = is_waiting

    def run():
        try:
            background = web.app_py.conn()
            firmware.forget_misses(background)
            found = firmware.retry_stored(background, ids, progress, waiting, **web.app_py.firmware_lookup())
            logger.info("firmware commits found for %d of %d logs", found, len(ids))
        except Exception:  # noqa: BLE001
            logger.exception("retry of the firmware commits")
            _firmware_progress["failed"] = True
        finally:
            _firmware_progress.update(running=False, waiting=False)
            _firmware_retry.release()

    threading.Thread(target=run, daemon=True, name="firmware-commits").start()
    return jsonify(logs=len(ids))


@routes.post("/api/reparse-outdated")
def reparse_outdated():
    """Queue every log parsed by another parser version than the installed one, and failed ones."""
    web.admin_required()
    version = web.app_py.parser_version()
    current_app.config["PARSER_VERSION"] = version
    con = web.conn()
    where, params = web.app_py.list_clause()
    od_sql, od_params = outdated_sql()
    ids = [r["id"] for r in con.execute(
        f"SELECT id FROM logs WHERE {where} AND (status='error' OR (status='done' AND {od_sql}))",
        (*params, *od_params))]

    def queue_all():
        for i in ids:
            con.execute("UPDATE logs SET status='queued' WHERE id=?", (i,))
        con.commit()

    db.retry_locked(queue_all, con)
    for i in ids:
        web.app_py.jobs.put(i)
    return jsonify(queued=ids, parser_version=version)


@routes.delete("/api/logs/<int:log_id>")
def delete_log(log_id):
    con = web.conn()
    row = web.app_py.visible_log(con, log_id, "sha256, status, project_id, uploaded_by")
    if not web.app_py.can_delete_log(con, row):
        return jsonify(error="you cannot delete logs in this project"), 403
    if row["status"] == "parsing":
        return jsonify(error="log is being parsed"), 409
    with db.write_lock:
        with con:
            con.execute("BEGIN IMMEDIATE")
            current = web.app_py.visible_log(con, log_id)
            if not web.app_py.can_delete_log(con, current):
                return jsonify(error="you cannot delete logs in this project"), 403
            if current["status"] == "parsing":
                return jsonify(error="log is being parsed"), 409
            try:  # flight records are kept for RETENTION_YEARS (retention.py)
                reason = retention.check_delete(log_kept_until(con, log_id), g.user, request.get_json(silent=True))
            except retention.RetentionError as exc:
                return jsonify(error=str(exc), kept_until=exc.kept_until), exc.status
            if reason:
                retention.record_deletion(con, "log", log_id, current["name"], deleted_log_snapshot(con, log_id),
                                          reason, g.user, web.now())
            con.execute("DELETE FROM logs WHERE id=?", (log_id,))
        attachments.prune(con, web.STORAGE_DIR)
    shutil.rmtree(web.STORAGE_DIR / row["sha256"][:2] / row["sha256"], ignore_errors=True)
    message_series.reader().drop(row["sha256"])
    with contextlib.suppress(OSError):
        (web.STORAGE_DIR / row["sha256"][:2]).rmdir()  # only when empty
    return jsonify(deleted=log_id)
