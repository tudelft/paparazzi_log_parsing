"""Downloads: ZIP downloads of selected logs, flights and attachments, MATLAB bulk exports and the upload script.

app.py adds the routes (web.Routes).
"""
import collections
import csv
import hashlib
import io
import json
import posixpath
import re

from flask import Response, abort, current_app, g, jsonify, request, send_file, send_from_directory, stream_with_context

from logbook import historical
from core import local_cache
from core import storage
import web

routes = web.Routes()


@routes.get("/download/upload_logs.py")
def download_upload_script():
    return send_from_directory(web.HERE, "upload_logs.py", as_attachment=True, mimetype="text/x-python")


MATLAB_BULK_MAX_LOGS = 200


@routes.post("/api/matlab-bulk")
def request_matlab_bulk():
    """A .zip with one .mat per log for logbook entries selected in the browser. ``entries`` lists, per logbook
    entry, the flight ids of its recordings; the SD recording is exported when there is one, else the GCS one.
    Each log is an ordinary export (reused when the same flights were exported before)."""
    web.session_required()
    matlab_export = web.app_py.matlab_module()
    entries = (request.get_json(silent=True) or {}).get("entries")
    if not isinstance(entries, list) or not entries or not all(
            isinstance(e, list) and all(isinstance(i, int) for i in e) for e in entries):
        return jsonify(error="entries must be a non-empty list of flight id lists"), 400
    ids = sorted({i for e in entries for i in e})
    if len(ids) > 20 * MATLAB_BULK_MAX_LOGS:
        return jsonify(error="Too many flights selected."), 400
    con = web.conn()
    where, params = web.app_py.own_clause("l.")
    found = {}
    for start in range(0, len(ids), 500):
        chunk = ids[start:start + 500]
        for r in con.execute(
                "SELECT f.id, l.id AS log_id, l.log_type FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                f" JOIN logs l ON l.id=a.log_id WHERE f.id IN ({','.join('?' * len(chunk))}) AND l.status='done'"
                f" AND f.takeoff_time_s IS NOT NULL AND {where}", (*chunk, *params)):
            found[r["id"]] = dict(r)
    picks, skipped, logs = [], 0, {}
    for entry in entries:
        options = [found[i] for i in entry if i in found]
        best = next((o for kind in ("onboard_sd", "gcs") for o in options if o["log_type"] == kind), None)
        if best is None:
            skipped += 1
            continue
        if best["log_id"] not in logs:
            row = con.execute(f"SELECT {web.app_py.MATLAB_LOG_COLUMNS} FROM logs WHERE id=?", (best["log_id"],)).fetchone()
            logs[best["log_id"]] = row if not web.app_py.matlab_unsupported(row) else None
        if logs[best["log_id"]] is None:
            skipped += 1
            continue
        picks.append(best)
    logs = {k: v for k, v in logs.items() if v is not None}
    if not picks:
        return jsonify(error="None of the selected flights has an SD or GCS log that can be exported."), 409
    if len(logs) > MATLAB_BULK_MAX_LOGS:
        return jsonify(error=f"The selection spans {len(logs)} logs; export at most {MATLAB_BULK_MAX_LOGS} at once."), 400
    chosen = {p["id"] for p in picks}
    parts, names = [], set()
    try:
        for log_id in sorted(logs, key=lambda i: (logs[i]["start_utc"] or "", i)):
            all_flights = web.app_py.matlab_flights(con, log_id)
            job = web.app_py.submit_log_export(matlab_export, con, logs[log_id], "flights",
                                    [f for f in all_flights if f["id"] in chosen], all_flights,
                                    limit=matlab_export.MAX_PENDING + MATLAB_BULK_MAX_LOGS)
            name = job["filename"]
            if name in names:  # two logs with the same file name
                name = f"{posixpath.splitext(name)[0]}_{log_id}.mat"
            names.add(name)
            parts.append([job["id"], name])
    except matlab_export.ExportError as error:
        return jsonify(error=str(error)), 503
    bundle_id = hashlib.sha256(json.dumps(["bundle", parts]).encode()).hexdigest()[:32]
    job = web.app_py.export_jobs().bundle(bundle_id, sorted(logs), web.app_py.safe_filename(f"logbook_{len(picks)}_flights.zip"), parts)
    return jsonify(dict(web.app_py.matlab_job_json(job), flights=len(picks), logs=len(logs), skipped=skipped)), 202


def visible_export(job_id):
    """The export job, after re-checking that the user may still see its log (404 otherwise)."""
    if not re.fullmatch(r"[0-9a-f]{32}", job_id):
        abort(404)
    job = web.app_py.export_jobs().status(job_id) or web.app_py.export_jobs().bundle_status(job_id)  # an export or a .zip of several
    if job is None:
        abort(404)
    log_ids = job["log_id"] if isinstance(job["log_id"], list) else [job["log_id"]]
    con = web.conn()
    for log_id in log_ids:
        web.app_py.visible_log(con, log_id, "id")
    return job


@routes.get("/api/matlab-exports/<job_id>")
def matlab_export_status(job_id):
    return jsonify(web.app_py.matlab_job_json(visible_export(job_id)))


@routes.get("/api/matlab-exports/<job_id>/download")
def matlab_export_download(job_id):
    job = visible_export(job_id)
    if job["status"] != "ready":
        return jsonify(error="The export is not ready yet."), 409
    if request.args.get("attachments") == "1":  # the .mat files with the attachments of ?logs=&flights=&records=
        _, files, links = download_selection(web.conn())
        unique = unique_names()
        parts = web.app_py.export_jobs().bundle_files(job_id) if job.get("bundle") else \
            [(web.app_py.export_jobs().path(job_id), job["filename"])]
        entries = [(unique(name), path, False, 0) for path, name in parts]
        try:
            entries += attachment_entries(files, links, unique)
        except UnavailableFile as error:
            return jsonify(error=str(error)), 503
        name = posixpath.splitext(job["filename"])[0] + "_attachments.zip"
        headers = {"Content-Disposition": f'attachment; filename="{web.app_py.safe_filename(name)}"',
                   "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}
        return Response(stream_with_context(web.app_py.zip_stream(entries)), mimetype="application/zip", headers=headers)
    if job.get("bundle"):
        from logbook import matlab_export
        files = web.app_py.export_jobs().bundle_files(job_id)
        headers = {"Content-Disposition": f'attachment; filename="{job["filename"]}"', "Cache-Control": "no-store",
                   "X-Content-Type-Options": "nosniff"}
        return Response(stream_with_context(matlab_export.zip_stream(files)), mimetype="application/zip",
                        headers=headers)
    return send_file(web.app_py.export_jobs().path(job_id), mimetype="application/octet-stream", as_attachment=True,
                     download_name=job["filename"], conditional=True, max_age=0)


DOWNLOAD_MAX_ITEMS = 1000  # logs + flights + paper records in one ZIP download


def download_ids(name):
    values = request.args.get(name, "")
    try:
        return sorted({int(v) for v in values.split(",") if v.strip()})
    except ValueError:
        abort(400)


def download_selection(con):
    """What a ZIP download of ?logs=..&flights=..&records=.. (comma-separated IDs) holds, checked like the single
    downloads (404 for anything the user may not see): the whole logs (those named and those of the flights) and the
    current attachments linked to them, to their visible flights (all of a named log, only the named flights of
    another log) and to the paper records."""
    logs, flights, records = download_ids("logs"), download_ids("flights"), download_ids("records")
    if not logs and not flights and not records or len(logs) + len(flights) + len(records) > DOWNLOAD_MAX_ITEMS:
        abort(400)
    where, params = web.app_py.flight_own_clause()
    flight_rows = []
    for flight_id in flights:
        row = con.execute("SELECT f.id, a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                          f" JOIN logs l ON l.id=a.log_id WHERE f.id=? AND {where}", (flight_id, *params)).fetchone()
        if row is None:
            abort(404)
        flight_rows.append(row)
    log_rows = [web.app_py.visible_log(con, log_id, "id, name, size_bytes, data_path, log_path")
                for log_id in sorted(set(logs) | {r["log_id"] for r in flight_rows})]
    for record_id in records:
        try:
            historical.visible(con, g.user, record_id)
        except historical.RecordError:
            abort(404)
    flight_ids = {r["id"] for r in flight_rows}
    for log_id in logs:  # every flight of a whole log, as far as the user may see it
        flight_ids |= {r["id"] for r in con.execute(
            "SELECT f.id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
            f" WHERE l.id=? AND {where}", (log_id, *params))}
    links = collections.defaultdict(list)  # attachment id -> the selected items it is linked to
    for column, kind, ids in (("log_id", "log", [r["id"] for r in log_rows]), ("flight_id", "flight", flight_ids),
                              ("record_id", "paper record", records)):
        ids = sorted(ids)
        for i in range(0, len(ids), 500):
            chunk = ids[i:i + 500]
            for row in con.execute(f"SELECT attachment_id, {column} AS target FROM attachment_links"
                                   f" WHERE superseded_by IS NULL AND {column} IN ({','.join('?' * len(chunk))})",
                                   chunk):
                links[row["attachment_id"]].append(f"{kind} {row['target']}")
    files = [con.execute("SELECT id, filename, description, category, path, compressed, size_bytes"
                         " FROM attachments WHERE id=?", (identity,)).fetchone() for identity in sorted(links)]
    return log_rows, [f for f in files if f is not None], links


class UnavailableFile(Exception):
    """A stored file that cannot be read just now (503)."""


def unique_names():
    """A function that returns a name not given before (case-insensitive), as "name (2).ext" when it was."""
    names = set()

    def unique(name):
        stem, ext = posixpath.splitext(name)
        n = 1
        while name.lower() in names:
            n += 1
            name = f"{stem} ({n}){ext}"
        names.add(name.lower())
        return name
    return unique


def attachment_entries(files, links, unique):
    """zip_stream entries for the attachments of download_selection: attachments/<file> and attachments.csv."""
    entries, index = [], io.StringIO()
    out = csv.writer(index)
    out.writerow(["file", "bytes", "category", "description", "linked to"])
    for f in files:
        name = unique("attachments/" + (f["filename"].replace("/", "_").replace("\\", "_").lstrip(".") or "file"))
        path = local_cache.file_path(f["path"], web.STORAGE_DIR, copy=False)
        if problem := storage.stored_file_problem(path):
            current_app.logger.error("Missing attachment %s (%s): %s", f["id"], path, problem)
            raise UnavailableFile(f"{f['filename']}: {storage.UNAVAILABLE}")
        entries.append((name, path, bool(f["compressed"]), 0))
        out.writerow([name[len("attachments/"):], f["size_bytes"], f["category"] or "", f["description"],
                      "; ".join(links[f["id"]])])
    entries.append((unique("attachments/attachments.csv"), index.getvalue().encode(), False, 6))
    return entries


@routes.get("/api/downloads")
def download_size():
    """Sizes of a ZIP download (see download_selection), for its buttons."""
    log_rows, files, _ = download_selection(web.conn())
    return jsonify(logs=len(log_rows), log_bytes=sum(r["size_bytes"] or 0 for r in log_rows),
                   attachments=len(files), attachment_bytes=sum(f["size_bytes"] for f in files))


@routes.get("/api/downloads/zip")
def download_zip():
    """One ZIP with whole logs, and with ?attachments=1 also their attachments in attachments/ (with an index,
    attachments.csv), streamed from storage. One log keeps its files at the top, several get a folder each."""
    con = web.conn()
    log_rows, files, links = download_selection(con)
    if any(not rel.endswith(".gz") for r in log_rows for rel in (r["data_path"], r["log_path"]) if rel):
        return jsonify(error="Uncompressed legacy storage is unsupported; delete and re-upload this test log."), 409
    entries, unique = [], unique_names()
    for r in log_rows:
        stem = web.app_py.safe_filename(posixpath.splitext(posixpath.basename(r["name"]))[0])
        folder = "" if len(log_rows) == 1 else f"{r['id']}_{stem}/"
        entries += [(unique(folder + posixpath.basename(rel)[:-3]), web.STORAGE_DIR / rel, True, 1)
                    for rel in (r["data_path"], r["log_path"]) if rel]
    if request.args.get("attachments") == "1" and files:
        try:
            entries += attachment_entries(files, links, unique)
        except UnavailableFile as error:
            return jsonify(error=str(error)), 503
    if len(log_rows) == 1:
        stem = web.app_py.safe_filename(posixpath.splitext(posixpath.basename(log_rows[0]["name"]))[0])
    else:
        stem = f"logs-{len(log_rows)}" if log_rows else "attachments"
    headers = {"Content-Disposition": f'attachment; filename="{stem}.zip"', "Cache-Control": "private, no-store",
               "X-Content-Type-Options": "nosniff"}
    return Response(stream_with_context(web.app_py.zip_stream(entries)), mimetype="application/zip", headers=headers)
