"""Web interface to upload flight logs (Paparazzi pairs, PX4 .ulg, ArduPilot, MAVLink tlog, Betaflight/INDIFlight Blackbox, zips).

Uploaded logs are kept on disk, hashed (sha256 of the main log file) and parsed into a SQLite
database. Paparazzi .data files go through the C++ parser; PX4/ArduPilot/tlog files go through
the Python mav parser. A log with a known hash is never stored or parsed twice. The version of
the parser that produced the stored result is recorded so outdated results can be re-parsed later.
"""
import bisect
import collections
import contextlib
import copy
import csv
import errno
import hashlib
import difflib
import functools
import gzip
import io
import json
import math
import os
import posixpath
import queue
import re
import secrets
import sys
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode, urlsplit
from pathlib import Path

from flask import Flask, Response, abort, g, jsonify, make_response, redirect, request, session
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import generate_password_hash

if __name__ == "__main__" and sys.argv[1:2] == ["check-config"]:
    from core import config
    sys.exit(1 if config.check() else 0)

from core import db
from logbook import gps_quality
from logbook import attachments
from logbook import chunked
from core import branding
from logbook import historical
from logbook import links
from logbook import media
from logbook import date_suggest
from catalogs import operators
from catalogs import categories, choices
from accounts import profiles
from accounts import welcome
from core import storage
from core import local_cache
from core import config
from training import qualifications
from training import training
from core import audit
from logbook import tags
from documents import documents
from documents import safety
from fleet import uas_zones
from core import scopes
from core import mail
from logbook import mav_parse
from logbook import firmware
from logbook import parser_process
import modules
import web
from accounts import accounts
from accounts import admin
from catalogs import catalogs
from logbook import downloads
from logbook import flight_plots, message_series
from fleet import aircraft_documents
from fleet import configuration
from fleet import named_configurations
from fleet import servo_units
from fleet import software
from fleet import fleet
from fleet import technical_log
from logbook import flights
from logbook import home
from logbook import incomplete
from logbook import missing_info
from logbook import unregistered
from logbook import logbook
from logbook import logs
from logbook import overview
from logbook import pages
from accounts import people
from fleet import places
from catalogs import projects
from logbook import records
from logbook import world
from accounts.accounts import SSO_CHECKED, note_use, session_user, user_for_key, view_as_target
from web import admin_required, session_required
from core.config import env, env_bool, env_float, env_int, env_path, parse_categories

HERE = Path(__file__).resolve().parent
DATA_DIR = env_path("WEB_DATA")
STORAGE_DIR = config.log_dir()
STAGE_DIR = STORAGE_DIR / ".incoming"  # legacy queued uploads remain readable after upgrading
LOCAL_STAGE_DIR = DATA_DIR / "incoming"
CACHE_DIR = DATA_DIR / "cache"  # local copies of flight paths and recent attachments (local_cache.py)


def configure_cache():
    return local_cache.configure(STORAGE_DIR, CACHE_DIR, env_float("CACHE_GB") * 1e9, env_int("CACHE_DAYS"),
                                 min_free=env_int("LOCAL_MIN_FREE_BYTES"),
                                 prefill_max=env_float("CACHE_PREFILL_MAX_GB") * 1e9)


configure_cache()
TMP_DIR = DATA_DIR / "tmp"
DB_PATH = str(DATA_DIR / "logs.db")
FASTREADER = str(env_path("FASTREADER"))
BLACKBOX_DECODE = str(env_path("BLACKBOX_DECODE"))
PATH_RATE = env_float("PATH_RATE")
# Parser binaries run in parallel; SQLite writes are still one-at-a-time (db.write_lock).
WORKERS = env_int("WORKERS")
MAX_PARSE_STARTS = 3
INGEST_WORKERS = env_int("INGEST_WORKERS")

PAGES_DIR = HERE / "static"
# Pages are served by explicit routes so nothing is reachable without logging in (except the login page)
app = Flask(__name__, static_folder=None)


def detect_webui_version():
    """Snapshot this checkout at process startup, not after a later git pull."""
    unknown = dict(commit=None, modified=None, tag=None, commits_since_tag=None)
    if not (HERE.parent / ".git").exists():
        app.logger.warning("Web UI revision unavailable: deployment has no Git metadata")
        return unknown
    # The installer owns the code as root while the server runs as logdb.
    git = ["git", "-c", f"safe.directory={HERE.parent}"]
    try:
        revision = subprocess.run(
            [*git, "rev-parse", "--verify", "HEAD"], cwd=HERE.parent,
            capture_output=True, text=True, timeout=5, check=True).stdout.strip()
        if not re.fullmatch(r"[0-9a-f]{40,64}", revision):
            app.logger.warning("Web UI revision unavailable: invalid Git revision")
            return unknown
        changes = subprocess.run(
            [*git, "diff", "--quiet", "HEAD", "--"], cwd=HERE.parent,
            capture_output=True, timeout=5)
        if changes.returncode not in (0, 1):
            app.logger.warning("Web UI revision unavailable: Git change check failed")
            return unknown
        description = subprocess.run(
            [*git, "describe", "--tags", "--long", "--always", "--match", "webui-v[0-9]*", revision],
            cwd=HERE.parent, capture_output=True, text=True, timeout=5, check=True).stdout.strip()
        release = re.fullmatch(r"(webui-v[0-9]+\.[0-9]+\.[0-9]+)-([0-9]+)-g[0-9a-f]+", description)
        if release is None and not re.fullmatch(r"[0-9a-f]+", description):
            app.logger.warning("Web UI release tag unavailable: unexpected Git description")
        return dict(commit=revision, modified=changes.returncode == 1,
                    tag=release[1] if release else None,
                    commits_since_tag=int(release[2]) if release else None)
    except (OSError, subprocess.SubprocessError) as exc:
        app.logger.warning("Web UI revision unavailable: %s", exc)
        return unknown


WEBUI_VERSION = detect_webui_version()

if env_int("PROXIES"):
    n = env_int("PROXIES")
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=n, x_proto=n, x_host=n)


def load_secret_key():
    """Session signing key, generated once and kept in the data directory."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    key_file = DATA_DIR / "secret_key"
    if not key_file.exists():
        fd = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(secrets.token_hex(32))
    return key_file.read_text().strip()


app.secret_key = env("SECRET_KEY") or load_secret_key()
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=env_bool("COOKIE_SECURE"),  # set to 1 when served over https
    PERMANENT_SESSION_LIFETIME=env_int("SESSION_HOURS") * 3600,
    MAX_CONTENT_LENGTH=None,
)
app.session_interface = web.SessionInterface()  # files browsers keep get no session cookie (see there)
jobs: "queue.Queue[int]" = queue.Queue()
ingest_jobs: "queue.Queue[int]" = queue.Queue()
HAVE_PATH_GZ = False  # older databases kept each flight path on the flight row


now = db.utc_now


def conn():
    return db.connect(DB_PATH)


_file_conn = conn
web.init(lambda: conn(), DATA_DIR, STORAGE_DIR, DB_PATH, globals())  # late binding: tests replace conn


def parser_version():
    """Version reported by the installed parser binary (None if it is missing)."""
    try:
        return subprocess.run([FASTREADER, "--version"], capture_output=True, text=True, timeout=10).stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        return None


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(8 << 20):
            h.update(chunk)
    return h.hexdigest()


def clean_relpath(name):
    """Upload path without drive, leading slashes or '..' parts."""
    parts = [p for p in name.replace("\\", "/").split("/") if p not in ("", ".", "..")]
    return "/".join(parts)


def write_atomic(path, data):
    """Write a file so readers (and backups of a network share) never see it half-written."""
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


@functools.lru_cache(maxsize=32)
def load_paths(paths_file):
    """All flight paths of one log. File names change on every parse, so the cache never goes stale."""
    try:
        return db.unpack(local_cache.read_paths(paths_file, STORAGE_DIR)) or []
    except FileNotFoundError:
        return []


def flight_path(paths_file, idx, days=0, path_gz=None):
    """One flight's path, with its times shifted by `days` (a copy, so the cached paths stay unchanged)."""
    path = []
    if paths_file:
        paths = load_paths(paths_file)
        if idx is not None and 0 <= idx < len(paths):
            path = paths[idx]
    if not path and path_gz:
        path = db.unpack(path_gz) or []
    return apply_clock_to_obj(copy.deepcopy(path), days) if days else path


def origin_places(con, *keep):
    """The locations this person may choose as a track origin (Edit flight, Edit project): administrators every one,
    others only those they may see on the Locations page (where a flight they can see took off or landed, as in
    list_places), plus `keep` (the current values, so they stay shown). [{id, name, indoor}]"""
    rows = [dict(r) for r in con.execute("SELECT id, name, indoor FROM places ORDER BY name COLLATE NOCASE")]
    if g.user["is_admin"]:
        return rows
    seen = {k for k in keep if k is not None}
    for f in logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"), copy=False):
        seen.update({f.get("takeoff_place_id"), f.get("landing_place_id")} - {None})
    return [r for r in rows if r["id"] in seen]


# ---------------------------------------------------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------------------------------------------------
def parse_log(log_id):
    con = conn()
    row = con.execute("SELECT * FROM logs WHERE id=?", (log_id,)).fetchone()
    if row is None:
        return

    def mark_parsing():
        con.execute("UPDATE logs SET status='parsing', error=NULL, parse_starts=parse_starts+1 WHERE id=?", (log_id,))
        con.commit()

    db.retry_locked(mark_parsing, con)
    new_paths = None
    unpacked = None
    try:
        TMP_DIR.mkdir(parents=True, exist_ok=True)
        t0 = time.time()
        unpacked = tempfile.TemporaryDirectory(dir=TMP_DIR, prefix="parse-")
        for rel in (row["data_path"], row["log_path"]):
            if rel:
                if not rel.endswith(".gz"):
                    raise RuntimeError("Uncompressed legacy log storage is unsupported; delete and re-upload this test log.")
                with gzip.open(STORAGE_DIR / rel, "rb") as src:
                    storage.copy_local(src, Path(unpacked.name) / Path(rel).name[:-3],
                                       env_int("LOCAL_MIN_FREE_BYTES"))
        data_path = Path(unpacked.name) / Path(row["data_path"]).name[:-3]
        kind = mav_parse.sniff(data_path)
        if kind:
            cmd = parser_process.python_command(data_path.resolve(), sha256=row["sha256"], path_rate=PATH_RATE,
                                                log_type=kind, blackbox_decode=BLACKBOX_DECODE)
        else:
            cmd = [FASTREADER, "-r", str(PATH_RATE), "--sha256", row["sha256"], str(data_path.resolve())]
        doc = parser_process.read_document(cmd, TMP_DIR, timeout_s=env_int("PARSE_TIMEOUT_S"),
                                           memory_bytes=env_int("PARSE_MEMORY_MB") * 1024 * 1024)
        firmware.enrich(doc, con, **firmware_lookup())
        seconds = time.time() - t0
        paths_rel = str(Path(row["data_path"]).parent / f"paths-{uuid.uuid4().hex[:12]}.json.gz")
        packed = db.pack(db.flight_paths(doc))
        write_atomic(STORAGE_DIR / paths_rel, packed)
        new_paths = STORAGE_DIR / paths_rel
        local_cache.put_paths(paths_rel, packed)
        old_paths = None

        def save():
            nonlocal old_paths
            with db.write_lock:
                con.execute("BEGIN IMMEDIATE")
                old_paths = con.execute("SELECT paths_file FROM logs WHERE id=?", (log_id,)).fetchone()[0]
                kept = snapshot_flight_edits(con, log_id)
                kept_files = attachments.snapshot(con, log_id)
                kept_entries = technical_log.snapshot(con, log_id)
                db.store_parsed(con, log_id, doc, paths_rel)
                mark_default_names_shared(con, log_id)  # "ArduPilot-1" never links by name
                link_log_aircraft(con, log_id)
                assign_log_flights(con, log_id, kept)
                assign_paired_logs(con, log_id)
                attachments.restore(con, log_id, kept_files)
                technical_log.restore(con, log_id, kept_entries)
                con.execute("UPDATE logs SET status='done', error=NULL, parse_starts=0, parsed_at=?,"
                            " parse_seconds=? WHERE id=?",
                            (now(), round(seconds, 3), log_id))
                date_from_name(con, log_id)
                links.auto_link(con, now())
                con.commit()

        db.retry_locked(save, con)
        new_paths = None
        if old_paths and old_paths != paths_rel:
            (STORAGE_DIR / old_paths).unlink(missing_ok=True)
            local_cache.drop_paths(old_paths)
        if row["parsed_at"] is None:  # a new log; parsing old ones again does not read them all
            flight_plots.prepare(con, log_id)
    except Exception as e:  # noqa: BLE001 - any failure is reported on the log row
        try:
            con.rollback()
        except sqlite3.Error:
            pass
        if new_paths is not None:
            new_paths.unlink(missing_ok=True)
            local_cache.drop_paths(paths_rel)

        msg = str(e)

        def mark_error():
            con.execute("UPDATE logs SET status='error', error=?, parse_starts=0 WHERE id=?", (msg[:2000], log_id))
            name = (con.execute("SELECT name FROM logs WHERE id=?", (log_id,)).fetchone() or ["?"])[0]
            mail.notify_admins(con, f"Log {log_id} failed to parse", f"{name} could not be parsed:\n{msg[:500]}",
                               f"/logs#log{log_id}", key=f"parse-error:{log_id}:{hashlib.sha256(msg.encode()).hexdigest()[:12]}")
            con.commit()

        db.retry_locked(mark_error, con)
    finally:
        if unpacked is not None:
            unpacked.cleanup()


def firmware_lookup():
    """Where and how the firmware commits are looked up (the arguments of firmware.resolve)."""
    return dict(extra_repositories=env("FIRMWARE_GITHUB_REPOS"), token=env("FIRMWARE_GITHUB_TOKEN"),
                enabled=env_bool("FIRMWARE_GITHUB_ENABLED"), repository_tokens=module_repository_tokens)


def module_repository_tokens(repositories):
    """{repository: token} of the modules; a failing module only costs its private repositories."""
    try:
        return MODULES.extend("repository_tokens", repositories)
    except Exception:  # noqa: BLE001
        app.logger.exception("firmware lookup: tokens of the modules")
        return {}


def worker():
    while True:
        log_id = jobs.get()
        db.activity.what = f"parsing log {log_id}"
        try:
            parse_log(log_id)
        except Exception:  # noqa: BLE001 - the next logs still have to be parsed
            app.logger.exception("parsing log %s", log_id)
        finally:
            db.activity.what = None
            jobs.task_done()


def requeue_interrupted_logs(con):
    """At the start of the server: queue the logs it was still parsing when it stopped. One that was being parsed at
    MAX_PARSE_STARTS stops in a row gets an error instead, as it may be what stops the server."""
    con.execute("UPDATE logs SET status='error', parse_starts=0, error=? WHERE status='parsing' AND parse_starts>=?",
                (f"The server stopped {MAX_PARSE_STARTS} times while parsing this log. Parse it again to retry.",
                 MAX_PARSE_STARTS))
    con.execute("UPDATE logs SET status='queued' WHERE status='parsing'")


def version_tuple(text):
    return tuple(int(part) for part in re.findall(r"\d+", text or "")[:3])


def requeue_no_gps_logs(con):
    """Once, with parser 1.14.0 or newer installed: re-parse the logs sd2log named *_no_GPS. Older parsers took the
    time of the conversion in their .log header as the flight time; now they get no date, so the date suggestions
    (or a date set by hand) apply. Only these logs, not every log the version change marks outdated."""
    if version_tuple(parser_version()) < (1, 14, 0):
        return 0
    return db.run_once(con, "reparse_no_gps_logs", "UPDATE logs SET status='queued'"
                       " WHERE status='done' AND instr(name, '_no_GPS') > 0")


# Logs with a flight that anyone edited or that has a file or technical log entry
LOGS_WITH_EDITED_FLIGHTS = (
    "SELECT a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
    " WHERE f.hidden=1 OR f.project_source='manual' OR f.preflight_at IS NOT NULL"
    " OR COALESCE(f.comment, f.pic_user_id, f.pac_user_id, f.gcs_user_id, f.operator_id, f.category,"
    " f.authorisation_id, f.verdict_override, f.goal_override, f.preflight_by, f.preflight_special, f.tags,"
    " f.track_origin_place_id, f.configuration_id, f.configuration_parts) IS NOT NULL"
    " OR EXISTS (SELECT 1 FROM attachment_links t WHERE t.flight_id=f.id)"
    " OR EXISTS (SELECT 1 FROM technical_log t WHERE t.flight_id=f.id)")


def requeue_tlogs(con):
    """Once: re-parse the MAVLink .tlog files. The ground station's heartbeats used to count as the vehicle's, which
    split one flight into hundreds. Only these logs: a new mav-log version would also mark PX4 and ArduPilot logs.

    Their flights go first, so the new ones follow the highest number left (store_parsed never goes below a log's old
    numbers). A log keeps its flights when any of them was edited or has a file or technical log entry."""
    queued = db.run_once(con, "reparse_tlog_heartbeats", "UPDATE logs SET status='queued'"
                         " WHERE status='done' AND log_type='mavlink_tlog'")
    if queued:
        con.execute(
            "DELETE FROM flights WHERE aircraft_id IN (SELECT a.id FROM aircraft a JOIN logs l ON l.id=a.log_id"
            " WHERE l.status='queued' AND l.log_type='mavlink_tlog' AND l.id NOT IN ("
            + LOGS_WITH_EDITED_FLIGHTS + "))")
    return queued


def requeue_unarmed_tlogs(con):
    """Once: re-parse the .tlog files again, as a recording in which the vehicle was never armed used to be a flight.
    Not when a flight of the log was edited: that would be lost with the flight. The other flights keep their numbers."""
    return db.run_once(con, "reparse_tlog_never_armed", "UPDATE logs SET status='queued'"
                       " WHERE status='done' AND log_type='mavlink_tlog' AND id NOT IN (" + LOGS_WITH_EDITED_FLIGHTS + ")")


def migrate_modules(con):
    """The schema steps of the modules; tables they created get the logbook's triggers (db.init made them before)."""
    if MODULES.migrate(con, db.write_lock):
        with db.write_lock:
            db.logbook_version_triggers(con)
            con.commit()
    MODULES.call("check", con)  # a module may refuse the start


def clear_tmp():
    """Remove what a stopped process left in TMP_DIR (unpacked logs, parser output, compressions, exports). Only this
    one process uses it (one gunicorn worker), and it runs before the workers start, so nothing in it is in use."""
    removed = 0
    for entry in TMP_DIR.glob("*") if TMP_DIR.is_dir() else ():
        try:
            if entry.is_dir() and not entry.is_symlink():
                shutil.rmtree(entry)
            else:
                entry.unlink()
            removed += 1
        except OSError as exc:
            app.logger.warning("could not remove %s: %s", entry, exc)
    if removed:
        app.logger.warning("removed %d leftover temporary item(s) from %s", removed, TMP_DIR)
    return removed


def start_workers():
    global HAVE_PATH_GZ
    STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    clear_tmp()
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    STAGE_DIR.mkdir(parents=True, exist_ok=True)
    LOCAL_STAGE_DIR.mkdir(parents=True, exist_ok=True)
    db.init(DB_PATH)
    con = conn()
    migrate_modules(con)
    HAVE_PATH_GZ = "path_gz" in {r[1] for r in con.execute("PRAGMA table_info(flights)")}
    repair_data(con)
    requeue_interrupted_logs(con)
    con.execute("UPDATE ingest SET status='accepted' WHERE status='hashing'")
    con.commit()
    for r in con.execute("SELECT id FROM logs WHERE status='queued' ORDER BY id"):
        jobs.put(r["id"])
    for r in con.execute("SELECT id FROM ingest WHERE status='accepted' ORDER BY id"):
        ingest_jobs.put(r["id"])
    for _ in range(max(1, WORKERS)):
        threading.Thread(target=worker, daemon=True).start()
    mail.start(lambda: conn(), daily=[queue_preflight_reminders, incomplete.queue_reminders], rounds=[lambda con: MODULES.call("mail_round", con)])
    if configure_cache():  # STORAGE_DIR exists now
        local_cache.start(lambda: conn())
    threading.Thread(target=compress_old_messages, daemon=True, name="compress-messages").start()
    MODULES.call("start", lambda: conn())  # background work of modules (a booking provider's worker)
    threading.Thread(target=repair_attachments, daemon=True, name="repair-attachments").start()
    for _ in range(max(1, INGEST_WORKERS)):
        threading.Thread(target=ingest_worker, daemon=True).start()


def repair_data(con):
    """The corrections of stored data at each start. One that fails, for example on a damaged log, is skipped with its
    error in the service log: the server still starts, and tries it again at the next start."""
    steps = (
        (media.correct_end_times, "moved %s video time(s) from the end of the recording to its start"),
        (lambda con: media.fill_gcs_times(con, flights.local_zone()),
         "read the start of %s PprzGCS video(s) from their name"),
        (backfill_gps_positions, None),
        (seed_drone_projects_from_defaults, None),
        (lambda con: ", ".join(mark_default_names_shared(con)), "marked default autopilot name(s) as shared: %s"),
        (relink_unlinked_aircraft, None),
        (remove_file_name_aliases, "removed %s aircraft alias(es) that were only a log file name"),
        (assign_open_flights, None),
        (lambda con: links.auto_link(con, now()), None),
        (lambda con: attachments.merge_duplicates(con, STORAGE_DIR), "merged %s duplicate attachment(s)"),
        (servo_units.correct_saved_parts, "the moving parts of %s 3D model(s) had servo values, now pprz units"),
        (requeue_no_gps_logs, None),
        (requeue_tlogs, None),
        (requeue_unarmed_tlogs, None),
        (clear_failed_uploads, "removed the files of %s failed upload(s)"),
    )
    for step, message in steps:
        try:
            result = step(con)
            con.commit()
        except Exception:  # noqa: BLE001 - the server has to start
            con.rollback()
            app.logger.exception("a correction of stored data failed; it runs again at the next start")
            continue
        if result and message:
            app.logger.warning(message, result)


def repair_attachments():
    """Once after an update, in the background as it reads whole videos: see attachments.repair_versions."""
    try:
        if done := attachments.repair_versions(conn(), STORAGE_DIR):
            app.logger.warning("deleted %d cut-off attachment upload(s); restored %d earlier version(s)", *done)
    except Exception:
        app.logger.exception("repairing attachment versions failed; it runs again at the next start")


def compress_old_messages():
    """Once after an update: move older aircraft rows' text messages into the compressed column."""
    try:
        if n := db.compress_info_messages(DB_PATH):
            app.logger.warning("compressed the messages of %d aircraft; run VACUUM once to return the space", n)
    except Exception:
        app.logger.exception("compressing older messages failed; they stay readable uncompressed")
    try:
        if n := db.fill_config_names(DB_PATH):
            app.logger.warning("read the airframe and flight plan names of %d aircraft", n)
    except Exception:
        app.logger.exception("reading airframe and flight plan names failed; it runs again at the next start")


# ---------------------------------------------------------------------------------------------------------------------
# Upload
# ---------------------------------------------------------------------------------------------------------------------
def safe_filename(name):
    return "".join(c if c.isalnum() or c in "._-" else "_" for c in name) or "log"


def store_files(sha, name, data_src, log_src):
    """Compress a staged log into permanent storage, returning relative paths."""
    folder = Path(sha[:2]) / sha
    (STORAGE_DIR / folder).mkdir(parents=True, exist_ok=True)
    base = safe_filename(posixpath.basename(name))
    data_rel = str(folder / (base + ".gz"))
    log_rel = None
    storage.gzip_file(data_src, STORAGE_DIR / data_rel, work_dir=TMP_DIR,
                      minimum_free=env_int("LOCAL_MIN_FREE_BYTES"))
    if log_src:
        log_rel = str(folder / (posixpath.splitext(base)[0] + ".log.gz"))
        storage.gzip_file(log_src, STORAGE_DIR / log_rel, work_dir=TMP_DIR,
                          minimum_free=env_int("LOCAL_MIN_FREE_BYTES"))
    return data_rel, log_rel


def ingest_stage(rel):
    if Path(rel).parts[0] == "local":
        return LOCAL_STAGE_DIR / Path(rel).relative_to("local")
    return STAGE_DIR / rel


def drop_stage(stage):
    """Delete a staging directory and its parents in STAGE_DIR once they are empty."""
    shutil.rmtree(stage, ignore_errors=True)
    drop_empty(stage.parent)


def drop_empty(folder):
    """Delete a folder in a staging directory and its parents there, as far as they are empty."""
    while folder not in (STAGE_DIR, LOCAL_STAGE_DIR):
        try:
            folder.rmdir()
        except OSError:
            break
        folder = folder.parent


def drop_zip(stage, zip_path):
    """Delete an uploaded ZIP and what was unpacked from it, but not the logs in it that wait in `stage` already."""
    shutil.rmtree(stage / "unpacked", ignore_errors=True)
    try:
        zip_path.unlink(missing_ok=True)
    except OSError as exc:
        app.logger.warning("could not remove %s: %s", zip_path, exc)
    drop_empty(stage)


def insert_ingest(con, kind, name, stage_rel, data_name, log_name, size_bytes, user_id, reservation=None, tags=None):
    def go():
        with db.write_lock:
            con.execute("BEGIN IMMEDIATE")
            cur = con.execute(
                "INSERT INTO ingest (kind, name, stage_dir, data_name, log_name, size_bytes, status,"
                " uploaded_by, uploaded_at, tags) VALUES (?,?,?,?,?,?,'accepted',?,?,?)",
                (kind, name, stage_rel, data_name, log_name, size_bytes, user_id, now(), tags))
            if reservation:
                con.execute("UPDATE bulk_reservations SET ingest_id=?,uploading=0 WHERE token=?",
                            (cur.lastrowid, reservation))
            con.commit()
            return cur.lastrowid

    return db.retry_locked(go, con)


def set_ingest(con, ingest_id, **fields):
    cols = ", ".join(f"{k}=?" for k in fields)
    def go():
        with db.write_lock:
            con.execute("BEGIN IMMEDIATE")
            con.execute(f"UPDATE ingest SET {cols} WHERE id=?", (*fields.values(), ingest_id))
            if fields.get("log_id"):  # tags given with the upload go to the log and its flights (tags.py)
                row = con.execute("SELECT tags FROM ingest WHERE id=?", (ingest_id,)).fetchone()
                given = tags.ids_of(row["tags"] if row else None)
                if given:
                    log = con.execute("SELECT upload_tags FROM logs WHERE id=?", (fields["log_id"],)).fetchone()
                    if log is not None:
                        con.execute("UPDATE logs SET upload_tags=? WHERE id=?",
                                    (tags.dump(tags.ids_of(log["upload_tags"]) + given), fields["log_id"]))
                        for f in con.execute("SELECT f.id FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
                                             " WHERE a.log_id=?", (fields["log_id"],)).fetchall():
                            tags.change(con, "flights", f["id"], add=given)  # a log that was already there
            con.commit()

    db.retry_locked(go, con)


def ingest_worker():
    while True:
        ingest_id = ingest_jobs.get()
        db.activity.what = f"storing upload {ingest_id}"
        try:
            run_ingest(ingest_id)
        except Exception as e:  # noqa: BLE001 - any failure is recorded on the ingest row
            try:
                set_ingest(conn(), ingest_id, status="error", error=str(e)[:2000])
            except Exception:
                pass
        finally:
            ingest_jobs.task_done()


def run_ingest(ingest_id):
    con = conn()
    row = con.execute("SELECT * FROM ingest WHERE id=?", (ingest_id,)).fetchone()
    if row is None or row["status"] not in ("accepted", "hashing"):
        return
    set_ingest(con, ingest_id, status="hashing", error=None)
    if row["kind"] == "zip":
        explode_zip(con, row)
    else:
        try:
            ingest_pair(con, row)
        except Exception:
            drop_stage(ingest_stage(row["stage_dir"]))
            raise


def clear_failed_uploads(con):
    """Delete the files that failed uploads left behind. Returns how many uploads had any."""
    cleared = 0
    for row in con.execute("SELECT kind, stage_dir, data_name FROM ingest WHERE status='error'").fetchall():
        stage = ingest_stage(row["stage_dir"])
        zip_path = stage / row["data_name"]
        if row["kind"] == "zip" and (zip_path.exists() or (stage / "unpacked").exists()):
            drop_zip(stage, zip_path)
        elif row["kind"] != "zip" and stage.exists():
            drop_stage(stage)
        else:
            continue
        cleared += 1
    return cleared


def enqueue_staged_log(con, parent_stage, name, src, user_id, companion=None, tags=None):
    """Move a staged log (and optional Paparazzi .log twin) into its own ingest row."""
    pair_rel = str(Path(parent_stage) / uuid.uuid4().hex)
    pair_dir = ingest_stage(pair_rel)
    pair_dir.mkdir(parents=True, exist_ok=True)
    if companion:
        data_name, log_name = "log.data", "log.log"
        shutil.move(str(src), pair_dir / data_name)
        shutil.move(str(companion), pair_dir / log_name)
        kind = "pair"
    else:
        data_name, log_name = "log" + Path(name).suffix.lower(), None
        shutil.move(str(src), pair_dir / data_name)
        kind = "file"
    size = (pair_dir / data_name).stat().st_size
    try:
        iid = insert_ingest(con, kind, name, pair_rel, data_name, log_name, size, user_id, tags=tags)
    except Exception:
        drop_stage(pair_dir)
        raise
    ingest_jobs.put(iid)
    return iid, size


def explode_zip(con, row):
    """Unpack a zip in the background and enqueue Paparazzi pairs plus single-file logs."""
    stage = ingest_stage(row["stage_dir"])
    zip_path = stage / row["data_name"]
    try:
        queued = enqueue_zip(con, row, stage, zip_path)
    except zipfile.BadZipFile:
        set_ingest(con, row["id"], status="error", error="not a valid zip file")
        return
    finally:
        drop_zip(stage, zip_path)
    if queued == 0:
        set_ingest(con, row["id"], status="rejected", error="zip had no recognised log files")
        return
    set_ingest(con, row["id"], status="stored", error=None)


def enqueue_zip(con, row, stage, zip_path):
    """Unpack the ZIP into `stage` and queue the logs in it. Returns how many."""
    zf = zipfile.ZipFile(zip_path)
    unpacked = stage / "unpacked"
    unpacked.mkdir(parents=True, exist_ok=True)
    found = {}
    with zf:
        for info in zf.infolist():
            member = clean_relpath(info.filename)
            ext = posixpath.splitext(member)[1].lower()
            if info.is_dir() or ext not in {".data", ".log"} | mav_parse.MAV_SINGLE_EXTS:
                continue
            dest = unpacked / uuid.uuid4().hex
            with zf.open(info) as src, open(dest, "wb") as dst:
                storage.ensure_space(dest.parent, info.file_size, env_int("LOCAL_MIN_FREE_BYTES"))
                shutil.copyfileobj(src, dst, 8 << 20)
            d, base = posixpath.split(member)
            stem, _ = posixpath.splitext(base)
            found.setdefault((d, stem), {})[ext] = (posixpath.join(d, stem + ext) if d else stem + ext, str(dest))
    n = 0
    for (d, stem), parts in sorted(found.items()):
        if ".data" in parts and ".log" in parts:
            name = posixpath.join(d, stem + ".data") if d else stem + ".data"
            enqueue_staged_log(con, row["stage_dir"], name, parts[".data"][1], row["uploaded_by"],
                               companion=parts[".log"][1], tags=row["tags"])
            n += 1
            continue
        for ext in mav_parse.MAV_SINGLE_EXTS:
            if ext not in parts:
                continue
            enqueue_staged_log(con, row["stage_dir"], parts[ext][0], parts[ext][1], row["uploaded_by"], tags=row["tags"])
            n += 1
        if ".log" in parts and ".data" not in parts and mav_parse.sniff(parts[".log"][1]) is not None:
            enqueue_staged_log(con, row["stage_dir"], parts[".log"][0], parts[".log"][1], row["uploaded_by"], tags=row["tags"])
            n += 1
    return n


CO_UPLOADED = "already on the server, uploaded by someone else: added you as co-uploader"


def ingest_pair(con, row):
    """Hash a staged pair, skip duplicates, then queue parse."""
    stage = ingest_stage(row["stage_dir"])
    data_src = stage / row["data_name"]
    log_src = (stage / row["log_name"]) if row["log_name"] else None
    name = row["name"]
    if not data_src.is_file():
        set_ingest(con, row["id"], status="error", error="staged log file is missing")
        drop_stage(stage)
        return
    size = data_src.stat().st_size
    if size == 0:
        set_ingest(con, row["id"], status="rejected", error="empty log file")
        drop_stage(stage)
        return
    kind = mav_parse.sniff(data_src)
    if row["log_name"] is None and Path(name).suffix.lower() == ".log" and kind is None:
        err = ("needs the matching .data file" if mav_parse.looks_paparazzi_xml(data_src)
               else "unrecognised .log file (not ArduPilot)")
        set_ingest(con, row["id"], status="rejected", error=err)
        drop_stage(stage)
        return
    sha = sha256_file(str(data_src))
    existing = con.execute("SELECT id, data_path, log_path, uploaded_by FROM logs WHERE sha256=?", (sha,)).fetchone()
    user_id = row["uploaded_by"]
    co_uploaded = False
    if existing is not None and user_id and existing["uploaded_by"] != user_id:
        # Having the file is evidence enough to see the log: keep one copy, add this person as co-uploader.
        def add_uploader():
            with db.write_lock:
                con.execute("BEGIN IMMEDIATE")
                con.execute("INSERT OR IGNORE INTO log_uploaders(log_id, user_id, uploaded_at) VALUES (?,?,?)",
                            (existing["id"], user_id, now()))
                con.commit()

        db.retry_locked(add_uploader, con)
        co_uploaded = True
    if existing is not None:
        # Only next to a .data file: a log stored from a single .log file would be overwritten by it
        if existing["log_path"] is None and existing["data_path"].lower().endswith(".data.gz") \
                and log_src and log_src.is_file():
            stored = Path(existing["data_path"])
            stem = Path(stored.name.removesuffix(".gz")).stem
            log_rel = str(stored.parent / (stem + ".log.gz"))
            storage.gzip_file(log_src, STORAGE_DIR / log_rel, work_dir=TMP_DIR,
                              minimum_free=env_int("LOCAL_MIN_FREE_BYTES"))

            def add_log_file():
                with db.write_lock:
                    con.execute("BEGIN IMMEDIATE")
                    con.execute("UPDATE logs SET log_path=?, status='queued' WHERE id=?",
                                (log_rel, existing["id"]))
                    con.commit()

            db.retry_locked(add_log_file, con)
            jobs.put(existing["id"])
            set_ingest(con, row["id"], status="duplicate", error=(CO_UPLOADED if co_uploaded else "already uploaded")
                       + ", missing .log added", log_id=existing["id"])
        else:
            set_ingest(con, row["id"], status="duplicate", error=CO_UPLOADED if co_uploaded else "already uploaded",
                       log_id=existing["id"])
        drop_stage(stage)
        return
    data_rel, log_rel = store_files(sha, name, str(data_src), str(log_src) if log_src and log_src.is_file() else None)

    def insert_log():
        with db.write_lock:
            con.execute("BEGIN IMMEDIATE")
            try:
                cur = con.execute(
                    "INSERT INTO logs (name, sha256, size_bytes, data_path, log_path, status,"
                    " uploaded_at, uploaded_by, project_id) VALUES (?,?,?,?,?,'queued',?,?,?)",
                    (name, sha, size, data_rel, log_rel, now(), user_id, None))
                con.commit()
                return cur.lastrowid
            except sqlite3.IntegrityError:
                con.rollback()
                return None

    log_id = db.retry_locked(insert_log, con)
    drop_stage(stage)
    if log_id is None:
        other = con.execute("SELECT id, uploaded_by FROM logs WHERE sha256=?", (sha,)).fetchone()
        if other is not None and user_id and other["uploaded_by"] != user_id:
            def add_uploader():
                with db.write_lock:
                    con.execute("BEGIN IMMEDIATE")
                    con.execute("INSERT OR IGNORE INTO log_uploaders(log_id, user_id, uploaded_at) VALUES (?,?,?)",
                                (other["id"], user_id, now()))
                    con.commit()

            db.retry_locked(add_uploader, con)
            set_ingest(con, row["id"], status="duplicate", error=CO_UPLOADED, log_id=other["id"])
        else:
            set_ingest(con, row["id"], status="duplicate", error="already uploaded",
                       log_id=other["id"] if other else None)
        return
    jobs.put(log_id)
    set_ingest(con, row["id"], status="stored", log_id=log_id)


# ---------------------------------------------------------------------------------------------------------------------
# Accounts and login
# ---------------------------------------------------------------------------------------------------------------------
# Signing in, the Account page and API keys are in accounts.py; the checks of each request are here.
PUBLIC_ENDPOINTS = {"login_page", "login", "login_options", "setup_page", "setup_info", "setup_password",
                    "theme_css", "theme_js", "favicon", "logo", "saml_login", "saml_acs", "saml_metadata", "saml_sls",
                    "cli_login_start", "cli_login_token"}  # modules add theirs (the agenda: agenda.calendar_feed)
# Slow requests (LOGDB_SLOW_REQUEST_MS): a warning in the service log (journalctl -u flight-logs) with the time, the
# status, the upload size and how many of the gunicorn threads were busy, so a page that hung can be traced. A streamed
# download is timed until its response starts, not until it is sent.
_busy_lock, _busy = threading.Lock(), [0]
# For the Server tab of Statistics, per process since it started: per route its count, total and slowest time and how
# many were slow, and the last slow requests.
REQUEST_STATS = {"since": None, "routes": {}, "slow": collections.deque(maxlen=20)}
db.write_lock.slow_s = env_int("SLOW_REQUEST_MS") / 1000


@app.before_request
def start_request_timer():
    g.request_start = time.monotonic()
    with _busy_lock:
        _busy[0] += 1
        g.busy_at_start = _busy[0]
    db.activity.what = f"{request.method} {request.path}"


@app.after_request
def note_status(resp):
    g.request_status = resp.status_code
    return resp


@app.teardown_request
def log_slow_request(exc):
    start = g.pop("request_start", None)
    if start is None:
        return
    with _busy_lock:
        _busy[0] -= 1
        busy_now = _busy[0]
    db.activity.what = None
    seconds, limit = time.monotonic() - start, env_int("SLOW_REQUEST_MS") / 1000
    slow = bool(limit and seconds >= limit)
    key = f"{request.method} {request.url_rule.rule if request.url_rule else '(no route)'}"
    with _busy_lock:
        REQUEST_STATS["since"] = REQUEST_STATS["since"] or now()
        st = REQUEST_STATS["routes"].setdefault(key, [0, 0.0, 0.0, 0])
        st[0] += 1
        st[1] += seconds
        st[2] = max(st[2], seconds)
        st[3] += slow
        if slow:
            REQUEST_STATS["slow"].appendleft({"at": now(), "request": f"{request.method} {request.path}",
                                              "seconds": round(seconds, 2),
                                              "status": g.get("request_status", "error" if exc else None)})
    if slow:
        user = g.get("user")
        app.logger.warning(
            "slow request: %s %s took %.1f s (status %s%s, user %s, %d of %s threads busy at the start, %d now)",
            request.method, request.path, seconds, g.get("request_status", "error" if exc else "?"),
            f", upload {request.content_length / 1e6:.1f} MB" if request.content_length else "",
            user["id"] if user else "-", g.busy_at_start, env("THREADS"), busy_now)


@app.teardown_request
def end_open_transaction(exc):
    """Roll back a transaction a request left open on its thread's connection. The connection is reused by the
    thread's next request: an open write transaction would hold the database's write lock until then, so other
    writers wait for the busy timeout and that thread's next BEGIN fails."""
    con = getattr(db._local, "con", None)
    if con is not None and con.in_transaction:
        con.rollback()
        if exc is None:
            app.logger.warning("rolled back a transaction left open by %s %s", request.method, request.url_rule)


@app.after_request
def server_timing(resp):
    """Server-Timing header (shown in the browser's Network tab) for requests that use the logbook read model."""
    timings = g.get("server_timing")
    if timings:
        resp.headers["Server-Timing"] = ", ".join(f'{name};desc="{desc}";dur={ms:.1f}' for name, desc, ms in timings)
    return resp


@app.after_request
def no_cache_pages(resp):
    if request.path in ("/api/people-directory", "/api/admin/people", "/api/people-pic-flights", "/api/pilots", "/api/profiles", "/api/profile") or request.path.startswith((
            "/api/detail/people/", "/api/users/", "/api/qualification-", "/api/admin/qualification-", "/api/admin/users/")):
        resp.headers["Cache-Control"] = "private, no-store"
    if resp.mimetype == "text/html":
        resp.headers["Cache-Control"] = "no-store"
    elif request.path in ("/theme.css", "/theme.js", "/attachments.js", "/qualifications.js", "/matlab.js",
                          "/indiflight.js", "/battery.js", "/upload.js", "/preflight.js", "/incomplete.js", "/unregistered.js", "/download.js", "/area_editor.js", "/uas_zones.js",
                          "/model3d.js", "/world3d.js", "/two-screens.js", "/messages-edit.js",
                          "/model-editor.js") or request.path.startswith(
            ("/attachment-", "/media-", "/flight-", "/person-", "/people-", "/edit-", "/training-", "/qualification-",
             "/logbook-", "/logs-", "/aircraft-", "/detail-", "/fleet-", "/home-", "/account-",
             "/locations-", "/projects-", "/documents-", "/page-scripts/")):
        # kept, but checked on every page load (ETag / Last-Modified: 304 when unchanged), so a release shows at once
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.after_request
def own_frames_only(resp):
    """Other sites cannot show our pages in a frame. A page with a policy of its own (documents/safety.py) keeps it."""
    if resp.mimetype == "text/html":
        resp.headers.setdefault("Content-Security-Policy", "frame-ancestors 'self'")
    return resp


COMPRESSED_TYPES = {"application/json", "text/html", "text/css", "text/javascript", "application/javascript"}
COMPRESSED_FILE_MAX = 2 << 20  # pages and scripts from disk; larger files are downloads


@app.after_request
def compress(resp):
    """gzip large JSON, HTML, CSS and JavaScript answers for clients that accept it (the proxy does not compress them;
    for example /api/stats and /api/admin/people are megabytes of JSON). The pages and scripts sent from disk are
    compressed too, up to COMPRESSED_FILE_MAX (people.html is about 190 kB, a fifth of that gzipped). Files of /api/
    routes, larger files, ranges and streams are left alone."""
    if (resp.status_code != 200 or "Content-Encoding" in resp.headers or resp.mimetype not in COMPRESSED_TYPES
            or "Content-Range" in resp.headers):
        return resp
    if resp.direct_passthrough:
        if not (resp.content_length or 0) or resp.content_length > COMPRESSED_FILE_MAX or request.path.startswith("/api/"):
            return resp
        resp.direct_passthrough = False
        body = b"".join(resp.response)
        if hasattr(resp.response, "close"):
            resp.response.close()
        resp.set_data(body)
    elif resp.is_streamed:
        return resp
    return gzip_json(resp, minimum=16 * 1024)


# POST routes that only read: a key with the read scope (or an old read-only key) may use them (MATLAB export).
KEY_READ_POSTS = scopes.READ_POSTS


def cors_origin():
    """The request's Origin when LOGDB_CORS_ORIGINS allows it (`*` for any), else None. Only /api answers CORS."""
    origin = request.headers.get("Origin")
    allowed = [o.strip().rstrip("/") for o in env("CORS_ORIGINS", "").split(",") if o.strip()]
    if not origin or not request.path.startswith("/api/") or not (allowed and ("*" in allowed or origin in allowed)):
        return None
    return origin


@app.before_request
def cors_preflight():
    """Answer a browser's preflight (it carries no Authorization header, so it must precede require_login)."""
    if request.method != "OPTIONS" or "Access-Control-Request-Method" not in request.headers:
        return None
    if cors_origin() is None:
        return "", 403
    return "", 204


@app.after_request
def cors_headers(resp):
    """Let a page on an allowed origin call the API with a bearer key. No credentials mode: cookies are never sent
    cross-origin, so the answers stay limited to what the key may do."""
    origin = cors_origin()
    if origin:
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers.add("Vary", "Origin")
        resp.headers["Access-Control-Expose-Headers"] = "Retry-After"
        if request.method == "OPTIONS":
            resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE"
            resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, X-Bulk-Reservation, X-Attachment-Metadata"
            resp.headers["Access-Control-Max-Age"] = "600"
    return resp


PUBLIC_BODY_MAX = 1 << 20  # a SAML answer, the largest one, is some 10 kB


@app.before_request
def limit_public_bodies():
    """Anyone can post to the pages that need no sign-in, so they read a small body only (413 for a larger one). The
    other routes refuse a request without a sign-in before reading its body, and set their own limits."""
    if request.endpoint in PUBLIC_ENDPOINTS:
        request.max_content_length = PUBLIC_BODY_MAX


@app.before_request
def refuse_other_sites():
    """Refuse changes that another site has a signed-in person's browser send (CSRF). SameSite=Lax does not stop hosts
    under the same domain: a browser counts those as the same site. Requests without either header come from scripts,
    and those with an API key do not depend on the browser's cookie."""
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return None
    if request.headers.get("Authorization", "")[:7].lower() == "bearer ":
        return None
    if request.endpoint in PUBLIC_ENDPOINTS and request.endpoint != "login":  # saml_acs: TU Delft posts its answer
        return None
    fetch_site, origin = request.headers.get("Sec-Fetch-Site"), request.headers.get("Origin")
    if fetch_site:
        allowed = fetch_site in ("same-origin", "none")
    else:  # an old browser, or plain http
        allowed = not origin or urlsplit(origin).netloc == request.host
    return None if allowed else (jsonify(error="This request came from another site."), 403)


@app.before_request
def require_login():
    if request.endpoint in PUBLIC_ENDPOINTS:
        return None
    g.via_key, g.key_scopes, g.real_user = False, None, None
    auth = request.headers.get("Authorization", "")
    if auth[:7].lower() == "bearer ":
        # API keys only work on the API, never on pages
        user = user_for_key(auth[7:].strip()) if request.path.startswith("/api/") else None
        if user is None:
            return jsonify(error="invalid API key"), 401
        stored = user["key_scopes"] if "key_scopes" in user.keys() else None
        allowed = scopes.of_key(stored, user["key_read_only"])  # None: an old full key
        own_scope = MODULES.key_routes.get(request.endpoint)
        if own_scope is not None:  # a module's route for one key scope: that scope by name, and still the admin role
            if own_scope not in (allowed or ()):
                return jsonify(error=f"this API key does not have the {own_scope} scope"), 403
            if not MODULES.may_have_key_scope(conn(), user["id"], own_scope):
                return jsonify(error=f"your account no longer has the admin role for {own_scope}"), 403
            g.user, g.via_key, g.key_scopes = user, True, allowed
            return None
        if allowed is not None and request.url_rule is not None and not scopes.allows(
                allowed, request.method, request.endpoint):
            if allowed == ["read"] and stored is None:
                return jsonify(error="this API key is read-only"), 403
            needed = scopes.scope_for(request.endpoint)
            return jsonify(error=f"this API key does not have the {needed} scope" if needed else
                           "API keys with scopes cannot do this; use a signed-in browser"), 403
        g.user, g.via_key, g.key_scopes = user, True, allowed
        return None
    user = session_user(conn())
    if user is None:
        checked = session.get(SSO_CHECKED)
        session.clear()
        if checked:
            session[SSO_CHECKED] = checked
        if request.path.startswith("/api/"):
            return jsonify(error="login required"), 401
        if request.method == "GET":  # also "/": the Operations Manual links the logbook there, not the Home page
            return redirect("/login?" + urlencode({"next": request.full_path.rstrip("?")}))
        return redirect("/login")
    note_use(user)  # the administrator, also while viewing as another user
    g.user = user
    if session.get("view_as"):
        target = view_as_target(conn(), user, session["view_as"])
        if target is None:  # switched off, no longer an admin, or the person can no longer sign in
            session.pop("view_as", None)
        else:
            g.real_user, g.user = user, target
            if request.endpoint in VIEW_AS_BLOCKED or request.endpoint in MODULES.own_steps:
                return jsonify(error="Not possible while viewing as another user: stop viewing as them first."), 403
            return None  # no profile prompt: that is the person's own step
    if (request.method == "GET" and not request.path.startswith("/api/") and request.path != "/profile"
            and request.endpoint not in MODULES.profile_steps  # a module's step of the profile (Core.profile_step)
            and "." not in request.path.rsplit("/", 1)[-1] and profiles.needs_profile(conn(), user)):
        # pages wait for a complete profile; the API (and scripts) keep working. (The welcome message is a card on
        # the Home page, never a redirect.)
        return redirect("/profile?" + urlencode({"next": request.full_path.rstrip("?")}))
    return None


# ---------------------------------------------------------------------------------------------------------------------
# View as another user (LOGDB_VIEW_AS)
# ---------------------------------------------------------------------------------------------------------------------
# An administrator's browser session can stand in for another active account: g.user becomes that person (so every
# page, list and change follows their access and is recorded in their name) and g.real_user is the administrator.
# Credentials stay out of reach: changing the password, managing API keys and approving script sign-ins are refused.
VIEW_AS_BLOCKED = {"change_password", "sign_out_everywhere", "create_key", "narrow_key", "revoke_all_keys",
                   "delete_key", "cli_login_decide",
                   "dismiss_home_message",  # dismissing a Home message is the person's own step
                   "module_scopes_list", "grant_module_scope", "revoke_module_scope"}


# ---- command line user management:  python3 app.py create-user|set-password|list-users|deactivate-user ----
def backup():
    """Publish a complete timestamped database-and-keys backup, retaining the latest 14 sets."""
    if not env("BACKUP_DIR"):
        return "LOGDB_BACKUP_DIR is not set"
    if not os.path.exists(DB_PATH):
        return f"no database at {DB_PATH}"
    dest = env_path("BACKUP_DIR")
    external_permissions = env_bool("BACKUP_EXTERNAL_PERMISSIONS")
    if external_permissions:
        print("WARNING: Backup permissions are externally managed. The destination must restrict access "
              "to account data and private keys using share/host ACLs.", file=sys.stderr)
    dest.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    with tempfile.TemporaryDirectory(prefix="backup-", dir=TMP_DIR) as local_dir:
        local = Path(local_dir) / "logs.db"
        src = sqlite3.connect(DB_PATH, timeout=db.BUSY_TIMEOUT_MS / 1000)
        try:
            dst = sqlite3.connect(local)
            try:
                src.backup(dst)
                result = dst.execute("PRAGMA integrity_check").fetchone()[0]
            finally:
                dst.close()
        finally:
            src.close()
        if result != "ok":
            return f"backup copy failed the integrity check ({result}); previous backups were kept"
        snapshot = dest / datetime.now(timezone.utc).strftime("backup-%Y-%m-%dT%H-%M-%S.%fZ")
        staging = Path(tempfile.mkdtemp(prefix=".backup-", dir=dest))
        files = [(local, staging / "logs.db")]
        if (DATA_DIR / "secret_key").exists():
            files.append((DATA_DIR / "secret_key", staging / "secret_key"))
        for pem in sorted((DATA_DIR / "saml").glob("*.pem")):
            files.append((pem, staging / "saml" / pem.name))
        try:
            for src_file, dest_file in files:
                dest_file.parent.mkdir(parents=True, exist_ok=True)
                tmp = dest_file.with_name(f".{dest_file.name}.tmp")
                with open(src_file, "rb") as fi, open(tmp, "wb") as fo:
                    try:
                        os.chmod(tmp, 0o600)
                    except OSError as exc:
                        if exc.errno not in (errno.EACCES, errno.EPERM, errno.ENOTSUP, errno.ENOSYS):
                            raise
                        if not external_permissions:
                            return (f"Cannot enforce private permissions on {tmp}: {exc}. "
                                    "Use a local backup directory, or set LOGDB_BACKUP_EXTERNAL_PERMISSIONS=1 "
                                    "only after restricting access with share/host ACLs.")
                        print(f"WARNING: Cannot enforce chmod 600 on {tmp}: {exc}; "
                              "continuing with externally managed permissions.", file=sys.stderr)
                    shutil.copyfileobj(fi, fo, 8 << 20)
                    fo.flush()
                    os.fsync(fo.fileno())
                os.replace(tmp, dest_file)
            os.rename(staging, snapshot)
        finally:
            if staging.exists():
                shutil.rmtree(staging)
    snapshots = sorted(
        p for p in dest.iterdir()
        if re.fullmatch(r"backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{6}Z", p.name)
        and not p.is_symlink() and p.is_dir() and (p / "logs.db").is_file())
    for old in snapshots[:-14]:
        shutil.rmtree(old)
    size = (snapshot / "logs.db").stat().st_size / 1e6
    print(f"{now()} backup of {DB_PATH} ({size:.1f} MB) written to {snapshot} in {time.time() - t0:.1f} s")
    return 0


def cli(argv):
    import argparse
    import getpass

    p = argparse.ArgumentParser(prog="app.py", description="Manage accounts of the log database")
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("create-user", help="create a local account")
    c.add_argument("username")
    c.add_argument("--admin", action="store_true")
    c.add_argument("--name", help="display name")
    c.add_argument("--email", required=True)
    sp = sub.add_parser("set-password", help="change the password of an account")
    sp.add_argument("username")
    sub.add_parser("list-users")
    sub.add_parser("check-config", help="show the effective settings and check them")
    al = sub.add_parser("add-alias", help="link a PIC/PAC/GCS name from the logs to a user")
    al.add_argument("username")
    al.add_argument("alias")
    ra = sub.add_parser("remove-alias")
    ra.add_argument("alias")
    d = sub.add_parser("deactivate-user", help="block an account (its uploads are kept)")
    d.add_argument("username")
    ac = sub.add_parser("activate-user")
    ac.add_argument("username")
    sub.add_parser("backup", help="back up the database and keys to dated folders, retaining the latest 14")
    sub.add_parser("backfill-gps-positions", help="populate legacy GPS summaries without reparsing logs")
    ac2 = sub.add_parser("attachment-categories",
                         help="move a '[Category] ' prefix at the start of attachment descriptions into the category")
    ac2.add_argument("--dry-run", action="store_true", help="only show what would change")
    ac2.add_argument("--map", action="append", default=[], metavar="OLD=NEW",
                     help="also accept prefix OLD and store it as category NEW (repeatable), e.g. Photos=Media")
    a = p.parse_args(argv)

    if a.cmd == "backup":
        sys.exit(backup())
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    db.init(DB_PATH)
    con = conn()
    migrate_modules(con)

    if a.cmd == "backfill-gps-positions":
        backfill_gps_positions(con)
        return
    if a.cmd == "attachment-categories":
        categories = parse_categories(env("ATTACHMENT_CATEGORIES"))
        try:
            mapping = attachments.parse_mapping(a.map, categories)
        except ValueError as exc:
            sys.exit(str(exc))
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            changes, skipped = attachments.backfill_categories(con, categories, mapping, apply=not a.dry_run)
        for aid, category, description in changes:
            print(f"{aid:6} {category:<24} {description[:60]!r}")
        for prefix, count in sorted(skipped.items()):
            print(f"skipped {count} with unknown prefix [{prefix}] (add --map {prefix}=<category>)")
        print(f"{len(changes)} attachment(s) {'would be ' if a.dry_run else ''}categorised")
        return

    def ask_password():
        pw = getpass.getpass("Password: ")
        if len(pw) < 10:
            sys.exit("Password must be at least 10 characters")
        if pw != getpass.getpass("Repeat password: "):
            sys.exit("Passwords do not match")
        return generate_password_hash(pw)

    if a.cmd == "create-user":
        try:
            con.execute("INSERT INTO users (username, display_name, email, password_hash, is_admin, created_at)"
                        " VALUES (?,?,?,?,?,?)",
                        (a.username, a.name, a.email, ask_password(), int(a.admin), now()))
        except sqlite3.IntegrityError:
            sys.exit(f"User '{a.username}' already exists")
        if a.admin:
            notify_new_admin(con, con.execute("SELECT id FROM users WHERE username=?", (a.username,)).fetchone()[0], None)
        print(f"Created {'admin ' if a.admin else ''}user {a.username}")
    elif a.cmd == "set-password":
        u = con.execute("SELECT id FROM users WHERE username=?", (a.username,)).fetchone()
        if not u:
            sys.exit("No such user")
        con.execute("UPDATE users SET password_hash=? WHERE id=?", (ask_password(), u["id"]))
        accounts.end_sessions(con, u["id"])
        print("Password changed; signed out everywhere")
    elif a.cmd == "list-users":
        for u in con.execute("SELECT * FROM users ORDER BY id"):
            print(f"{u['id']:3} {u['username']:20} {u['provider']:6} {'admin' if u['is_admin'] else '     '} "
                  f"{'active' if u['is_active'] else 'BLOCKED'}  last login: {u['last_login'] or '-'}  aliases: "
                  + (", ".join(r["alias"] for r in con.execute(
                      "SELECT alias FROM user_aliases WHERE user_id=?", (u["id"],))) or "-"))
    elif a.cmd == "add-alias":
        u = con.execute("SELECT id FROM users WHERE username=?", (a.username,)).fetchone()
        if not u:
            sys.exit("No such user")
        try:
            con.execute("INSERT INTO user_aliases (user_id, alias) VALUES (?,?)", (u["id"], a.alias.strip()))
        except sqlite3.IntegrityError:
            sys.exit("Alias already in use")
        print("Done")
    elif a.cmd == "remove-alias":
        if not con.execute("DELETE FROM user_aliases WHERE alias=?", (a.alias,)).rowcount:
            sys.exit("No such alias")
        print("Done")
    else:
        active = int(a.cmd == "activate-user")
        if not con.execute("UPDATE users SET is_active=? WHERE username=?", (active, a.username)).rowcount:
            sys.exit("No such user")
        print("Done")
    con.commit()


# ---------------------------------------------------------------------------------------------------------------------
# Linking PIC/PAC/GCS names to users
# ---------------------------------------------------------------------------------------------------------------------
ROLES = ("pic", "pac", "gcs")


def person_resolver(con):
    """Return resolve(role, name, uploader_id) -> {id, username, display_name, source} or None.

    A logged name always stays visible to the caller; this only finds the linked user. Matching is
    case-insensitive on explicit aliases, then unique display names, never login usernames. Without any name in the log only the
    PIC falls back to the uploader (source 'uploader'); PAC and GCS stay empty."""
    users = {u["id"]: dict(id=u["id"], username=u["username"], display_name=u["display_name"] or u["username"])
             for u in con.execute("SELECT id, username, display_name FROM users")}
    names = qualifications.crew_keys(con)

    def resolve(role, name, uploader_id):
        name = (name or "").strip()
        if name:
            uid = names.get(name.casefold())
            return dict(users[uid], source="alias") if uid in users else None
        if role == "pic" and uploader_id in users:
            return dict(users[uploader_id], source="uploader")
        return None

    return resolve


def add_people(rows, resolve, users=None):
    """Attach pic_user/pac_user/gcs_user to dict rows that carry pic/pac/gcs and uploaded_by.

    An explicit *_user_id from a logbook edit wins over the name in the log."""
    if users is None:
        users = {u["id"]: dict(id=u["id"], username=u["username"], display_name=u["display_name"] or u["username"])
                 for u in conn().execute("SELECT id, username, display_name FROM users")}
    for r in rows:
        for role in ROLES:
            uid = r.get(role + "_user_id")
            if uid and uid in users:
                r[role + "_user"] = dict(users[uid], source="edit")
            else:
                r[role + "_user"] = resolve(role, r.get(role), r.get("uploaded_by"))
    return rows


def use_booked_pics(con, rows):
    """The uploader is only a guess for a log without a PIC: the PIC of the flight's planned slot goes first."""
    guessed = [r for r in rows if r.get("source_type") == "telemetry" and not (r.get("pic") or "").strip()
               and (r.get("pic_user") or {}).get("source") in (None, "uploader")]
    booked = MODULES.extend("logbook_pics", con, guessed) if guessed else {}
    if not booked:
        return
    users = {u["id"]: dict(id=u["id"], username=u["username"], display_name=u["display_name"] or u["username"])
             for u in con.execute("SELECT id, username, display_name FROM users")}
    for r in guessed:
        if booked.get(r["flight_id"]) in users:
            r["pic_user"] = dict(users[booked[r["flight_id"]]], source="booking")


# ---------------------------------------------------------------------------------------------------------------------
# Fleet aircraft (drones) and aliases that match names in parsed logs
# ---------------------------------------------------------------------------------------------------------------------
def drone_name_map(con):
    """Case-insensitive map of drone names and aliases -> drone id. Explicit aliases win."""
    drones = {d["id"]: dict(d) for d in con.execute("SELECT id, name, unique_id, default_project_id FROM drones")}
    names = {d["name"].casefold(): d["id"] for d in drones.values()}
    for d in drones.values():
        uid = (d.get("unique_id") or "").strip()
        if uid:
            names.setdefault(uid.casefold(), d["id"])
    for r in con.execute("SELECT drone_id, alias FROM drone_aliases"):
        names[r["alias"].casefold()] = r["drone_id"]
    for r in con.execute("SELECT name FROM ambiguous_drone_names"):
        names[r["name"].casefold()] = None
    return drones, names


def resolve_drone(names, drones, name):
    key = (name or "").strip().casefold()
    if not key:
        return None
    if key in names and names[key] is None:
        return None
    did = names.get(key)
    if did:
        return drones.get(did)
    for token in identity_tokens(name):
        did = names.get(token.casefold())
        if did:
            return drones.get(did)
    return None


_HEX_ID = re.compile(r"[0-9A-Fa-f]{8,36}")
_DATE_FOLDER = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_LOG_STEM_ALIAS = re.compile(r"^log\d+([ ._-].*)?$", re.I)  # LOG00159, LOG00159_manualShakedown
_GENERIC_LOG_FOLDERS = {
    "log", "logs", "ulg", "bin", "tlog", "data", "px4", "px4logs", "ardupilot", "upload",
    "uploads", "download", "downloads", "desktop", "documents", "incoming",
}


def identity_tokens(logged_name):
    """Board ids embedded in a logged name such as 'quad_x 00500040'."""
    out = []
    for tok in _HEX_ID.findall(logged_name or ""):
        if tok not in out:
            out.append(tok)
        if len(tok) > 8:
            short = tok[-8:]
            if short not in out:
                out.append(short)
    return out


def log_folder_labels(log_name):
    """Upload-path folders from the top-level folder down, skipping generic dump and date folders."""
    rel = (log_name or "").replace("\\", "/")
    parts = [p.strip() for p in posixpath.dirname(rel).split("/") if p.strip() and p not in (".", "..")]
    out, seen = [], set()
    for part in parts:
        key = fold_ac(part)
        if not key or key in _GENERIC_LOG_FOLDERS or _DATE_FOLDER.match(part):
            continue
        folded = part.casefold()
        if folded in seen:
            continue
        seen.add(folded)
        out.append(part)
    return out


def log_folder_label(log_name):
    """Top-level useful upload folder, or None for generic dump folders."""
    labels = log_folder_labels(log_name)
    return labels[0] if labels else None


def matching_drones_for_folder(con, folder):
    """Fleet aircraft whose name overlaps an upload folder (Ranger 1600, Quadrotor, …)."""
    want = fold_ac(folder or "")
    if len(want) < 4:
        return []
    hits = []
    for d in con.execute("SELECT id, name, unique_id, default_project_id FROM drones"):
        have = fold_ac(d["name"])
        if want == have or want in have or (len(have) >= 6 and have in want):
            hits.append(dict(d))
    return hits


def remove_file_name_aliases(con):
    """Once at start: drop aliases that are only a log file's name (see is_file_name), learned before that was
    filtered. Only aliases equal to a logged name of a log of that same aircraft go; hand-made aliases stay."""
    gone = 0
    for r in con.execute("SELECT DISTINCT d.drone_id, d.alias, l.name AS log_name FROM drone_aliases d"
                         " JOIN aircraft a ON a.drone_id=d.drone_id AND TRIM(a.name)=d.alias COLLATE NOCASE"
                         " JOIN logs l ON l.id=a.log_id").fetchall():
        if is_file_name(r["alias"], r["log_name"]):
            gone += con.execute("DELETE FROM drone_aliases WHERE drone_id=? AND alias=?", (r["drone_id"], r["alias"])).rowcount
    con.commit()
    return gone


# The autopilot family of a log type; an aircraft does not switch autopilots, so it narrows folder guesses and the
# Link to aircraft list. A .tlog is MAVLink from PX4 or ArduPilot alike, so it has none.
AUTOPILOT_OF_LOG_TYPE = {"onboard_sd": "Paparazzi", "gcs": "Paparazzi", "px4_ulog": "PX4", "ardupilot": "ArduPilot",
                         "betaflight": "Betaflight", "indiflight": "Betaflight", "blackbox": "Betaflight"}


def log_autopilot(log_type, log_name=None):
    """The autopilot family of a log ('Paparazzi', 'PX4', 'ArduPilot', 'Betaflight'), or None (a .tlog)."""
    return AUTOPILOT_OF_LOG_TYPE.get(_type_of({"log_type": log_type, "log_name": log_name}))


def drone_autopilot_counts(con):
    """{drone id: {autopilot family: number of linked logs}} from the logs already linked to each aircraft."""
    out = {}
    for r in con.execute("SELECT a.drone_id, l.log_type, l.name, COUNT(DISTINCT l.id) AS n FROM aircraft a"
                         " JOIN logs l ON l.id=a.log_id WHERE a.drone_id IS NOT NULL GROUP BY a.drone_id, l.log_type,"
                         " l.log_type IS NULL AND l.name LIKE '%\\_SD.data' ESCAPE '\\'"):
        family = log_autopilot(r["log_type"], r["name"])
        if family:
            counts = out.setdefault(r["drone_id"], {})
            counts[family] = counts.get(family, 0) + r["n"]
    return out


def guess_drone_from_log_path(con, log_name, autopilot=None, families_of=None, folder_hits=None):
    """If a folder in the upload path uniquely matches one fleet aircraft, use that.

    PX4 and Blackbox logs often lack a fleet nickname; the dropped folder is named after the aircraft
    even when the files sit in dated subfolders. The deepest folder is tried first, so a person or project
    folder above it does not win. Only a unique match links, so 'Quadrotor' does not steal every quad.
    With the log's autopilot family and families_of(drone id) (the families it flies), an aircraft that only flies another
    autopilot is no match (aircraft do not switch autopilots; one without logs yet still is): it is not guessed
    alone, and among several matches the only one that fits wins. folder_hits, a dict, keeps the matches of each
    folder for the next log of a caller that relinks many.
    """
    folder_hits = {} if folder_hits is None else folder_hits
    for folder in reversed(log_folder_labels(log_name)):
        if folder not in folder_hits:
            folder_hits[folder] = matching_drones_for_folder(con, folder)
        hits = folder_hits[folder]
        if autopilot and families_of is not None:
            hits = [h for h in hits if autopilot in (families_of(h["id"]) or (autopilot,))]
        if len(hits) == 1:
            return hits[0]
    return None


def is_file_name(name, log_name=None):
    """True for a logged name that is only a log file's name: the parser uses the file name when a log carries no
    craft name (Betaflight/INDIFlight without one, PX4 without an airframe). Such a name says nothing about the
    aircraft, so it is never remembered as an alias and not listed under Names in logs."""
    name = (name or "").strip()
    if not name:
        return False
    if _LOG_STEM_ALIAS.match(name):
        return True
    stem = posixpath.splitext(posixpath.basename((log_name or "").replace("\\", "/")))[0]
    return bool(stem) and name.casefold() == stem.casefold()


# The name a PX4/ArduPilot/MAVLink log gets when its autopilot has no name of its own: the vehicle and its MAVLink
# system ID. Only system ID 1 is a default (SYSID_THISMAV and PX4's MAV_SYS_ID both start at 1), so "ArduPilot-1",
# "MAVLink-1" and "PX4-1" are on every drone where it was never changed: they never identify an aircraft, are always
# shared, and those logs are linked by their board ID. A system ID set on purpose ("ArduCopter-12") does identify one.
_DEFAULT_LOG_NAME = re.compile(
    r"^(ardupilot|arducopter|arduplane|ardurover|ardusub|antennatracker|blimp|mavlink|px4)[ -]?0*1$", re.I)


def is_default_log_name(name):
    """True for an autopilot's default name such as 'ArduPilot-1' (see _DEFAULT_LOG_NAME)."""
    return bool(_DEFAULT_LOG_NAME.match((name or "").strip()))


def mark_default_names_shared(con, log_id=None):
    """Mark default autopilot names (of one log, or of all logs) as shared names, as an admin would with Mark a name
    as shared: an alias with that name goes, boards learned automatically through it are forgotten, and the logs with
    it are linked again (by board ID, a hand link or the other recording of the same flight). Returns the names newly
    marked. The caller commits."""
    where, params = ("WHERE log_id=?", (log_id,)) if log_id is not None else ("", ())
    marked, forgotten = [], []
    for r in con.execute(f"SELECT DISTINCT TRIM(name) AS name FROM aircraft {where}", params).fetchall():
        name = r["name"]
        if not is_default_log_name(name) or con.execute(
                "SELECT 1 FROM ambiguous_drone_names WHERE name=?", (name,)).fetchone():
            continue
        if con.execute("SELECT 1 FROM drones WHERE name=? OR unique_id=?", (name, name)).fetchone():
            continue  # a fleet aircraft really is called that: leave it to the admins
        alias = con.execute("SELECT drone_id FROM drone_aliases WHERE alias=?", (name,)).fetchone()
        con.execute("INSERT OR IGNORE INTO ambiguous_drone_names(name) VALUES(?)", (name,))
        con.execute("DELETE FROM drone_aliases WHERE alias=?", (name,))
        # boards learned automatically through that alias (on its drone) are forgotten, unless a log under one of that
        # drone's own names also has the board (then it was learned rightly); hand links stay
        if alias:
            boards = [r[0] for r in con.execute(
                "SELECT mcu_uid FROM drone_boards WHERE source='auto' AND drone_id=? AND mcu_uid IN (SELECT mcu_uid"
                " FROM aircraft WHERE TRIM(name)=? COLLATE NOCASE AND mcu_uid IS NOT NULL) AND mcu_uid NOT IN ("
                " SELECT a.mcu_uid FROM aircraft a WHERE a.mcu_uid IS NOT NULL AND TRIM(a.name)!=? COLLATE NOCASE"
                " AND (EXISTS (SELECT 1 FROM drone_aliases da WHERE da.alias=TRIM(a.name) AND da.drone_id=?)"
                " OR EXISTS (SELECT 1 FROM drones d WHERE d.name=TRIM(a.name) AND d.id=?)))",
                (alias["drone_id"], name, name, alias["drone_id"], alias["drone_id"]))]
            con.executemany("DELETE FROM drone_boards WHERE mcu_uid=? AND source='auto'", [(b,) for b in boards])
            forgotten.extend(boards)
        marked.append(name)
    for name in marked:
        for row in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE TRIM(name)=? COLLATE NOCASE"
                               + (" AND log_id!=?" if log_id is not None else ""),
                               (name, log_id) if log_id is not None else (name,)).fetchall():
            link_log_aircraft(con, row["log_id"], logged_name=name)
    for board in forgotten:  # logs placed through a forgotten board under any other name follow too
        for row in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE mcu_uid=?"
                               + (" AND log_id!=?" if log_id is not None else ""),
                               (board, log_id) if log_id is not None else (board,)).fetchall():
            link_log_aircraft(con, row["log_id"])
    return marked


def remember_drone_log_identity(con, drone_id, logged_name, log_name=None):
    """After a PX4/ArduPilot log is linked, remember the logged name and board id as aliases (not a file name).
    Returns the aliases that are new."""
    added = []
    if is_file_name(logged_name, log_name):
        return added
    labels = [(logged_name or "").strip()]
    labels.extend(identity_tokens(logged_name))
    for label in labels:
        if len(label) < 4:
            continue
        if fold_ac(label) in _GENERIC_LOG_FOLDERS:
            continue
        if _LOG_STEM_ALIAS.match(label):
            continue
        if name_taken(con, label, drone_id):
            continue
        try:
            con.execute("INSERT INTO drone_aliases (drone_id, alias) VALUES (?,?)", (drone_id, label))
            added.append(label)
        except sqlite3.IntegrityError:
            pass
    return added


def name_taken(con, name, drone_id=None):
    """True if this name is already a drone name or alias (optionally ignoring one drone)."""
    name = (name or "").strip()
    if not name:
        return False
    if con.execute("SELECT 1 FROM ambiguous_drone_names WHERE name=?", (name,)).fetchone():
        return True
    row = con.execute("SELECT id FROM drones WHERE name=?", (name,)).fetchone()
    if row and row["id"] != drone_id:
        return True
    row = con.execute("SELECT drone_id FROM drone_aliases WHERE alias=?", (name,)).fetchone()
    return bool(row and row["drone_id"] != drone_id)


def fold_ac(name):
    return "".join(c for c in (name or "").casefold() if c.isalnum())


def parse_project_id(raw):
    if raw in (None, ""):
        return None
    if isinstance(raw, int) or (isinstance(raw, str) and raw.isdigit()):
        return int(raw)
    return False


def link_log_aircraft(con, log_id, *, logged_name=None, ac_id=None, remember_identity=True, cache=None):
    """Link the recordings of a log to fleet aircraft. A caller relinking many logs passes a cache dict so the
    name map is built once instead of once per log."""
    if cache is not None and "names" in cache:
        drones, names = cache["names"]
    else:
        drones, names = drone_name_map(con)
        if cache is not None:
            cache["names"] = drones, names
    if cache is not None and "boards" in cache:
        boards = cache["boards"]
    else:
        boards = board_map(con)
        if cache is not None:
            cache["boards"] = boards
    log = con.execute("SELECT name, log_type FROM logs WHERE id=?", (log_id,)).fetchone()
    log_name = log["name"] if log else ""
    where, params = "log_id=?", [log_id]
    if logged_name is not None:
        where += " AND TRIM(name)=? COLLATE NOCASE"
        params.append(logged_name)
    if ac_id is not None:
        where += " AND ac_id=?"
        params.append(ac_id)
    learned = {}  # board: its other recordings may give the aircraft their name (not when a person linked it by hand)
    for a in con.execute(f"SELECT id, name, ac_id, drone_id, mcu_uid, simulation FROM aircraft WHERE {where}",
                         params).fetchall():
        override = con.execute("SELECT drone_id, learn_board FROM log_aircraft_links WHERE log_id=? AND ac_id=?",
                               (log_id, a["ac_id"])).fetchone()
        key = (a["name"] or "").strip().casefold()
        ambiguous = key in names and names[key] is None
        # The autopilot board ID (parser 1.9.0+) identifies the hardware; not in simulation (a PC machine ID).
        board = a["mcu_uid"] if a["mcu_uid"] and not (json.loads(a["simulation"] or "{}") or {}).get("detected") else None
        d = drones.get(override["drone_id"]) if override else resolve_drone(names, drones, a["name"])
        may_learn = not override or override["learn_board"]
        if board and d is not None and may_learn and boards.get(board, 0) == 0:  # from a hand link or a clear name
            boards[board] = d["id"]
            con.execute("INSERT OR IGNORE INTO drone_boards (mcu_uid, drone_id, source, created_at) VALUES (?,?,?,?)",
                        (board, d["id"], "manual" if override else "auto", now()))
            learned[board] = remember_identity and not override
        if d is None and board and boards.get(board):
            d = drones.get(boards[board])  # an ambiguous or unknown name on a known board
        if d is None and not ambiguous:
            autopilot = log_autopilot(log["log_type"], log_name) if log else None
            counts = None
            if autopilot:
                if cache is not None and "autopilots" in cache:
                    counts = cache["autopilots"]
                else:
                    counts = drone_autopilot_counts(con)
                    if cache is not None:
                        cache["autopilots"] = counts
            # what each aircraft flies, without this log itself (an earlier wrong link must not confirm itself)
            def families_of(drone, counts=counts or {}, autopilot=autopilot, linked=a["drone_id"]):
                return {f for f, n in counts.get(drone, {}).items() if n - (f == autopilot and drone == linked) > 0}
            folder_hits = None if cache is None else cache.setdefault("folder_hits", {})
            d = guess_drone_from_log_path(con, log_name, autopilot, families_of, folder_hits)
        if d is not None and not ambiguous and not override and remember_identity:
            for alias in remember_drone_log_identity(con, d["id"], a["name"], log_name):
                names[alias.casefold()] = d["id"]  # also in the cache: rebuilding the map per log is slow
        new_id = d["id"] if d else None
        if new_id != a["drone_id"]:
            con.execute("UPDATE aircraft SET drone_id=? WHERE id=?", (new_id, a["id"]))
    for board, remember in learned.items():  # earlier recordings of this board that no name could place
        for r in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE mcu_uid=? AND drone_id IS NULL AND log_id!=?",
                             (board, log_id)).fetchall():
            link_log_aircraft(con, r["log_id"], remember_identity=remember, cache=cache)


def board_map(con):
    """Autopilot board ID -> drone id; None for a board an admin excluded from matching."""
    return {r["mcu_uid"]: r["drone_id"] for r in con.execute("SELECT mcu_uid, drone_id FROM drone_boards")}


def relink_unlinked_aircraft(con):
    """Apply unique upload-path folder matches to recordings that still have no fleet aircraft."""
    before = con.execute("SELECT COUNT(*) FROM aircraft WHERE drone_id IS NULL").fetchone()[0]
    cache = {}
    for r in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE drone_id IS NULL").fetchall():
        link_log_aircraft(con, r["log_id"], cache=cache)
    linked = before - con.execute("SELECT COUNT(*) FROM aircraft WHERE drone_id IS NULL").fetchone()[0]
    if linked:
        print(f"Linked {linked} recording(s) from upload-path folder names.", flush=True)


def live_project(con, project_id):
    if not project_id:
        return None
    if con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        return project_id
    return None


def user_main_project(con, user_id):
    if not user_id:
        return None
    row = con.execute("SELECT default_project_id FROM users WHERE id=?", (user_id,)).fetchone()
    return live_project(con, row["default_project_id"] if row else None)


def user_in_project(con, user_id, project_id):
    """True if this account is on the project. Admins count as on every project."""
    if not user_id or not project_id:
        return False
    row = con.execute("SELECT is_admin FROM users WHERE id=?", (user_id,)).fetchone()
    if row is None:
        return False
    if row["is_admin"]:
        return True
    return con.execute("SELECT 1 FROM project_members WHERE project_id=? AND user_id=?",
                       (project_id, user_id)).fetchone() is not None


def pick_project_for_user(con, user_id, aircraft_project_id):
    """Aircraft project if the user is on it, otherwise the user's own default project."""
    ac = live_project(con, aircraft_project_id)
    if ac and user_in_project(con, user_id, ac):
        return ac
    return user_main_project(con, user_id)


def snapshot_flight_edits(con, log_id):
    """Keep edited flight project, crew, operator, category, classification and track origin across a re-parse (flights are deleted
    with the aircraft rows)."""
    return {(r["ac_id"], r["idx"]): dict(r) for r in con.execute(
        "SELECT a.ac_id, f.idx, f.project_id, f.project_source, f.pic_user_id, f.pac_user_id, f.gcs_user_id, f.comment, f.hidden,"
        " f.operator_id, f.category, f.authorisation_id, f.verdict_override, f.goal_override, f.preflight_by, f.preflight_at,"
        " f.preflight_special, f.tags, f.track_origin_place_id, f.configuration_id, f.configuration_parts"
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
        " WHERE a.log_id=?", (log_id,))}


def drone_periods(con, drone_id):
    return [dict(r) for r in con.execute(
        "SELECT dp.id, dp.project_id, p.name AS project_name, dp.start_date, dp.end_date"
        " FROM drone_projects dp JOIN projects p ON p.id = dp.project_id"
        " WHERE dp.drone_id=? ORDER BY dp.start_date IS NOT NULL, dp.start_date, dp.id", (drone_id,))]


def project_for_drone_on(con, drone_id, day):
    """Project this airframe was on for YYYY-MM-DD, or None if the timeline has a gap."""
    if not drone_id or not day:
        return None
    row = con.execute(
        "SELECT project_id FROM drone_projects WHERE drone_id=? AND (start_date IS NULL OR start_date<=?)"
        " AND (end_date IS NULL OR end_date>=?) ORDER BY start_date DESC, id DESC LIMIT 1",
        (drone_id, day, day)).fetchone()
    return live_project(con, row["project_id"] if row else None)


def flight_calendar_day(takeoff_utc, log_start_utc, date_override):
    """Takeoff calendar date used to match the aircraft timeline. None if the clock is missing/1980."""
    if date_override:
        days = clock_shift_days(log_start_utc, date_override)
        shifted = shift_iso(takeoff_utc, days) if days else takeoff_utc
        dt = parse_iso_utc(shifted)
        return dt.date().isoformat() if dt else date_override
    raw = takeoff_utc or log_start_utc
    if clock_implausible(raw):
        return None
    dt = parse_iso_utc(takeoff_utc)
    return dt.date().isoformat() if dt else None


def parse_loose_date(raw):
    """YYYY-MM-DD from a fleet-list date, or None if it is not usable."""
    if not raw or not isinstance(raw, str):
        return None
    s = raw.strip()
    if not s:
        return None
    iso = parse_date_override(s[:10] if len(s) >= 10 and s[4] == "-" else "")
    if iso:
        return iso
    for fmt, size in (("%d-%m-%Y", 10), ("%d/%m/%Y", 10), ("%Y/%m/%d", 10), ("%d.%m.%Y", 10),
                      ("%Y-%m-%d", 10), ("%d-%m-%y", 8), ("%d/%m/%y", 8)):
        try:
            d = datetime.strptime(s[:size], fmt).date()
        except ValueError:
            continue
        if d.year < 100:
            d = d.replace(year=2000 + d.year)
        if CLOCK_MIN_YEAR <= d.year <= datetime.now(timezone.utc).year + 1:
            return d.isoformat()
    return None


def seed_drone_period(con, drone_id, project_id, start_date=None):
    """Add one open-ended period if this aircraft has no timeline yet: from ``start_date`` (e.g. when it was bought),
    else from the start, so flights logged before the aircraft was added to the fleet get the project too."""
    project_id = live_project(con, project_id)
    if not drone_id or not project_id:
        return False
    if con.execute("SELECT 1 FROM drone_projects WHERE drone_id=?", (drone_id,)).fetchone():
        return False
    con.execute(
        "INSERT INTO drone_projects (drone_id, project_id, start_date, end_date) VALUES (?,?,?,NULL)",
        (drone_id, project_id, start_date or None))
    con.execute(
        "UPDATE drones SET default_project_id=? WHERE id=? AND default_project_id IS NULL",
        (project_id, drone_id))
    return True


def seed_drone_projects_from_defaults(con):
    for d in con.execute("SELECT id, default_project_id, bought_on FROM drones"):
        seed_drone_period(con, d["id"], d["default_project_id"], parse_loose_date(d["bought_on"]))


def only_project_of_drone(con, drone_id):
    """The project of an aircraft whose timeline is one period without start or end date: right whatever the day."""
    rows = con.execute("SELECT project_id, start_date, end_date FROM drone_projects WHERE drone_id=?",
                       (drone_id,)).fetchall()
    if len(rows) == 1 and not rows[0]["start_date"] and not rows[0]["end_date"]:
        return live_project(con, rows[0]["project_id"])
    return None


def pick_flight_project(con, row):
    """(project, source): the aircraft timeline on the takeoff day, or for a flight without a usable date the
    aircraft's only, open-ended project ('timeline_undated', redone when a date is set or the timeline changes).
    People are not used to guess the project."""
    if not row["drone_id"]:
        return None, None
    day = flight_calendar_day(row["takeoff_utc"], row["log_start_utc"], row["date_override"])
    if day is None:
        return only_project_of_drone(con, row["drone_id"]), "timeline_undated"
    return project_for_drone_on(con, row["drone_id"], day), "timeline"


def redo_undated_projects(con, drone_id=None, log_id=None):
    """Clear the projects given to undated flights from an aircraft's only project, so they are assigned again after
    the timeline of drone_id or the date of log_id changed."""
    scope = "aircraft_id IN (SELECT id FROM aircraft WHERE drone_id=? OR log_id=?)"
    # A log project that only came from such flights goes too, so it follows them again.
    con.execute(
        "UPDATE logs SET project_id=NULL WHERE id IN (SELECT a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
        f" WHERE f.project_source='timeline_undated' AND f.{scope}) AND NOT EXISTS (SELECT 1 FROM flights f"
        " JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id=logs.id AND f.project_id IS NOT NULL"
        " AND (COALESCE(f.project_source,'')!='timeline_undated' OR f.project_id!=logs.project_id))",
        (drone_id, log_id))
    con.execute(f"UPDATE flights SET project_id=NULL, project_source=NULL WHERE project_source='timeline_undated' AND {scope}",
                (drone_id, log_id))


def different_boards(uid, other):
    """Two autopilot board IDs that cannot be one board. A missing ID says nothing, nor does a 64-bit MAVLink uid
    next to a 96-bit ID (one board can have both)."""
    return bool(uid and other) and len(uid) == len(other) and uid.lower() != other.lower()


def same_place(f, other):
    """What the logbook asks of a recording under a shared name before it joins another one (merge_sources): the same
    autopilot board, or the same aircraft ID with both takeoffs close together."""
    boards = [dict(board=(r["mcu_uid"] or "").lower(), simulation=json.loads(r["simulation"] or "null"))
              for r in (f, other)]
    if _same_board(*boards):
        return True
    ends = (f["takeoff_lat"], f["takeoff_lon"]), (other["takeoff_lat"], other["takeoff_lon"])
    return (f["ac_id"] is not None and f["ac_id"] == other["ac_id"]
            and all(valid_gps_location(*end) for end in ends) and _km(*ends[0], *ends[1]) <= 2)


def may_add_to(con, user_id, project_id):
    """Whether this person may add logs to the project (outside a request: role_on is for the signed-in user)."""
    return con.execute(
        "SELECT 1 FROM users u WHERE u.id=? AND (u.is_admin=1 OR EXISTS(SELECT 1 FROM project_members m"
        f" WHERE m.user_id=u.id AND m.project_id=? AND m.role IN ({','.join('?' * len(ADD_ROLES))})))",
        (user_id, project_id, *ADD_ROLES)).fetchone() is not None


def paired_flight_project(con, f):
    """Project of the linked recording of the same flight, for a recording under a shared (ambiguous) airframe name
    that is not linked to an aircraft itself: the logbook takes its aircraft from that partner (merge_sources),
    so its project, and the log's project for access, follow it too. A split decision keeps them apart, and so do two
    different autopilot boards: that is another aircraft flying at the same time. Overlapping in time is not enough:
    they were recorded at the same place (same_place) or joined by a person, and the uploader may add to that project.
    Otherwise the recording waits for a project set by hand."""
    if f["drone_id"] or not con.execute("SELECT 1 FROM ambiguous_drone_names WHERE name=TRIM(?) COLLATE NOCASE",
                                        (f["name"] or "",)).fetchone():
        return None
    days = clock_shift_days(f["log_start_utc"], f["date_override"]) or 0
    start = _ts(shift_iso(f["takeoff_utc"], days))
    if start is None:
        return None
    end = _ts(shift_iso(f["landing_utc"], days)) or start + (f["duration_s"] or 0)
    best = None
    for other in con.execute(
            "SELECT f.id, f.idx, a.ac_id, a.log_id, a.mcu_uid, f.project_id, f.takeoff_utc, f.landing_utc, f.duration_s,"
            " f.takeoff_lat, f.takeoff_lon, a.simulation, l.start_utc, l.date_override"
            " FROM flights f JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
            " WHERE a.drone_id IS NOT NULL AND f.project_id IS NOT NULL AND a.log_id!=? AND l.log_type!=?"
            " AND f.takeoff_utc BETWEEN ? AND ?",
            (f["log_id"], f["log_type"], shift_iso(f["takeoff_utc"], days - 1), shift_iso(f["takeoff_utc"], days + 1))):
        if different_boards(f["mcu_uid"], other["mcu_uid"]):
            continue
        g_days = clock_shift_days(other["start_utc"], other["date_override"])
        g_start = _ts(shift_iso(other["takeoff_utc"], g_days))
        if g_start is None:
            continue
        g_end = _ts(shift_iso(other["landing_utc"], g_days)) or g_start + (other["duration_s"] or 0)
        if g_start > end + SAME_FLIGHT_SLACK_S or g_end < start - SAME_FLIGHT_SLACK_S:
            continue
        mine, theirs = (f["log_id"], f["ac_id"], f["idx"]), (other["log_id"], other["ac_id"], other["idx"])
        decided = con.execute("SELECT same FROM source_links WHERE (a_log_id=? AND a_ac_id=? AND a_idx=?"
                              " AND b_log_id=? AND b_ac_id=? AND b_idx=?) OR (a_log_id=? AND a_ac_id=? AND a_idx=?"
                              " AND b_log_id=? AND b_ac_id=? AND b_idx=?)", (*mine, *theirs, *theirs, *mine)).fetchone()
        if not (decided["same"] if decided else same_place(f, other)):  # a person split or joined them, or the place
            continue
        score = abs(g_start - start) + abs(g_end - end)
        if best is None or score < best[0]:
            best = (score, other["project_id"])
    if best is None or not may_add_to(con, f["uploaded_by"], best[1]):
        return None
    return live_project(con, best[1])


def assign_log_flights(con, log_id, kept=None):
    """Fill empty flight projects, restoring kept values from a re-parse first."""
    kept = kept or {}
    log = con.execute("SELECT uploaded_by, project_id, upload_tags FROM logs WHERE id=?", (log_id,)).fetchone()
    if log is None:
        return
    for f in con.execute(
            "SELECT f.id, f.idx, f.project_id, f.project_source, f.takeoff_utc, f.landing_utc, f.duration_s, a.ac_id,"
            " a.drone_id, a.pic, a.gcs, a.name, a.mcu_uid, a.simulation, a.log_id, l.log_type, l.uploaded_by,"
            " f.takeoff_lat, f.takeoff_lon,"
            " l.start_utc AS log_start_utc, l.date_override"
            " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id"
            " WHERE a.log_id=?", (log_id,)):
        restore = kept.get((f["ac_id"], f["idx"])) or {}
        if not restore and log["upload_tags"]:  # a new flight: the tags given with the upload (tags.py)
            con.execute("UPDATE flights SET tags=? WHERE id=?", (log["upload_tags"], f["id"]))
        if restore:
            con.execute("UPDATE flights SET pic_user_id=?, pac_user_id=?, gcs_user_id=?, comment=?, hidden=?, operator_id=?,"
                        " category=?, authorisation_id=?, verdict_override=?, goal_override=?, preflight_by=?, preflight_at=?,"
                        " preflight_special=?, tags=?, track_origin_place_id=?, configuration_id=?, configuration_parts=? WHERE id=?",
                        (restore.get("pic_user_id"), restore.get("pac_user_id"), restore.get("gcs_user_id"),
                         restore.get("comment"), restore.get("hidden", 0), restore.get("operator_id"),
                         restore.get("category"), restore.get("authorisation_id"), restore.get("verdict_override"),
                         restore.get("goal_override"), restore.get("preflight_by"), restore.get("preflight_at"),
                         restore.get("preflight_special"), restore.get("tags"), restore.get("track_origin_place_id"),
                         restore.get("configuration_id"), restore.get("configuration_parts"),
                         f["id"]))
        saved = restore.get("project_id")
        source = restore.get("project_source") if restore else f["project_source"]
        if source == "manual":
            con.execute("UPDATE flights SET project_id=?, project_source='manual' WHERE id=?",
                        (saved if restore else f["project_id"], f["id"]))
            continue
        if saved and live_project(con, saved):
            con.execute("UPDATE flights SET project_id=?, project_source=? WHERE id=?", (saved, source, f["id"]))
            continue
        if f["project_id"]:
            continue
        pid, source = pick_flight_project(con, f)
        if not pid:
            pid, source = paired_flight_project(con, f), "timeline"
        if pid:
            con.execute("UPDATE flights SET project_id=?, project_source=? WHERE id=?", (pid, source, f["id"]))
    if log["project_id"] is None:
        ids = [r["project_id"] for r in con.execute(
            "SELECT DISTINCT f.project_id FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
            " WHERE a.log_id=? AND f.project_id IS NOT NULL", (log_id,))]
        if not con.execute(
                "SELECT 1 FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id=? LIMIT 1",
                (log_id,)).fetchone():
            recording = con.execute("SELECT start_utc, date_override, status FROM logs WHERE id=?",
                                    (log_id,)).fetchone()
            if recording["status"] in ("done", "parsing"):
                day = flight_calendar_day(recording["start_utc"], recording["start_utc"],
                                          recording["date_override"])
                ids = {project_for_drone_on(con, a["drone_id"], day) for a in con.execute(
                    "SELECT drone_id FROM aircraft WHERE log_id=?", (log_id,))}
                if None in ids:
                    ids = set()
        if len(ids) == 1:
            con.execute("UPDATE logs SET project_id=? WHERE id=? AND project_id IS NULL",
                        (next(iter(ids)), log_id))


def assign_paired_logs(con, log_id):
    """Fill the projects of unlinked recordings under a shared airframe name that overlap this log in time."""
    span = con.execute("SELECT MIN(f.takeoff_utc), MAX(COALESCE(f.landing_utc, f.takeoff_utc)) FROM flights f"
                       " JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id=?", (log_id,)).fetchone()
    if not span[0]:
        return
    for (other,) in con.execute(
            "SELECT DISTINCT a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
            " JOIN ambiguous_drone_names n ON n.name=TRIM(a.name) COLLATE NOCASE"
            " WHERE a.drone_id IS NULL AND f.project_id IS NULL AND COALESCE(f.project_source,'')!='manual'"
            " AND a.log_id!=? AND f.takeoff_utc BETWEEN ? AND ?",
            (log_id, shift_iso(span[0], -1), shift_iso(span[1], 1))).fetchall():
        assign_log_flights(con, other)


def assign_open_flights(con):
    for r in con.execute(
            "SELECT DISTINCT a.log_id FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
            " WHERE f.project_id IS NULL AND COALESCE(f.project_source,'')!='manual'"
            " UNION SELECT l.id FROM logs l WHERE l.status='done' AND l.project_id IS NULL"
            " AND NOT EXISTS(SELECT 1 FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
            " WHERE a.log_id=l.id)"):
        assign_log_flights(con, r["log_id"])


def _in_shape(sh, lat, lon):
    if sh["type"] == "circle":
        c = sh["center"]
        dy = (lat - c[0]) * 111320.0
        dx = (lon - c[1]) * 111320.0 * math.cos(math.radians(c[0]))
        return dx * dx + dy * dy <= sh["radius_m"] ** 2
    inside, pts = False, sh["points"]
    for i in range(len(pts)):
        (y1, x1), (y2, x2) = pts[i], pts[i - 1]
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def _shape_box(sh):
    """(south, north, west, east) around a shape, slightly enlarged: points outside it are never inside the shape."""
    if sh["type"] == "circle":
        (lat, lon), r = sh["center"], sh["radius_m"] * 1.001 + 1
        dlat, dlon = r / 111320.0, r / (111320.0 * max(math.cos(math.radians(lat)), 1e-6))
        return lat - dlat, lat + dlat, lon - dlon, lon + dlon
    lats, lons = [p[0] for p in sh["points"]], [p[1] for p in sh["points"]]
    return min(lats) - 1e-9, max(lats) + 1e-9, min(lons) - 1e-9, max(lons) + 1e-9


def _shape_size(sh):
    if sh["type"] == "circle":
        return math.pi * sh["radius_m"] ** 2
    lats, lons = [p[0] for p in sh["points"]], [p[1] for p in sh["points"]]
    return (max(lats) - min(lats)) * (max(lons) - min(lons)) * 111320.0 ** 2


def place_resolver(con):
    """Return place(lat, lon) -> (name, indoor, id) of the smallest named place containing the point,
    else (None, False, None)."""
    places = sorted(((_shape_size(sh), r["name"], bool(r["indoor"]), r["id"], sh, _shape_box(sh))
                     for r in con.execute("SELECT id, name, indoor, shape FROM places")
                     for sh in [json.loads(r["shape"])]), key=lambda t: t[0])

    @functools.lru_cache(maxsize=None)
    def place(lat, lon):
        if lat is None or lon is None:
            return None, False, None
        return next(((name, indoor, pid) for _, name, indoor, pid, sh, (s, n, w, e) in places
                     if s <= lat <= n and w <= lon <= e and _in_shape(sh, lat, lon)), (None, False, None))

    return place


MEMBER_ROLES = ("view", "add", "edit", "full")  # what a project manager may give; only admins appoint managers
ADD_ROLES = ("add", "edit", "full", "manager")
EDIT_ROLES = ("edit", "full", "manager")  # change flights, logs and paper records of the project, but not delete them
FULL_ROLES = ("full", "manager")


def read_catalog_csv():
    upload = request.files.get("file")
    if upload and upload.filename:
        raw = upload.read(1_000_001)
        if len(raw) > 1_000_000:
            raise historical.RecordError("CSV must be at most 1 MB.")
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("latin-1")
    else:
        body = request.get_json(silent=True)
        text = body.get("csv") if isinstance(body, dict) else None
        if not isinstance(text, str) or len(text.encode("utf-8")) > 1_000_000:
            raise historical.RecordError("Send a CSV file of at most 1 MB.")
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")), strict=True)
    if not reader.fieldnames:
        raise historical.RecordError("CSV has no header row.")
    headers = [key.strip().casefold() for key in reader.fieldnames]
    if any(not key for key in headers) or len(set(headers)) != len(headers):
        raise historical.RecordError("CSV headers must be non-empty and unique.")
    rows = []
    for line, raw in enumerate(reader, 2):
        if len(rows) >= 5000:
            raise historical.RecordError("Import at most 5000 CSV rows.")
        if None in raw or any(value is None for value in raw.values()):
            raise historical.RecordError(f"Row {line}: incorrect number of columns.")
        record = {key.strip().casefold(): value.strip() for key, value in raw.items()}
        if any(record.values()):
            rows.append((line, record))
    if not rows:
        raise historical.RecordError("CSV contains no records.")
    return headers, rows


def manages_project(con, project_id):
    """Admins, and managers of this project: they handle its members and its aircraft requests."""
    return bool(g.user["is_admin"]) or (project_id is not None and role_on(con, project_id) == "manager")


def drone_payload(con, d):
    aliases = [r["alias"] for r in con.execute(
        "SELECT alias FROM drone_aliases WHERE drone_id=? ORDER BY alias", (d["id"],))]
    n = con.execute("SELECT COUNT(DISTINCT log_id) AS n FROM aircraft WHERE drone_id=?", (d["id"],)).fetchone()["n"]
    records = con.execute("SELECT COUNT(*) AS n FROM flight_records WHERE drone_id=?", (d["id"],)).fetchone()["n"]
    proj = con.execute("SELECT name FROM projects WHERE id=?", (d["default_project_id"],)).fetchone() if d["default_project_id"] else None
    periods = drone_periods(con, d["id"])
    manager = con.execute("SELECT COALESCE(display_name, username) FROM users WHERE id=?",
                          (d["manager_id"],)).fetchone() if d["manager_id"] else None
    return {"id": d["id"], "name": d["name"], "unique_id": d["unique_id"],
            "default_project_id": d["default_project_id"],
            "default_project_name": proj["name"] if proj else None,
            "projects": periods,
            "manager": manager[0] if manager else None, "manager_id": d["manager_id"] if manager else None,
            "current_user": d["current_user"], "status": d["status"],
            "bought_on": d["bought_on"], "inventory_project": d["inventory_project"],
            "comments": d["comments"], "model_3d": d["model_3d"], "model": fleet.model_payload(d), "aliases": aliases, "log_count": n,
            "record_count": records,
            "boards": board_payload(con, d["id"]), **technical_log.open_issues(con, d["id"])}


def hide_other_projects(item, mine):
    """Leave only the projects in mine (ids) in a drone_payload: others must not learn the names of the rest
    (nor from the free-text inventory project, when it is one of those names)."""
    hidden = {p["project_name"].casefold() for p in item["projects"] if p["project_id"] not in mine}
    if item["default_project_id"] not in mine:
        hidden.add((item["default_project_name"] or "").casefold())
        item["default_project_id"] = item["default_project_name"] = None
    item["projects"] = [p for p in item["projects"] if p["project_id"] in mine]
    if (item["inventory_project"] or "").strip().casefold() in hidden:
        item["inventory_project"] = None


def board_payload(con, drone_id):
    """Autopilot board IDs known for an aircraft, with how many logs carry them and how many of those are linked
    to another aircraft (a board moved, or a name that says otherwise)."""
    return [dict(r) for r in con.execute(
        "SELECT b.mcu_uid, b.source,"
        " (SELECT COUNT(DISTINCT log_id) FROM aircraft WHERE mcu_uid=b.mcu_uid) AS log_count,"
        " (SELECT COUNT(DISTINCT log_id) FROM aircraft WHERE mcu_uid=b.mcu_uid AND drone_id IS NOT NULL"
        "  AND drone_id!=b.drone_id) AS other_count"
        " FROM drone_boards b WHERE b.drone_id IS ? ORDER BY b.created_at", (drone_id,))]


def drone_current_projects(con, d):
    """Projects an aircraft is in today: its timeline periods covering today, else its default project."""
    today = datetime.now().date().isoformat()
    ids = {r[0] for r in con.execute(
        "SELECT project_id FROM drone_projects WHERE drone_id=? AND (start_date IS NULL OR start_date<=?)"
        " AND (end_date IS NULL OR end_date>=?)", (d["id"], today, today))}
    return ids or ({d["default_project_id"]} if d["default_project_id"] else set())


def can_edit_drone_details(con, d):
    """Admins; managers of a project the aircraft is in now; the person linked as its manager."""
    if g.user["is_admin"] or (d["manager_id"] and d["manager_id"] == g.user["id"]):
        return True
    return any(role_on(con, pid) == "manager" for pid in drone_current_projects(con, d))


def date_from_name(con, log_id):
    """A log whose clock gives no date (unset, 1980, far future) takes a date written in its file name or upload
    folder (date_suggest.date_in_name: 2026-11-18, 20261118, 26_11_18, from the file name up), as if that suggestion
    were accepted, with the reason as the note. Only that: a GCS match or dated neighbours stay suggestions, a log
    with a date override or an estimated date is left alone. Returns the date set, or None."""
    row = con.execute("SELECT name, start_utc, date_override FROM logs WHERE id=?", (log_id,)).fetchone()
    if row is None or row["date_override"] or not clock_implausible(row["start_utc"]):
        return None
    found = date_suggest.date_in_name(row["name"], clock_implausible)
    if not found:
        return None
    day, part = found
    file = (row["name"] or "").replace("\\", "/").rpartition("/")[2]
    where = "file name" if part == file else f"folder name {part}"
    con.execute("UPDATE logs SET date_override=?, date_override_by=NULL, date_override_note=? WHERE id=?",
                (day, f"automatically from the date in the {where}", log_id))
    redo_undated_projects(con, log_id=log_id)
    assign_log_flights(con, log_id)
    return day


def visible_editable_flight(con, flight_id):
    row = con.execute(
        "SELECT f.id, f.project_id, l.id AS log_id, l.project_id AS log_project_id, l.uploaded_by"
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id WHERE f.id=?",
        (flight_id,)).fetchone()
    if row is None:
        return None, "missing"
    where, params = flight_own_clause()
    seen = con.execute(
        "SELECT f.id FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id"
        f" WHERE f.id=? AND {where}", (flight_id, *params)).fetchone()
    if seen is None:
        return None, "missing"
    if not can_edit_flight_project(con, row):
        return None, "forbidden"
    return row, None


def parse_place_id(con, raw):
    """A location id from a request: the id, None for empty/null, or False when there is no such location."""
    if raw in (None, ""):
        return None
    try:
        place_id = int(raw)
    except (TypeError, ValueError):
        return False
    return place_id if con.execute("SELECT 1 FROM places WHERE id=?", (place_id,)).fetchone() else False


def notify_new_admin(con, user_id, actor):
    """Security notice when an account becomes an administrator (mail.notify_security; cannot be turned off)."""
    u = con.execute("SELECT username, display_name, email FROM users WHERE id=?", (user_id,)).fetchone()
    who = (actor["display_name"] or actor["username"]) + f" ({actor['username']})" if actor else "the command line on the server"
    name = u["display_name"] or u["username"]
    mail.notify_security(con, f"Security notice: {name} is now an administrator",
                         f"{name} (username {u['username']}, email {u['email'] or '-'}) became an administrator of"
                         f" {branding.site_name()}.\nBy: {who}\nAt: {now()}\n\nIf this was not intended, remove the rights"
                         " on the People page and check the account's API keys.", f"/people/{user_id}", skip=user_id)


# ---------------------------------------------------------------------------------------------------------------------
# Queries
# ---------------------------------------------------------------------------------------------------------------------
def current_version():
    if "PARSER_VERSION" not in app.config:
        app.config["PARSER_VERSION"] = parser_version()
    return app.config["PARSER_VERSION"]


def expected_parser_version(parser_name):
    if parser_name == mav_parse.PARSER_NAME:
        return mav_parse.PARSER_VERSION
    if parser_name == mav_parse.BLACKBOX_PARSER_NAME:
        return mav_parse.BLACKBOX_PARSER_VERSION
    return current_version()


# File clocks before this year are treated as missing (Unix epoch 1970 / GPS epoch 1980).
CLOCK_MIN_YEAR = 1990
_UTC_KEYS = {
    "utc", "takeoff_utc", "landing_utc", "start_utc", "first_data_utc", "end_utc", "first_utc", "last_utc",
}


# The usual stored form; fromisoformat parses it about ten times faster than strptime, with the same result.
_PLAIN_ISO = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?")


def parse_iso_utc(iso):
    """Parse an API/parser UTC string to a timezone-aware datetime, or None."""
    if not iso or not isinstance(iso, str):
        return None
    return _parse_iso_utc(iso)


@functools.lru_cache(maxsize=1 << 16)  # the logbook parses the same few thousand times on every rebuild
def _parse_iso_utc(iso):
    s = iso.strip()
    if s.endswith("Z"):
        s = s[:-1]
    if _PLAIN_ISO.fullmatch(s):
        try:
            return datetime.fromisoformat(s).replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    if "." in s:
        try:
            return datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%f").replace(tzinfo=timezone.utc)
        except ValueError:
            s = s.split(".", 1)[0]
    try:
        return datetime.strptime(s[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
    except ValueError:
        try:
            return datetime.strptime(s[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except ValueError:
            return None


def clock_implausible(start_utc):
    """Reject missing/epoch calendar dates and clocks more than a day in the future."""
    dt = parse_iso_utc(start_utc)
    return dt is None or dt.year < CLOCK_MIN_YEAR or dt > datetime.now(timezone.utc) + timedelta(days=1)


def parse_date_override(raw):
    """Return YYYY-MM-DD, None to clear, or False if the value is not a usable date."""
    if raw in (None, ""):
        return None
    if not isinstance(raw, str):
        return False
    try:
        d = datetime.strptime(raw.strip(), "%Y-%m-%d").date()
    except ValueError:
        return False
    today = datetime.now(timezone.utc).date()
    if d.year < CLOCK_MIN_YEAR or d.year > today.year + 1:
        return False
    return d.isoformat()


def clock_shift_days(start_utc, date_override):
    """Days to add so the file clock's date becomes date_override. 0 if it cannot be shifted."""
    if not date_override:
        return 0
    dt = parse_iso_utc(start_utc)
    if dt is None:
        return 0
    try:
        target = datetime.strptime(date_override, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        return 0
    start_date = datetime(dt.year, dt.month, dt.day, tzinfo=timezone.utc)
    return (target - start_date).days


def same_day_flights(con, flight_id, any_aircraft=False):
    """Visible (not hidden) flights on the same date as this flight, as the logbook shows it (takeoff UTC date after the
    log's date correction), in takeoff order: (aircraft name, date, [flight ids]). Only flights of its fleet aircraft,
    or with any_aircraft every flight that day. None when the flight has no date (or, per aircraft, no fleet aircraft)."""
    def takeoff(row):
        return shift_iso(row["takeoff_utc"], clock_shift_days(row["start_utc"], row["date_override"])) or ""

    def day(row):
        return takeoff(row)[:10] or None
    row = con.execute("SELECT a.drone_id, d.name, f.takeoff_utc, l.start_utc, l.date_override FROM flights f"
                      " JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
                      " LEFT JOIN drones d ON d.id=a.drone_id WHERE f.id=?", (flight_id,)).fetchone()
    date = day(row) if row else None
    if not date or not (any_aircraft or row["drone_id"]):
        return None
    # candidates by SQL (same raw date, or a corrected log near that date), the exact date in Python
    rows = con.execute(
        "SELECT f.id, f.takeoff_utc, l.start_utc, l.date_override FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
        " JOIN logs l ON l.id=a.log_id WHERE (? OR a.drone_id=?) AND f.hidden=0 AND f.takeoff_utc IS NOT NULL"
        " AND ((l.date_override IS NULL AND f.takeoff_utc LIKE ? || '%')"
        "  OR l.date_override BETWEEN date(?, '-1 day') AND date(?, '+1 day'))"
        " ORDER BY f.id", (int(any_aircraft), row["drone_id"], date, date, date)).fetchall()
    return row["name"], date, [r["id"] for r in sorted(rows, key=takeoff) if day(r) == date]


def entry_partner_flights(con, flight_id):
    """The other source flights of this flight's logbook entry (e.g. the GCS log next to the onboard log). When the
    logbook cannot be built (its error is shown on the flight page), the flight's own files are still listed."""
    try:
        rows = logbook_rows(copy=False)
    except HTTPException:
        return []
    entry = next((r for r in rows if any(s["flight_id"] == flight_id for s in r["sources"])), None)
    return [s["flight_id"] for s in entry["sources"] if s["flight_id"] != flight_id] if entry else []


def flights_on_dates(con, dates):
    """Not hidden flights whose logbook date (takeoff UTC date after the log's date correction) is one of `dates`:
    [(flight id, takeoff timestamp, landing timestamp, date)] in takeoff order. Used to match files to flights."""
    found = {}
    for date in sorted(set(dates)):
        for r in con.execute(
                "SELECT f.id, f.takeoff_utc, f.landing_utc, f.duration_s, l.start_utc, l.date_override FROM flights f"
                " JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id WHERE f.hidden=0"
                " AND f.takeoff_utc IS NOT NULL AND ((l.date_override IS NULL AND f.takeoff_utc LIKE ? || '%')"
                "  OR l.date_override BETWEEN date(?, '-1 day') AND date(?, '+1 day'))", (date, date, date)):
            days = clock_shift_days(r["start_utc"], r["date_override"])
            takeoff = shift_iso(r["takeoff_utc"], days)
            begin, landing = parse_iso_utc(takeoff), parse_iso_utc(shift_iso(r["landing_utc"], days))
            if begin is None or takeoff[:10] != date:
                continue
            start = begin.timestamp()
            end = landing.timestamp() if landing else start + (r["duration_s"] or 0)
            found[r["id"]] = (r["id"], start, max(end, start), date)
    return sorted(found.values(), key=lambda w: (w[1], w[0]))


def shift_iso(iso, days):
    if not iso or not days:
        return iso
    dt = parse_iso_utc(iso)
    if dt is None:
        return iso
    try:
        out = dt + timedelta(days=days)
    except OverflowError:  # a damaged log with times thousands of years apart
        return iso
    frac = ""
    if isinstance(iso, str) and "." in iso:
        tail = iso.rsplit(".", 1)[-1].rstrip("Z")
        width = len(tail) if tail.isdigit() else 3
        frac = "." + f"{out.microsecond:06d}"[:width]
    return out.strftime("%Y-%m-%dT%H:%M:%S") + frac + "Z"


def apply_clock_to_obj(obj, days):
    """Shift utc / *_utc string fields in a dict or list. Skips upload/parse timestamps."""
    if not days or obj is None:
        return obj
    if isinstance(obj, list):
        for item in obj:
            apply_clock_to_obj(item, days)
        return obj
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in _UTC_KEYS and isinstance(v, str):
                obj[k] = shift_iso(v, days)
            elif isinstance(v, (dict, list)):
                apply_clock_to_obj(v, days)
    return obj


def apply_row_clock(r):
    """Set date_ok and shift takeoff/landing times on a logbook/flight dict using that log's override."""
    raw_start = r.get("log_start_utc") if r.get("log_start_utc") is not None else r.get("start_utc")
    override = r.get("date_override")
    r["date_estimated"] = bool(r.get("date_estimated")) and not bool(override)
    r["date_ok"] = bool(override) or not clock_implausible(raw_start)
    days = clock_shift_days(raw_start, override)
    if days:
        r["takeoff_utc"] = shift_iso(r.get("takeoff_utc"), days)
        r["landing_utc"] = shift_iso(r.get("landing_utc"), days)
        apply_clock_to_obj(r.get("takeoff"), days)
        apply_clock_to_obj(r.get("landing"), days)
    return r


def log_timing(row):
    timing = json.loads(row["timing"]) if row["timing"] else None
    if row["date_override"]:
        timing = dict(timing or {})
        timing["parsed_source"] = timing.get("source")
        timing["parsed_status"] = timing.get("status")
        timing["status"] = "manual"
        timing["estimated"] = False
        timing["source"] = "manual"
        timing["effective_start_utc"] = shift_iso(
            row["start_utc"], clock_shift_days(row["start_utc"], row["date_override"]))
    return timing


def log_dict(row):
    d = dict(row)
    d["timing"] = log_timing(row)
    raw_start = d.get("start_utc")
    override = d.get("date_override")
    d["date_estimated"] = bool(d.get("date_estimated")) and not bool(override)
    d["date_ok"] = bool(override) or not clock_implausible(raw_start)
    days = clock_shift_days(raw_start, override)
    if days:
        for k in ("start_utc", "first_data_utc", "end_utc"):
            d[k] = shift_iso(d.get(k), days)
    d["outdated"] = d["status"] == "done" and d["parser_version"] != expected_parser_version(d.get("parser_name"))
    d["has_log"] = d.pop("log_path") is not None
    d.pop("data_path", None)
    d.pop("paths_file", None)
    return d


def uploader_clause(alias=""):
    """SQL: the current user uploaded this log, first or as a co-uploader (log_uploaders)."""
    return (f"({alias}uploaded_by=? OR EXISTS (SELECT 1 FROM log_uploaders x"
            f" WHERE x.log_id={alias}id AND x.user_id=?))", (g.user["id"], g.user["id"]))


def is_uploader(con, log_id, uploaded_by):
    return uploaded_by == g.user["id"] or con.execute(
        "SELECT 1 FROM log_uploaders WHERE log_id=? AND user_id=?", (log_id, g.user["id"])).fetchone() is not None


def own_clause(alias=""):
    """Logs this user may see. Admins see every log. Others see their projects' logs and every log they uploaded,
    first or as a co-uploader: having the file is evidence enough to see it."""
    if g.user["is_admin"]:
        return "1=1", ()
    uploaded, uploaded_params = uploader_clause(alias)
    return (f"({alias}project_id IN (SELECT project_id FROM project_members WHERE user_id=?) OR {uploaded})",
            (g.user["id"], *uploaded_params))


def has_logbook(con):
    """Whether this user's Logbook has anything to show: a log they may see (own_clause) or a paper record of one of
    their projects (admins: any). Without one, the menu shows Projects in its place and moves Logbook to Directory."""
    where, params = own_clause()
    if con.execute(f"SELECT 1 FROM logs WHERE {where} LIMIT 1", params).fetchone():
        return True
    if g.user["is_admin"]:
        return con.execute("SELECT 1 FROM flight_records LIMIT 1").fetchone() is not None
    return con.execute("SELECT 1 FROM flight_records WHERE project_id IN"
                       " (SELECT project_id FROM project_members WHERE user_id=?) LIMIT 1", (g.user["id"],)).fetchone() is not None


def project_arg_clause(alias=""):
    """Optional ?project= filter. 'none' is logs that are not in a project."""
    pid = request.args.get("project")
    if pid == "none":
        return f"{alias}project_id IS NULL", ()
    if pid and str(pid).isdigit():
        return f"{alias}project_id = ?", (int(pid),)
    return "1=1", ()


def list_clause(alias=""):
    where, params = own_clause(alias)
    extra, extra_params = project_arg_clause(alias)
    if extra != "1=1":
        return f"({where}) AND ({extra})", params + extra_params
    return where, params


def flight_project_expr():
    return "COALESCE(f.project_id, l.project_id)"


def flight_own_clause():
    """Flights this user may see, using the flight project when set and otherwise the log's project."""
    if g.user["is_admin"]:
        return "1=1", ()
    expr = flight_project_expr()
    uploaded, uploaded_params = uploader_clause("l.")
    return (f"({expr} IN (SELECT project_id FROM project_members WHERE user_id=?) OR {uploaded})",
            (g.user["id"], *uploaded_params))


def flight_list_clause():
    where, params = flight_own_clause()
    pid = request.args.get("project")
    expr = flight_project_expr()
    if pid == "none":
        return f"({where}) AND {expr} IS NULL", params
    if pid and str(pid).isdigit():
        return f"({where}) AND {expr} = ?", params + (int(pid),)
    return where, params


def role_on(con, project_id):
    if g.user["is_admin"]:
        return "full"
    if project_id is None:
        return None
    row = con.execute("SELECT role FROM project_members WHERE project_id=? AND user_id=?",
                      (project_id, g.user["id"])).fetchone()
    return row["role"] if row else None


def can_upload_any(con):
    """True if this user may drop logs (project is assigned after parsing)."""
    if g.user["is_admin"]:
        return True
    return con.execute(
        "SELECT 1 FROM project_members WHERE user_id=? AND role IN ('add','edit','full','manager') LIMIT 1",
        (g.user["id"],)).fetchone() is not None


def can_delete_log(con, row):
    if g.user["is_admin"]:
        return True
    if row["project_id"] is None:
        return row["uploaded_by"] == g.user["id"]
    return role_on(con, row["project_id"]) in FULL_ROLES


def can_edit_log_date(con, row):
    """Admin, Edit or more on the log's project, or the uploader when the log has no project."""
    if g.user["is_admin"] or row["project_id"] is None:
        return can_delete_log(con, row)
    return role_on(con, row["project_id"]) in EDIT_ROLES


def can_set_log_date(con, log_row):
    """True if this user may type a calendar date for the log (same people who can edit a logbook row)."""
    if can_edit_log_date(con, log_row):
        return True
    for f in con.execute(
            "SELECT f.project_id, l.project_id AS log_project_id, l.uploaded_by, l.id AS log_id"
            " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id"
            " WHERE l.id=?", (log_row["id"],)):
        if can_edit_flight_project(con, f):
            return True
    return False


def effective_flight_project(row):
    if row["project_id"] is not None:
        return row["project_id"]
    return row["log_project_id"] if "log_project_id" in row.keys() else None


def can_reparse_log(con, log_row):
    """Who may set the log's date, and whoever uploaded it."""
    return is_uploader(con, log_row["id"], log_row["uploaded_by"]) or can_set_log_date(con, log_row)


def can_edit_flight_project(con, row):
    if g.user["is_admin"]:
        return True
    pid = effective_flight_project(row)
    if pid is None:
        return is_uploader(con, row["log_id"], row["uploaded_by"]) if "log_id" in row.keys() \
            else row["uploaded_by"] == g.user["id"]
    return role_on(con, pid) in EDIT_ROLES


def visible_log(con, log_id, columns="*"):
    """Fetch a log row the current user may see, or 404 (also for other users' logs)."""
    where, params = own_clause()
    row = con.execute(f"SELECT {columns} FROM logs WHERE id=? AND {where}", (log_id, *params)).fetchone()
    if row is None:
        abort(404)
    return row


SAME_FLIGHT_SLACK_S = 60
TYPE_ORDER = {"onboard_sd": 0, "px4_ulog": 0, "ardupilot": 0, "betaflight": 0, "indiflight": 0,
              "blackbox": 0, "gcs": 1, "mavlink_tlog": 1}


_FRACTION_ISO_Z = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{1,6}Z")


def _ts(iso):
    try:
        if _FRACTION_ISO_Z.fullmatch(iso):
            return datetime.fromisoformat(iso[:-1]).replace(tzinfo=timezone.utc).timestamp()
        return datetime.strptime(iso, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc).timestamp()
    except (TypeError, ValueError):
        return None


def _type_of(r):
    t = r.get("log_type")
    if t in TYPE_ORDER:
        return t
    return "onboard_sd" if (r.get("log_name") or "").endswith("_SD.data") else "gcs"  # logs parsed before types existed


def _same_aircraft(a, b):
    """The SD log only knows the airframe name, the GCS log the (often differently spelled) configuration name,
    so accept similar names, or the same ac_id when both takeoffs are close together."""
    if a["name"] == b["name"] or difflib.SequenceMatcher(None, a["name"], b["name"]).ratio() >= 0.8:
        return True
    if a["ac_id"] is None or a["ac_id"] != b["ac_id"] or None in (a["lat"], b["lat"]):
        return False
    return _km(a["lat"], a["lon"], b["lat"], b["lon"]) <= 2


def _same_board(a, b):
    """The same autopilot recorded both. The board ID of a simulation is that of the PC, which can run several."""
    return bool(a.get("board") and a["board"] == b.get("board")
                and not any((f.get("simulation") or {}).get("detected") for f in (a, b)))


def _km(lat1, lon1, lat2, lon2):
    dx = math.radians(lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2))
    return 6371 * math.hypot(dx, math.radians(lat2 - lat1))


def _interval_match_rank(start, end, other_start, other_end):
    """Actual overlap wins over slack; then prefer aligned takeoff and landing."""
    overlaps = min(end, other_end) >= max(start, other_start)
    return (not overlaps, abs(start - other_start) + abs(end - other_end))


def _same_type_overlap(start, end, other_start, other_end):
    """Two recordings of the same type (two SD logs, two ground stations) only describe one flight when they cover
    the same time: at least half of the shorter one, with 1 s for timestamp rounding. Back-to-back logs (a restart,
    a battery swap, consecutive PX4 files) are separate flights, even when the gap is within the merge slack."""
    end, other_end = end if end is not None else start, other_end if other_end is not None else other_start
    overlap = min(end, other_end) - max(start, other_start)
    return overlap >= 0.5 * min(end - start, other_end - other_start) - 1


def undated_takeoff(f):
    return f.get("takeoff_utc") is not None and clock_implausible(f["takeoff_utc"])


def better_gcs_track(onboard, candidate):
    """Only override SD for a substantially denser, nearly complete GCS track."""
    base, quality = onboard.get("track_quality"), candidate.get("track_quality")
    duration = onboard.get("duration_s") or 0
    if base is None or quality is None or quality.get("count", 0) < 3 or duration <= 0:
        return False
    start, other_start = _ts(onboard["takeoff_utc"]), _ts(candidate["takeoff_utc"])
    if start is None or other_start is None:
        return False
    offset = other_start - start
    coverage = min(duration, offset + quality["last_s"]) - max(0, offset + quality["first_s"])
    if coverage < 0.9 * duration:
        return False
    if base["count"] < 2:
        return quality["max_gap_s"] <= 0.1 * duration
    base_span = base["last_s"] - base["first_s"]
    span = quality["last_s"] - quality["first_s"]
    return (quality["count"] / span >= 4 * base["count"] / base_span
            and base["median_gap_s"] - quality["median_gap_s"] >= 1
            and quality["max_gap_s"] <= base["max_gap_s"])


def stopped_early(lead, other):
    """The lead recording misses the last part of the flight (e.g. full storage), which the other one has."""
    duration, longer = lead["duration_s"] or 0, other["duration_s"] or 0
    return bool(other["landed"]) and longer - duration > 60 and duration < 0.8 * longer


def _flown_again(lead, other, groups):
    """Another flight of the aircraft was recorded after the lead's landing and before the other's: then the other
    is one ground station recording of several flights, not a longer recording of this one."""
    landing, last = _ts(lead["landing_utc"]), _ts(other["landing_utc"])
    if landing is None or last is None:
        return True
    return any(landing <= start < last
               and (f["drone_id"] == lead["drone_id"] if lead["drone_id"] is not None
                    else f["aircraft"] == lead["aircraft"] or _same_board(f, lead))
               for group in groups if all(f is not lead for f in group["flights"])
               for f in group["flights"] if (start := _ts(f["takeoff_utc"])) is not None)


def merge_sources(flights, decisions=None):
    """Merge the same flight recorded by an onboard SD log and a ground station (GCS) log into one entry.

    Two flights are the same when they belong to the same aircraft (or have the same autopilot board), their
    takeoff-landing intervals overlap (with a small slack) and they come from different logs; two recordings of the
    same type must really overlap (_same_type_overlap). Each recording joins its best-matching partner.

    `decisions` maps frozenset({flight_id, flight_id}) to True (a person joined them) or False (split): joins are
    applied first, whatever the timing or names; a split pair never ends up in one group. The onboard log normally provides the flight data; the people and
    goal are taken from the first source that has them (GCS first, as the pre-flight messages are sent over the link).
    """
    # Score every compatible pair of recordings first and join the best-matching pairs first, so a source is not
    # taken by an earlier, worse partner just because that partner took off first.
    decisions = decisions or {}
    joined = {fid for pair, same in decisions.items() if same for fid in pair}
    items, ambiguous, groups = [], [], []

    def is_unresolved(f):
        """A shared name says nothing about the aircraft: only the board or a linked recording does."""
        return f.get("aircraft_ambiguous") and f["drone_id"] is None and f["flight_id"] not in joined

    for f in flights:
        f["log_type"] = _type_of(f)
        start = _ts(f["takeoff_utc"])
        end = _ts(f["landing_utc"]) or (start + (f["duration_s"] or 0) if start is not None else None)
        name = (f["aircraft"] or "").casefold()
        ident = {"name": name, "ac_id": f["ac_id"], "lat": f["takeoff_lat"], "lon": f["takeoff_lon"]}
        # An estimated date, or a takeoff on an unset clock (1980, no date entered), is meaningless for matching.
        if (f.get("date_estimated") or undated_takeoff(f)) and f["flight_id"] not in joined:
            groups.append({**ident, "start": start, "end": end, "logs": {f["log_id"]}, "flights": [f], "spans": []})
        elif is_unresolved(f) and (start is None or not f.get("board")):
            ambiguous.append((f, start, end, ident, None))
        elif start is None:
            groups.append({**ident, "start": None, "end": None, "logs": {f["log_id"]}, "flights": [f], "spans": []})
        else:
            items.append((f, start, end if end is not None else start, ident))
    items.sort(key=lambda item: item[1])
    edges, active = [], []
    for i, (f, start, end, ident) in enumerate(items):
        active = [k for k in active if items[k][2] + SAME_FLIGHT_SLACK_S >= start]
        for k in active:
            other, other_start, other_end, other_ident = items[k]
            if (decisions.get(frozenset((f["flight_id"], other["flight_id"]))) is not None
                    or f.get("date_estimated") or other.get("date_estimated")
                    or other["log_id"] == f["log_id"]
                    or bool((f.get("simulation") or {}).get("detected"))
                    != bool((other.get("simulation") or {}).get("detected"))
                    or None not in (f["drone_id"], other["drone_id"]) and f["drone_id"] != other["drone_id"]
                    or f["log_type"] == other["log_type"]
                    and not _same_type_overlap(start, end, other_start, other_end)
                    or not _same_board(other, f)
                    and (is_unresolved(other) or is_unresolved(f) or not _same_aircraft(other_ident, ident))):
                continue
            edges.append((_interval_match_rank(start, end, other_start, other_end), k, i))
        active.append(i)
    root = list(range(len(items)))
    members = {i: [i] for i in range(len(items))}

    def find(i):
        while root[i] != i:
            root[i] = root[root[i]]
            i = root[i]
        return i

    index = {f["flight_id"]: i for i, (f, *_rest) in enumerate(items)}
    forced = [(None, index[x], index[y]) for pair, same in decisions.items() if same
              for x, y in [sorted(pair)] if x in index and y in index]
    for rank, k, i in forced + sorted(edges):
        a, b = find(k), find(i)
        if a == b:
            continue
        both = members[a] + members[b]
        if (len({items[m][0]["log_id"] for m in both}) < len(both)
                or len({items[m][0]["drone_id"] for m in both} - {None}) > 1
                or any(decisions.get(frozenset((items[x][0]["flight_id"], items[y][0]["flight_id"]))) is False
                       for x in members[a] for y in members[b])
                or rank is not None and any(
                    items[x][0]["log_type"] == items[y][0]["log_type"]
                    and not _same_type_overlap(items[x][1], items[x][2], items[y][1], items[y][2])
                    for x in members[a] for y in members[b])):
            continue
        root[b] = a
        members[a] = both
        del members[b]
    for indexes in members.values():
        indexes.sort()
        if all(is_unresolved(items[m][0]) for m in indexes):  # a linked recording may still say which aircraft
            ambiguous.extend((*items[m], indexes[0]) for m in indexes)
            continue
        first = items[indexes[0]]
        groups.append({**first[3], "start": min(items[m][1] for m in indexes), "end": max(items[m][2] for m in indexes),
                       "logs": {items[m][0]["log_id"] for m in indexes}, "flights": [items[m][0] for m in indexes],
                       "spans": [(items[m][0]["log_type"], items[m][1], items[m][2]) for m in indexes]})

    def linked_candidates(f, start, end, ident):
        """The groups with a linked ground recording that can be the flight of unresolved recording f, each with its
        rank; those within the slack only count when none really overlaps."""
        candidates = []
        if f["log_type"] == "onboard_sd" and start is not None and valid_gps_location(ident["lat"], ident["lon"]):
            for group in groups:
                if (group["start"] is None or group["end"] is None
                        or start > group["end"] + SAME_FLIGHT_SLACK_S
                        or (end or start) < group["start"] - SAME_FLIGHT_SLACK_S
                        or f["log_id"] in group["logs"]
                        or any(o.get("date_estimated") or undated_takeoff(o) for o in group["flights"])
                        or any(decisions.get(frozenset((f["flight_id"], o["flight_id"]))) is False
                               for o in group["flights"])
                        or any(t == f["log_type"] and not _same_type_overlap(start, end, s, e)
                               for t, s, e in group.get("spans", []))):
                    continue
                group_rank = None
                for source in group["flights"]:
                    if source["log_type"] != "gcs" or source["drone_id"] is None:
                        continue
                    if bool((f.get("simulation") or {}).get("detected")) != bool(
                            (source.get("simulation") or {}).get("detected")):
                        continue
                    other_start = _ts(source["takeoff_utc"])
                    other_end = _ts(source["landing_utc"]) or (
                        other_start + (source["duration_s"] or 0) if other_start is not None else None)
                    if (other_start is not None and other_end is not None
                            and start <= other_end + SAME_FLIGHT_SLACK_S
                            and (end or start) >= other_start - SAME_FLIGHT_SLACK_S
                            and f["ac_id"] is not None and f["ac_id"] == source["ac_id"]
                            and valid_gps_location(source["takeoff_lat"], source["takeoff_lon"])
                            and _km(ident["lat"], ident["lon"], source["takeoff_lat"], source["takeoff_lon"]) <= 2):
                        rank = _interval_match_rank(start, end, other_start, other_end)
                        if group_rank is None or rank < group_rank:
                            group_rank = rank
                if group_rank is not None:
                    candidates.append((group, group_rank))
        return [candidate for candidate in candidates if not candidate[1][0]] or candidates

    def best_rank(item):
        return min((rank for _, rank in linked_candidates(*item[:4])), default=(True, math.inf))

    board_groups = {}  # recordings of one flight by the same board, without a linked recording
    # The best match first: a short hop just before takeoff must not take the ground recording of the real flight.
    for f, start, end, ident, board_group in sorted(ambiguous, key=best_rank):
        candidates = linked_candidates(f, start, end, ident)
        if len(candidates) == 1:
            home = candidates[0][0]
            home["flights"].append(f)
            home["logs"].add(f["log_id"])
            home.setdefault("spans", []).append((f["log_type"], start, end))
        elif board_group in board_groups:
            home = board_groups[board_group]
            home["start"], home["end"] = min(home["start"], start), max(home["end"], end)
            home["logs"].add(f["log_id"])
            home["flights"].append(f)
            home["spans"].append((f["log_type"], start, end))
        else:
            # Unresolved generic names must not acquire identity through another generic recording.
            home = {**ident, "start": start, "end": end, "logs": {f["log_id"]}, "flights": [f],
                    "spans": [(f["log_type"], start, end)] if start is not None else []}
            groups.append(home)
            if board_group is not None:
                board_groups[board_group] = home

    out = []
    for group in groups:
        # Prefer the longest onboard recording unless GCS has a clearly better, complete track.
        fl = sorted(sorted(group["flights"], key=lambda r: r["takeoff_utc"] or ""),
                    key=lambda r: (TYPE_ORDER[r["log_type"]], -(r["duration_s"] or 0)))
        original_order = fl
        selected = None
        if fl[0]["log_type"] == "onboard_sd":
            candidates = [o for o in fl[1:] if o["log_type"] == "gcs" and better_gcs_track(fl[0], o)]
            if candidates:
                selected = max(candidates, key=lambda o: o["track_quality"]["count"] /
                               (o["track_quality"]["last_s"] - o["track_quality"]["first_s"]))
                fl = [selected] + [o for o in fl if o is not selected]
        main = dict(fl[0])
        main.pop("board", None)  # only for the matching above
        main["source_selection_reason"] = (
            "GCS selected: substantially denser or previously missing GPS track, covering at least 90% of the SD flight."
            if selected else None)
        main["date_estimated"] = any(o.get("date_estimated") for o in fl)
        assessed = [o["simulation"] for o in fl if o.get("simulation") is not None]
        if assessed:
            main["simulation"] = {
                "detected": any(s["detected"] for s in assessed),
                "evidence": sorted({reason for s in assessed for reason in s["evidence"]}),
            }
        main["aircraft"] = next((o["aircraft"] for o in reversed(original_order) if o["log_type"] == "gcs"), main["aircraft"])
        identity = next((o for o in original_order if o["drone_id"] is not None), None)
        if identity is not None:
            for key in ("aircraft", "drone_id", "aircraft_uid"):
                main[key] = identity[key]
        if effective_flight_project(main) is None and main.get("project_source") != "manual":
            # like the aircraft: the project of another recording of this flight (e.g. a linked GCS log)
            donor = next((o for o in original_order if effective_flight_project(o) is not None), None)
            if donor is not None:
                main["project_id"] = effective_flight_project(donor)
        if selected is None:
            if main["landed"]:
                longer = [o for o in fl[1:] if stopped_early(fl[0], o) and not _flown_again(fl[0], o, groups)]
                donor = max(longer, key=lambda o: o["duration_s"], default=None)
            else:
                donor = next((o for o in fl[1:] if o["landed"]), None)
            if donor:
                for k in ("landing_utc", "landing_lat", "landing_lon", "landing_voltage_v", "landing",
                          "duration_s", "distance_m", "from_takeoff_m", "max_from_takeoff_m", "landed"):
                    main[k] = donor[k]
        for role in ROLES + ("goal",):
            main[role] = next((o[role] for o in sorted(original_order, key=lambda r: -TYPE_ORDER[r["log_type"]]) if (o[role] or "").strip()), main[role])
        for role in ROLES:
            key = role + "_user_id"
            main[key] = next((o[key] for o in sorted(original_order, key=lambda r: -TYPE_ORDER[r["log_type"]]) if o.get(key)), main.get(key))
        main["comment"] = next((o["comment"] for o in sorted(original_order, key=lambda r: -TYPE_ORDER[r["log_type"]]) if (o.get("comment") or "").strip()), main.get("comment"))
        if selected is None:
            for key in ("distance_m", "from_takeoff_m", "max_from_takeoff_m"):
                main[key] = next((o[key] for o in fl if o.get(key) is not None), main.get(key))
        main["sources"] = [{"log_id": o["log_id"], "log_type": o["log_type"], "log_name": o["log_name"], "flight_id": o["flight_id"],
                            "has_log": bool(o["has_log"]), "takeoff_utc": o["takeoff_utc"], "duration_s": o["duration_s"],
                            "uploaded_by_name": o["uploaded_by_name"], "size_bytes": o.get("size_bytes")} for o in fl]
        main["aircraft_identity_inferred"] = any(o.get("aircraft_ambiguous") and o["drone_id"] is None for o in fl) and identity is not None
        out.append(main)
    out.sort(key=lambda r: (r["takeoff_utc"] or "", r["flight_id"]), reverse=True)
    return out


def logbook_response(key, options, payload):
    """A JSON response made from the logbook read model (payload() gives its data), kept as finished (and possibly
    gzipped) bytes next to the read model until the database changes: serializing and compressing thousands of rows
    takes longest."""
    gz = request.accept_encodings.best_match(("gzip", "identity")) == "gzip"
    body_key = key and key + (*options, gz)
    body = logbook_cached(body_key)
    if body is None:
        response = gzip_json(jsonify(payload()))
        logbook_store(body_key, response.get_data())
        return response
    g.setdefault("server_timing", []).append(("logbook", "response cached", 0.0))
    response = Response(body, mimetype="application/json")
    response.vary.add("Accept-Encoding")
    if gz and body[:2] == b"\x1f\x8b":
        response.headers["Content-Encoding"] = "gzip"
    return response


def gzip_json(response, minimum=1024):
    """Compress a large JSON response for clients that accept gzip (the proxy usually does not compress JSON)."""
    response.vary.add("Accept-Encoding")
    if request.accept_encodings.best_match(("gzip", "identity")) == "gzip":
        body = response.get_data()
        if len(body) >= minimum:
            compressed = gzip.compress(body, compresslevel=5, mtime=0)
            if len(compressed) < len(body):
                response.set_data(compressed)
                response.headers["Content-Encoding"] = "gzip"
    return response


LINK_GAP_WARNING_S = 3
LINK_UPLINK_GAP_WARNING_S = 10  # the uplink can be quiet for several seconds when the ground sends little
LINK_ERROR_WARNING_PCT = 5
LINK_MAX_KEYS = ("max_ping_ms", "longest_gap_s", "error_pct", "longest_uplink_gap_s", "uplink_error_pct")
LINK_MIN_KEYS = ("min_rssi_dbm", "min_rssi_ac_dbm")


def merge_links(links):
    """One datalink summary from the recordings of a flight (GCS: ground station reports; SD: the aircraft's
    DATALINK_REPORT): the worst value of each, counts added, the mean ping weighted by its reports."""
    links = [link for link in links if link]
    if len(links) < 2:
        return links[0] if links else None
    out = {}
    for key in LINK_MAX_KEYS + LINK_MIN_KEYS:
        values = [link[key] for link in links if isinstance(link.get(key), (int, float))]
        out[key] = (max if key in LINK_MAX_KEYS else min)(values) if values else None
    for key in ("reports", "uplink_reports"):
        out[key] = sum(link.get(key) or 0 for link in links)
    pings = [(link["mean_ping_ms"], link.get("reports") or 1) for link in links
             if isinstance(link.get("mean_ping_ms"), (int, float))]
    out["mean_ping_ms"] = sum(p * n for p, n in pings) / sum(n for _, n in pings) if pings else None
    return out


def link_warning(link):
    """Short text when the datalink had a long dropout or many bad frames during the flight, else None."""
    link = link or {}
    number = lambda key: link.get(key) if isinstance(link.get(key), (int, float)) else None
    problems = []
    if (gap := number("longest_gap_s")) is not None and gap >= LINK_GAP_WARNING_S:
        problems.append(f"no datalink for {gap:.1f} s")
    if (errors := number("error_pct")) is not None and errors >= LINK_ERROR_WARNING_PCT:
        problems.append(f"{errors:.0f}% bad frames")
    if (gap := number("longest_uplink_gap_s")) is not None and gap >= LINK_UPLINK_GAP_WARNING_S:
        problems.append(f"no uplink for {gap:.0f} s")
    if (errors := number("uplink_error_pct")) is not None and errors >= LINK_ERROR_WARNING_PCT:
        problems.append(f"{errors:.0f}% bad uplink frames")
    return ", ".join(problems) or None


def server_requests():
    """The request timings of this process for the Server tab: the routes that took the most time in all, with
    their count, average, slowest and how many were slow, and the last slow requests."""
    with _busy_lock:
        routes = [dict(route=k, count=v[0], average=round(v[1] / v[0], 3), slowest=round(v[2], 3), slow=v[3],
                       total=v[1]) for k, v in REQUEST_STATS["routes"].items()]
        slow = list(REQUEST_STATS["slow"])
    routes.sort(key=lambda r: -r["total"])
    for r in routes:
        del r["total"]
    return dict(since=REQUEST_STATS["since"], slow_ms=env_int("SLOW_REQUEST_MS"), routes=routes[:12], slow=slow)


def valid_gps_location(lat, lon):
    return db.valid_gps_location(lat, lon)


def backfill_gps_positions(con):
    """Read legacy paths once, outside requests; commit per log so interrupted upgrades resume."""
    legacy = "path_gz" in {r[1] for r in con.execute("PRAGMA table_info(flights)")}
    rows = con.execute(
        "SELECT f.id, f.takeoff_lat, f.takeoff_lon, f.landing_lat, f.landing_lon, f.path_idx,"
        " f.takeoff_time_s, f.duration_s, f.track_quality,"
        " a.log_id, l.paths_file" + (", f.path_gz" if legacy else "") +
        " FROM flights f JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
        " WHERE f.has_gps_position IS NULL OR f.track_quality IS NULL ORDER BY a.log_id, f.id").fetchall()
    if not rows:
        return
    print(f"Backfilling GPS/track summaries for {len(rows)} flights (one-time path check) ...", flush=True)
    last_log, paths = None, None
    try:
        for row in rows:
            if row["log_id"] != last_log:
                con.commit()
                last_log, paths = row["log_id"], None
            known = (valid_gps_location(row["takeoff_lat"], row["takeoff_lon"])
                     or valid_gps_location(row["landing_lat"], row["landing_lon"]))
            path = []
            if not known or row["track_quality"] is None:
                if row["paths_file"]:
                    if paths is None:
                        paths = db.unpack((STORAGE_DIR / row["paths_file"]).read_bytes()) or []
                    idx = row["path_idx"]
                    if idx is not None and 0 <= idx < len(paths):
                        path = paths[idx]
                if not path and legacy and row["path_gz"]:
                    path = db.unpack(row["path_gz"]) or []
                known = known or db.path_has_gps_position(path)
            quality = (json.dumps(db.track_quality(path, row["takeoff_time_s"], row["duration_s"]))
                       if row["track_quality"] is None else row["track_quality"])
            con.execute("UPDATE flights SET has_gps_position=COALESCE(has_gps_position,?), track_quality=? WHERE id=?",
                        (int(known), quality, row["id"]))
        con.commit()
    except (OSError, EOFError, ValueError, sqlite3.Error):
        con.rollback()
        app.logger.exception("GPS/track summary backfill failed at log %s; retry before serving overviews", last_log)
        raise
    print("GPS/track summary backfill complete.", flush=True)


def endpoint_location_fallback(row):
    """Infer display coordinates only; leave logged event objects and altitudes unchanged."""
    known = {end: valid_gps_location(row.get(end + "_lat"), row.get(end + "_lon"))
             for end in ("takeoff", "landing")}
    for end, other in (("takeoff", "landing"), ("landing", "takeoff")):
        row[end + "_location_inferred"] = not known[end] and known[other]
        if not known[end]:
            for axis in ("lat", "lon"):
                row[end + "_" + axis] = row.get(other + "_" + axis) if known[other] else None
    return any(known.values())


_LOGBOOK_CACHE = {}  # (database version, user, request options) -> rows; also (..., "body", options) -> bytes
_LOGBOOK_LOCK = threading.Lock()
_LOGBOOK_WATCH = {}  # DB_PATH -> connection that only reads the logbook version
# read models kept, plus as many logbook responses. All administrators share one (about 25 MB for 5000 flights);
# another user's holds only their projects, so it is much smaller. 8 meant that with a dozen people browsing,
# nearly every page rebuilt the logbook (about a second).
LOGBOOK_CACHE_SIZE = 32


def _database_version():
    """Changes whenever a committed write may change what the logbook shows (db.logbook_version, raised by triggers;
    unrelated writes such as API key use or sign-ins leave it alone); None when it cannot be watched."""
    if conn is not _file_conn or not os.path.isfile(DB_PATH):  # tests swap in their own (in-memory) connection
        return None
    with _LOGBOOK_LOCK:
        watch = _LOGBOOK_WATCH.get(DB_PATH)
        if watch is None:
            watch = _LOGBOOK_WATCH[DB_PATH] = sqlite3.connect(DB_PATH, check_same_thread=False)
        return db.logbook_version(watch)


def logbook_key(hidden=False, hide_unlinked=False):
    """Cache key of this user's logbook read model, or None when the database cannot be watched."""
    version = _database_version()
    if version is None:
        return None
    # administrators all see the same logbook: one read model for them, not one per administrator
    who = "admin" if g.user["is_admin"] else g.user["id"]
    return (version, datetime.now(timezone.utc).date(), who, bool(g.user["is_admin"]), bool(g.get("via_key")),
            hidden, hide_unlinked, request.args.get("project"))


def logbook_cached(key):
    with _LOGBOOK_LOCK:
        return _LOGBOOK_CACHE.get(key) if key is not None else None


def logbook_store(key, value):
    """Keep `value` until the database changes (or the day does), dropping the oldest entries beyond the limit."""
    if key is None:
        return
    with _LOGBOOK_LOCK:
        for old in [k for k in _LOGBOOK_CACHE if k[:2] != key[:2]]:
            del _LOGBOOK_CACHE[old]
        kind = isinstance(value, bytes)
        same = [k for k, v in _LOGBOOK_CACHE.items() if isinstance(v, bytes) == kind]
        for old in same[:max(0, len(same) - LOGBOOK_CACHE_SIZE + 1)]:
            del _LOGBOOK_CACHE[old]
        _LOGBOOK_CACHE[key] = value


_LOGBOOK_BUILDING = {}  # key -> [lock, users]: one build per key at a time


@contextlib.contextmanager
def _building(key):
    """Hold the build lock of `key`. A page asks for the logbook and its notices at once (Logbook, the incomplete and
    pre-flight notices); after a change each built the same read model in parallel, three times as slow."""
    if key is None:
        yield
        return
    with _LOGBOOK_LOCK:
        entry = _LOGBOOK_BUILDING.setdefault(key, [threading.RLock(), 0])
        entry[1] += 1
    try:
        with entry[0]:
            yield
    finally:
        with _LOGBOOK_LOCK:
            entry[1] -= 1
            if not entry[1]:
                _LOGBOOK_BUILDING.pop(key, None)


def logbook_rows(hidden=False, hide_unlinked=False, copy=True):
    """The logbook read model for this user (see build_logbook_rows), reused until anything in the database
    changes. Rows are shared between requests: each is copied for the caller, unless it only reads them (copy=False,
    which saves copying thousands of rows)."""
    started = time.perf_counter()
    key = logbook_key(hidden, hide_unlinked)
    rows = logbook_cached(key)
    hit = rows is not None
    if not hit:
        with _building(key):  # requests that need the same read model at once wait for one build
            rows = logbook_cached(key)
            hit = rows is not None
            if not hit:
                rows = build_logbook_rows(hidden, hide_unlinked)
                logbook_store(key, rows)
    g.setdefault("server_timing", []).append(
        ("logbook", "cached" if hit else "built", (time.perf_counter() - started) * 1000))
    return [dict(r) for r in rows] if copy else rows


def location_choices(con):
    """What apply_chosen_location needs: {"places": {id: (name, indoor, lat, lon)}, "projects": {id: place id}}."""
    places = {}
    for r in con.execute("SELECT id, name, indoor, shape FROM places"):
        try:
            lat, lon = home.place_centre(r["shape"])
        except (ValueError, KeyError, TypeError):
            lat = lon = None
        places[r["id"]] = (r["name"], bool(r["indoor"]), lat, lon)
    projects = {r["id"]: r["track_origin_place_id"] for r in con.execute(
        "SELECT id, track_origin_place_id FROM projects WHERE track_origin_place_id IS NOT NULL")}
    return {"places": places, "projects": projects}


def apply_chosen_location(r, chosen, has_gps, set_ids):
    """A location set by hand on the flight (any of its recordings; Edit flight) replaces the GPS one; a flight
    without a GPS location takes its project's default location. Both endpoints get that location and its centre
    (weather, maps), and indoor follows the location. The GPS path, distance and ranges stay as logged.
    r["location_source"]: gps | flight | project | None; r["location_gps"]: whether GPS gave a location."""
    r["location_gps"] = bool(has_gps)
    own = next((i for i in set_ids if i in chosen["places"]), None)
    pid = own if own is not None else None if has_gps else chosen["projects"].get(r.get("project_id"))
    if pid not in chosen["places"]:
        r["location_source"] = "gps" if has_gps else None
        return
    name, indoor, lat, lon = chosen["places"][pid]
    r["location_source"] = "flight" if own is not None else "project"
    for end in ("takeoff", "landing"):
        r[end + "_place"], r[end + "_place_id"], r[end + "_lat"], r[end + "_lon"] = name, pid, lat, lon
    r["indoor_no_gps"] = False
    r["indoor"] = bool(indoor or r["optitrack"])


def build_logbook_rows(hidden=False, hide_unlinked=False):
    where, params = flight_list_clause()
    con = conn()
    cursor = con.cursor()
    cursor.row_factory = None  # plain tuples: dict(zip()) takes a third of the time of dict(sqlite3.Row)
    cursor.execute(
        "SELECT f.id AS flight_id, f.idx, f.takeoff_utc, f.landing_utc, f.duration_s, f.distance_m,"
        " f.from_takeoff_m, f.max_from_takeoff_m, f.landed, f.has_gps_position, f.track_quality,"
        " f.takeoff_lat, f.takeoff_lon, f.landing_lat, f.landing_lon, f.project_id, f.project_source,"
        " f.pic_user_id, f.pac_user_id, f.gcs_user_id, f.comment, f.operator_id, f.category, f.authorisation_id,"
        " a.id AS aircraft_pk, a.ac_id, a.simulation, COALESCE(d.name, a.name) AS aircraft, a.name AS aircraft_logged,"
        " d.unique_id AS aircraft_uid, a.drone_id, a.pic, a.pac, a.gcs, COALESCE(f.goal_override, a.goal) AS goal,"
        " a.goal AS goal_logged,"
        " EXISTS(SELECT 1 FROM ambiguous_drone_names n WHERE n.name=TRIM(a.name) COLLATE NOCASE) AS aircraft_ambiguous,"
        # not a board excluded under Shared names
        " CASE WHEN NOT EXISTS(SELECT 1 FROM drone_boards b WHERE b.mcu_uid=a.mcu_uid AND b.drone_id IS NULL)"
        " THEN LOWER(a.mcu_uid) END AS board,"
        " COALESCE(f.verdict_override, f.verdict) AS verdict, f.verdict AS verdict_auto, f.verdict_override,"
        " f.assessment_json, f.takeoff_voltage_v, f.landing_voltage_v, f.num_points, f.takeoff_json, f.landing_json,"
        " f.preflight_by, f.preflight_at, f.preflight_special, f.tags, f.track_origin_place_id, l.parser_name,"
        " COALESCE(a.preflight_checks, '[]') NOT IN ('', '[]') AS has_pfc,"
        # the last answer to the checklist item "special" (special conditions of the location, airspace or weather)
        # few have one, and reading every checklist took over a second; as bytes, since a damaged log can hold
        # characters that are not valid text
        " CAST(CASE WHEN a.preflight_checks LIKE '%special:%' THEN"
        " (SELECT json_extract(j.value, '$.text') FROM json_each(CASE WHEN json_valid(a.preflight_checks)"
        "  THEN a.preflight_checks ELSE '[]' END) j WHERE json_extract(j.value, '$.text') LIKE 'special:%'"
        "  ORDER BY CAST(j.key AS INTEGER) DESC LIMIT 1) END AS BLOB) AS pfc_special,"
        " f.link_json, l.id AS log_id, l.name AS log_name, l.size_bytes, l.log_type, l.uploaded_by, l.uploaded_at, l.sha256, l.log_path IS NOT NULL AS has_log,"
        " l.project_id AS log_project_id, l.start_utc AS log_start_utc, l.date_override, l.date_estimated,"
        " (SELECT username FROM users u WHERE u.id = l.uploaded_by) AS uploaded_by_name"
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id"
        " LEFT JOIN drones d ON d.id = a.drone_id"
        # a log waiting for (or in) a re-parse keeps its previous flights until the new ones replace them in one go
        f" WHERE {where} AND l.status IN ('done','queued','parsing') AND f.hidden=?"
        " ORDER BY COALESCE(f.takeoff_utc, l.start_utc) DESC, f.idx", (*params, int(hidden)))
    columns = [c[0] for c in cursor.description]
    names = {p["id"]: p["name"] for p in con.execute("SELECT id, name FROM projects")}
    prepared = []
    for r in cursor:
        d = dict(zip(columns, r))
        d["pfc_special"] = (d["pfc_special"] or b"").decode("utf-8", "replace") or None
        d["takeoff"] = json.loads(d.pop("takeoff_json") or "null")
        d["landing"] = json.loads(d.pop("landing_json") or "null")
        for end in ("takeoff", "landing"):  # the GPS quality stored with each endpoint decides whether to use it
            d[end + "_lat"], d[end + "_lon"] = gps_quality.endpoint_position(d[end], d[end + "_lat"], d[end + "_lon"])
        d["simulation"] = json.loads(d["simulation"]) if d["simulation"] is not None else None
        d["track_quality"] = json.loads(d["track_quality"]) if d["track_quality"] is not None else None
        d["link"] = json.loads(d.pop("link_json") or "null")
        apply_row_clock(d)
        prepared.append(d)
    out = merge_sources(prepared, links.source_decisions(con))
    if hide_unlinked:
        out = [r for r in out if r["drone_id"] is not None]
    for r in out:
        r.update(record_key=f"log:{r['flight_id']}", source_type="telemetry", flight_count=1, hidden=hidden)
    place = place_resolver(con)
    chosen_places = location_choices(con)
    source_rows = {r["flight_id"]: r for r in prepared}
    for r in out:
        for end in ("takeoff", "landing"):
            if not valid_gps_location(r[end + "_lat"], r[end + "_lon"]):
                donor = next((source_rows[s["flight_id"]] for s in r["sources"]
                              if valid_gps_location(source_rows[s["flight_id"]][end + "_lat"],
                                                    source_rows[s["flight_id"]][end + "_lon"])), None)
                if donor is not None:
                    for axis in ("lat", "lon"):
                        r[end + "_" + axis] = donor[end + "_" + axis]
        has_endpoint = endpoint_location_fallback(r)
        r["takeoff_place"], takeoff_indoor, r["takeoff_place_id"] = place(r["takeoff_lat"], r["takeoff_lon"])
        r["landing_place"], landing_indoor, r["landing_place_id"] = place(r["landing_lat"], r["landing_lon"])
        r["assessment"] = json.loads(r.pop("assessment_json") or "null")
        # motion capture: Paparazzi OptiTrack, or external navigation found in ArduPilot/PX4/MAVLink logs
        r["external_positioning"] = ((r["assessment"] or {}).get("external_positioning")
                                     or ("OptiTrack" if (r["assessment"] or {}).get("optitrack") else None))
        r["optitrack"] = bool(r["external_positioning"])
        # the GCS log has the ground station's view of the link, the SD log the aircraft's: combine them
        r["link"] = merge_links([source_rows[s["flight_id"]]["link"] for s in r["sources"]])
        r["link_warning"] = link_warning(r["link"])
        gps_summaries = [source_rows[s["flight_id"]]["has_gps_position"] for s in r["sources"]]
        r.pop("has_gps_position")
        if not has_endpoint and not any(gps_summaries) and None in gps_summaries:
            abort(503, description="GPS summaries are incomplete; run app.py backfill-gps-positions.")
        r["indoor_no_gps"] = not has_endpoint
        r["indoor"] = bool(takeoff_indoor or landing_indoor or r["optitrack"] or r["indoor_no_gps"])
        pid = effective_flight_project(r)
        r["project_id"] = pid
        r["project_name"] = names.get(pid)
        apply_chosen_location(r, chosen_places, has_endpoint,
                              [source_rows[s["flight_id"]]["track_origin_place_id"] for s in r["sources"]])
        if r["optitrack"] and not r["takeoff_place"]:
            r["takeoff_place"] = r["external_positioning"]
        r["can_edit_project"] = can_edit_flight_project(con, r)
        r["can_edit_crew"] = r["can_edit_project"]
        r["can_edit_comment"] = r["can_edit_project"]
        r["can_edit_date"] = r["can_edit_project"]
        r["date_ok"] = bool(r.get("date_override")) or not clock_implausible(r.get("log_start_utc"))
    out.extend(historical.rows(con, g.user, request.args.get("project"), hidden=hidden))
    short_names = dict(con.execute("SELECT id, short_name FROM places WHERE short_name IS NOT NULL").fetchall())
    for r in out:  # what tables show; None: the location's name
        for end in ("takeoff", "landing"):
            r[end + "_place_short"] = short_names.get(r[end + "_place_id"])
    out = links.combine(con, add_people(out, person_resolver(con)))
    use_booked_pics(con, out)
    booked = MODULES.extend("logbook", con, out)  # e.g. what an agenda slot chose for its flights (Plan flight)
    operators.apply(con, out, {r["flight_id"]: r["operator_id"] for r in prepared if r["operator_id"]}, booked)
    categories.apply(con, out, {r["flight_id"]: (r["category"], r["authorisation_id"]) for r in prepared if r["category"]},
                     booked, None if g.get("via_key") else choices.pic_checks(con, g.user))  # qualifications: browser only
    apply_preflight(con, out, source_rows)
    tags.apply(out, {fid: tags.ids_of(r["tags"]) for fid, r in source_rows.items()},
               {r["id"]: tags.ids_of(r["tags"]) for r in con.execute("SELECT id, tags FROM flight_records WHERE tags IS NOT NULL")},
               tags.names(con))
    unregistered.apply(out)
    out.sort(key=lambda r: (r.get("takeoff_utc") or ((r.get("date_override") or "") + "T00:00:00Z"),
                            r.get("flight_id") or r["manual_id"], r["source_type"]),
             reverse=True)
    return out


def apply_preflight(con, rows, source_rows):
    """Whether the pre-flight inspection of each entry is recorded (#315): "log" (the Paparazzi pre-flight checklist,
    [PFC], is in a log of the entry; one checklist covers every flight of its aircraft in that log), "confirmed" (by
    hand on the flight page, with preflight_by/at; flights from before it was recorded: by the PIC), "paper" (ticked
    on the paper record), "not_needed" (indoor or a simulation), or None (not recorded); preflight_special holds the
    special conditions noted with it (the checklist item "special"). MAVLink pre-arm messages are the autopilot's own
    checks, not the inspection."""
    names = {r["id"]: r["name"] for r in con.execute("SELECT id, COALESCE(display_name, username) AS name FROM users")}
    ticked = {r["id"]: r["preflight_special"] for r in con.execute(
        "SELECT id, preflight_special FROM flight_records WHERE preflight=1")}
    other = (mav_parse.PARSER_NAME, mav_parse.BLACKBOX_PARSER_NAME)
    for r in rows:
        status = by = at = special = None
        if r["source_type"] == "paper":
            status = "paper" if r.get("preflight_record") else None
            special = r.get("preflight_special_record")
        else:
            sources = [source_rows[s["flight_id"]] for s in r["sources"] if s["flight_id"] in source_rows]
            confirmed = next((s for s in sources if s["preflight_at"]), None)
            checklists = [s for s in sources if s["has_pfc"] and s["parser_name"] not in other]
            if checklists:
                status = "log"
                special = next((s["pfc_special"][len("special:"):].strip() for s in checklists
                                if (s["pfc_special"] or "")[len("special:"):].strip()), None)
            elif confirmed:
                status, by, at = "confirmed", names.get(confirmed["preflight_by"]), confirmed["preflight_at"]
                special = confirmed["preflight_special"]
                if not confirmed["preflight_by"]:  # done by the PIC, before the inspection was recorded
                    by, at = (r.get("pic_user") or {}).get("display_name") or r.get("pic") or "the PIC", None
            elif any(p["id"] in ticked for p in r.get("linked_records") or []):
                status = "paper"
                special = next((ticked[p["id"]] for p in r["linked_records"] if ticked.get(p["id"])), None)
        if status is None and (r.get("category") == "indoor" or (r.get("simulation") or {}).get("detected")):
            status = "not_needed"
        r.update(preflight=status, preflight_by=by, preflight_at=at, preflight_special=special)


PREFLIGHT_REMIND_DAYS = 30  # flights older than this are no longer asked about (Logbook notice, upload, reminders)


def preflight_missing(con, uploaded_since=None):
    """Entries of the last PREFLIGHT_REMIND_DAYS days without a pre-flight inspection where the signed-in person is
    the PIC or uploaded one of the logs and may confirm it: the Logbook notice, the dialog after an upload (only logs
    uploaded since uploaded_since) and the reminder emails. Oldest first."""
    cutoff = (datetime.now(timezone.utc) - timedelta(days=PREFLIGHT_REMIND_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = [r for r in logbook_rows(copy=False) if r["source_type"] == "telemetry" and r.get("preflight") is None
            and r.get("can_edit_comment") and (r.get("takeoff_utc") or "") >= cutoff]
    return own_entries(con, rows, uploaded_since)


def pic_to_check(con, flagged):
    """The entries among flagged (flight ids whose PIC had no valid qualification that day, as an administrator sees
    them) where the signed-in person is the PIC or uploaded one of the logs and may correct the PIC. why is only there
    for who may see the PIC's qualifications; booked is the PIC of the flight's planned slot, when that is someone else."""
    rows = [r for r in logbook_rows(copy=False) if r.get("flight_id") in flagged and r["source_type"] == "telemetry"
            and r.get("can_edit_crew")]
    booked = MODULES.extend("logbook_pics", con, rows) if rows else {}
    names = dict(con.execute("SELECT id, COALESCE(display_name, username) FROM users").fetchall()) if booked else {}
    details = {}
    for r in rows:
        pic, planned = r.get("pic_user") or {}, booked.get(r["flight_id"])
        details[r["flight_id"]] = dict(pic=pic.get("display_name") or r.get("pic"), why=r.get("pic_check"),
                                       booked=names.get(planned) if planned != pic.get("id") else None)
    return [{**entry, **details[entry["flight_id"]]} for entry in own_entries(con, rows)]


def own_entries(con, rows, uploaded_since=None):
    """The logbook rows where the signed-in person is the PIC or uploaded one of the logs (since uploaded_since), as
    short entries with their role, oldest first."""
    ids = [s["flight_id"] for r in rows for s in r["sources"]]
    logs = {}
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        for x in con.execute("SELECT f.id, l.uploaded_by, l.uploaded_at FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                             f" JOIN logs l ON l.id=a.log_id WHERE f.id IN ({','.join('?' * len(chunk))})", chunk):
            logs[x["id"]] = x
    me, out = g.user["id"], []
    for r in rows:
        sources = [logs[s["flight_id"]] for s in r["sources"] if s["flight_id"] in logs]
        pic = (r.get("pic_user") or {}).get("id") == me
        uploader = any(s["uploaded_by"] == me for s in sources)
        if not (pic or uploader):
            continue
        if uploaded_since and not any(s["uploaded_by"] == me and (s["uploaded_at"] or "") >= uploaded_since
                                      for s in sources):
            continue
        out.append(dict(flight_id=r["flight_id"], flight_ids=[s["flight_id"] for s in r["sources"]],
                        takeoff_utc=r.get("takeoff_utc"), aircraft=r.get("aircraft"), place=r.get("takeoff_place"),
                        role="PIC" if pic else "Uploader"))
    out.sort(key=lambda e: e["takeoff_utc"] or "")
    return out


PREFLIGHT_REMIND_AGAIN = 3  # days between reminders after the second (the morning after, the next morning, then every 3 days)


def preflight_open(con, older_than_days=0, wanted=lambda row: row.get("preflight") is None):
    """Every entry (an administrator's view) of the last PREFLIGHT_REMIND_DAYS days without a pre-flight inspection
    (or what wanted asks), taken off at least older_than_days ago, with its PIC and the uploaders of its logs:
    [(row, {uploader ids})]."""
    now = datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=PREFLIGHT_REMIND_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    until = (now - timedelta(days=older_than_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = [r for r in logbook_rows(copy=False) if r["source_type"] == "telemetry" and wanted(r)
            and cutoff <= (r.get("takeoff_utc") or "") and (not older_than_days or r["takeoff_utc"] <= until)]
    ids = [s["flight_id"] for r in rows for s in r["sources"]]
    uploaders = {}
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        for x in con.execute("SELECT f.id, l.uploaded_by FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                             f" JOIN logs l ON l.id=a.log_id WHERE f.id IN ({','.join('?' * len(chunk))})", chunk):
            uploaders[x[0]] = x[1]
    return [(r, {uploaders.get(s["flight_id"]) for s in r["sources"]} - {None}) for r in rows]


def reminder_flight(entry):
    """What a reminder says of a flight before its link: when, aircraft and place."""
    when = (entry["takeoff_utc"] or "")[:16].replace("T", " ")
    return f"- {when} UTC · {entry['aircraft'] or 'aircraft'}{' · ' + entry['place'] if entry['place'] else ''}"


def preflight_mail_part(entries):
    """The part of the reminder about flights without a pre-flight inspection, with a Confirm link each."""
    n = len(entries)
    lines = "\n".join(
        f"{reminder_flight(e)} · as {e['role'].lower() if e['role'] != 'PIC' else 'PIC'}: "
        f"[Confirm…]({mail.link('/?preflight=' + str(e['flight_id']))})" for e in entries)
    return (f"{'This flight has' if n == 1 else f'These {n} flights have'} no pre-flight inspection recorded. "
            f"Confirm {'it' if n == 1 else 'them'} in the logbook, with the last-minute risk assessment (LMRA): the risks of the location, "
            "airspace or weather that day and how you mitigated them.\n\n" + lines)


def pic_mail_part(entries):
    """The part of the reminder about flights whose PIC had no valid qualification, with a link each to correct the PIC."""
    lines = "\n".join(
        f"{reminder_flight(e)} · PIC {e['pic'] or 'unknown'}{' (' + e['why'] + ')' if e['why'] else ''}"
        f"{' · booked with PIC ' + e['booked'] if e['booked'] else ''}: "
        f"[Correct the PIC…]({mail.link('/flight/' + str(e['flight_id']) + '?edit=pic')})" for e in entries)
    return (f"The PIC of {'this flight' if len(entries) == 1 else f'these {len(entries)} flights'} is probably not right: no "
            "qualification for the flight, valid on that day, is recorded for them. Correct the PIC if someone else was PIC. If the "
            "PIC is right, their qualification has to be added on their page under People.\n\n" + lines)


def queue_preflight_reminders(con, today=None):
    """Daily (mail thread): remind each PIC and uploader of flights without a pre-flight inspection, of flights whose PIC
    had no valid qualification that day and of outdoor flights whose aircraft is not in the fleet list
    (unregistered.py), in one mail listing them all with a link each to put it right: the morning
    after a flight, again the next morning, then every PREFLIGHT_REMIND_AGAIN days while any stays open, until the
    flight is PREFLIGHT_REMIND_DAYS days old."""
    today = today or datetime.now(timezone.utc).date()
    users = {u["id"]: u for u in con.execute(
        "SELECT * FROM users WHERE is_active=1 AND is_external=0 AND COALESCE(email, '')!=''").fetchall()}

    def seen_by(user, read):
        with app.test_request_context("/"):
            g.user, g.via_key, g.key_scopes, g.real_user = user, False, None, None
            return read()

    # one pass as an administrator finds the people concerned (PIC or uploader), then each one's own view decides
    admin = next((u for u in users.values() if u["is_admin"]), None)
    if admin is None:
        return
    entries, wrong_pic, no_aircraft = seen_by(admin, lambda: (
        preflight_open(con), preflight_open(con, wanted=lambda r: r.get("pic_check")), unregistered.open_entries(con)))
    entries_of_all = entries + wrong_pic + [(r, uploaders) for r, _, uploaders in no_aircraft]
    flagged = {r["flight_id"] for r, _ in wrong_pic}
    concerned = ({(r.get("pic_user") or {}).get("id") for r, _ in entries_of_all}
                 | {u for _, up in entries_of_all for u in up})
    oldest = (today - timedelta(days=PREFLIGHT_REMIND_DAYS)).isoformat()
    is_due = lambda e: oldest <= (e["takeoff_utc"] or "")[:10] < today.isoformat()  # noqa: E731
    sent = lambda key: con.execute("SELECT 1 FROM mail_sent_keys WHERE key=?", (key,)).fetchone()  # noqa: E731
    for uid in sorted(u for u in concerned if u in users):
        missing, pics, aircraft = seen_by(users[uid], lambda: (
            preflight_missing(con), pic_to_check(con, flagged), unregistered.missing(con)))
        missing, pics = list(filter(is_due, missing)), list(filter(is_due, pics))
        aircraft = [e for e in aircraft if oldest <= e["day"] < today.isoformat()]
        if not missing and not pics and not aircraft:
            continue
        # one key per flight and question: its first reminder; + ":2" after it: its second
        keys = ([f"{uid}:preflight:f{e['flight_id']}" for e in missing] + [f"{uid}:preflight:pic{e['flight_id']}" for e in pics]
                + [f"{uid}:preflight:aircraft{e['flight_id']}" for e in aircraft])
        new = [key for key in keys if not sent(key)]
        second = [f"{key}:2" for key in keys if key not in new and not sent(f"{key}:2")]
        last = con.execute("SELECT MAX(substr(key, -10)) FROM mail_sent_keys WHERE key LIKE ?",
                           (f"{uid}:preflight:day:%",)).fetchone()[0]
        again = last is None or last <= (today - timedelta(days=PREFLIGHT_REMIND_AGAIN)).isoformat()
        if not new and not second and not again:
            continue
        n, m, k = len(missing), len(pics), len(aircraft)
        subject = " · ".join(filter(None, (n and f"Pre-flight inspection not recorded: {n} flight{'s' * (n != 1)}",
                                           m and f"PIC to check: {m} flight{'s' * (m != 1)}",
                                           k and f"Aircraft not registered: {k} flight{'s' * (k != 1)}")))
        parts = [preflight_mail_part(missing) + f"\n\n{mail.link('/?preflight=all')}"] if missing else []
        parts += [pic_mail_part(pics)] if pics else []
        parts += [unregistered.mail_part(aircraft)] if aircraft else []
        if mail.notify(con, uid, "preflight", subject, "\n\n".join(parts), key=f"preflight:day:{today.isoformat()}"):
            con.executemany("INSERT OR IGNORE INTO mail_sent_keys(key, created_at) VALUES (?,?)",
                            [(key, mail.now()) for key in new + second])
    con.commit()


_GCS_RUNTIME_VERSION = re.compile(rb"logged with runtime paparazzi_version\s+(\S+)")
_GCS_PLAIN_VERSION = re.compile(rb"logged with paparazzi_version\s+(\S+)")
_GCS_BUILD_VERSION = re.compile(rb"logged with build paparazzi_version\s+(\S+)")
_PPRZ_VERSION_TAG = re.compile(r"^v(\d+)\.(\d+)(?:\.(\d+))?", re.I)


def gcs_paparazzi_version(rel_path):
    """Runtime Paparazzi version from the companion .log header comments, or None.

    GCS logs stamp `<!-- logged with runtime paparazzi_version ... -->` when recording starts.
    That is the ground station, not AUTOPILOT_VERSION from the aircraft; it is used only when
    the aircraft never sent a version in this log.
    """
    if not rel_path:
        return None
    path = STORAGE_DIR / rel_path
    if not path.is_file():
        return None
    try:
        opener = gzip.open if str(rel_path).endswith(".gz") else open
        with opener(path, "rb") as f:
            head = f.read(4096)
    except OSError:
        return None
    match = _GCS_RUNTIME_VERSION.search(head) or _GCS_PLAIN_VERSION.search(head) or _GCS_BUILD_VERSION.search(head)
    if not match:
        return None
    return match.group(1).decode("ascii", "replace").removesuffix("-->").strip()


def format_paparazzi_version_message(desc):
    """Match AUTOPILOT_VERSION's `MAJOR*10000+MINOR*100+PATCH desc` form when the tag is vMAJOR.MINOR."""
    match = _PPRZ_VERSION_TAG.match(desc or "")
    if not match:
        return desc
    code = int(match.group(1)) * 10000 + int(match.group(2)) * 100 + int(match.group(3) or 0)
    return f"{code} {desc}"


def with_gcs_autopilot_fallback(versions, log_rel):
    """Keep aircraft AUTOPILOT_VERSION when present; otherwise the GCS .log header."""
    if versions:
        return versions, False
    desc = gcs_paparazzi_version(log_rel)
    if not desc:
        return [], False
    return [format_paparazzi_version_message(desc)], True


LOG_LABELS = {"onboard_sd": "SD log", "gcs": "GCS log"}


def utc_epoch(iso):
    dt = parse_iso_utc(iso) if isinstance(iso, str) else None
    return dt.timestamp() if dt else None


def has_position(point):
    pos = point.get("position") or {}
    return valid_gps_location(pos.get("lat"), pos.get("lon"))


def other_recordings(con, flight_ids):
    """The other recordings of a flight (e.g. the GCS log next to the SD log): label, path, messages, setting
    changes and `base`, the UTC epoch of their log time 0 (from the takeoff time), to move their times onto
    another recording's clock."""
    out = []
    for fid in flight_ids:
        r = con.execute(
            "SELECT f.path_idx, f.takeoff_time_s, f.takeoff_utc, a.id AS aircraft_pk, a.info_messages, a.info_messages_gz, l.log_type,"
            " l.paths_file, l.log_path, a.config_gz, l.start_utc, l.date_override" + (", f.path_gz" if HAVE_PATH_GZ else "") +
            " FROM flights f JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id WHERE f.id=?",
            (fid,)).fetchone()
        if r is None:
            continue
        days = clock_shift_days(r["start_utc"], r["date_override"])
        takeoff = utc_epoch(shift_iso(r["takeoff_utc"], days))
        changes = [dict(c) for c in con.execute(
            "SELECT time_s, utc, idx, var, from_value, to_value, in_flight FROM setting_changes"
            " WHERE aircraft_id=? ORDER BY time_s", (r["aircraft_pk"],))]
        out.append(dict(
            label=LOG_LABELS.get(r["log_type"], "other log"),
            base=takeoff - r["takeoff_time_s"] if takeoff is not None and r["takeoff_time_s"] is not None else None,
            path=servo_units.path_in_pprz(
                flight_path(r["paths_file"], r["path_idx"], days, r["path_gz"] if HAVE_PATH_GZ else None),
                r["log_path"], r["config_gz"]),
            messages=db.info_messages(r), changes=apply_clock_to_obj(changes, days)))
    return out


def combine_other_logs(con, own, path, messages, changes, flight_ids, max_gap_s=2.5):
    """Combine the other recordings of the same flight into this log's page. ``own`` has takeoff_time_s,
    landing_time_s and base (UTC epoch of this log's time 0). Returns new lists (cached data stays unchanged):
    path with datalink values, missing positions and gaps filled from the other log (points marked
    ``from_other_log``; their times moved onto this clock), messages and setting changes of both logs without
    duplicates (same text or setting within 2 s; the other log's ones carry ``log``), and the number of path
    points taken from the other log."""
    path, messages, changes, added = list(path), list(messages), list(changes), 0
    for other in other_recordings(con, flight_ids):
        # datalink values by UTC (the ground station's reports on the SD page and the reverse)
        samples = sorted((t, p["link"]) for p in other["path"] if p.get("link") and (t := utc_epoch(p.get("utc"))))
        times = [t for t, _ in samples]
        for i, p in enumerate(path):
            t = utc_epoch(p.get("utc"))
            if t is None or not times:
                continue
            k = bisect.bisect_left(times, t)
            near = min((j for j in (k - 1, k) if 0 <= j < len(times)), key=lambda j: abs(times[j] - t))
            if abs(times[near] - t) <= max_gap_s:
                own_link = p.get("link") or {}
                path[i] = dict(p, link={**samples[near][1], **{key: v for key, v in own_link.items() if v is not None}})
        if own.get("base") is None or other["base"] is None:
            continue
        shift = other["base"] - own["base"]  # other log time + shift = this log's time

        def moved(items, same):
            out = []
            for item in items:
                t = item.get("time_s")
                if not isinstance(t, (int, float)):
                    continue
                t += shift
                if not any(abs(x["time_s"] - t) <= 2 and same(x, item) for x in messages_or_changes):
                    out.append(dict(item, time_s=t, log=other["label"]))
            return out
        messages_or_changes = messages
        messages += moved(other["messages"], lambda a, b: a.get("text") == b.get("text"))
        messages_or_changes = changes
        changes += moved(other["changes"], lambda a, b: a.get("idx") == b.get("idx") and a.get("to_value") == b.get("to_value"))

        # path: positions for points without one, and the other log's points where this one has none
        theirs = [dict(p, time_s=p["time_s"] + shift) for p in other["path"] if isinstance(p.get("time_s"), (int, float))]
        their_times = [p["time_s"] for p in theirs]
        located = [p for p in theirs if has_position(p)]
        located_times = [p["time_s"] for p in located]
        for i, p in enumerate(path):
            if has_position(p) or not located_times or not isinstance(p.get("time_s"), (int, float)):
                continue
            k = bisect.bisect_left(located_times, p["time_s"])
            near = min((j for j in (k - 1, k) if 0 <= j < len(located_times)),
                       key=lambda j: abs(located_times[j] - p["time_s"]))
            if abs(located_times[near] - p["time_s"]) <= max_gap_s:
                position = dict(located[near]["position"], source="other_log")
                path[i] = dict(p, position=position, from_other_log=other["label"])
                added += 1
        own_times = sorted(p["time_s"] for p in path if isinstance(p.get("time_s"), (int, float)))
        t0, t1 = own.get("takeoff_time_s"), own.get("landing_time_s")
        for p, t in zip(theirs, their_times):
            if t0 is not None and t < t0 or t1 is not None and t > t1:
                continue
            k = bisect.bisect_left(own_times, t)
            if any(0 <= j < len(own_times) and abs(own_times[j] - t) <= 1.5 for j in (k - 1, k)):
                continue
            path.append(dict(p, distance_m=None, from_takeoff_m=None, from_other_log=other["label"]))
            added += 1
    path.sort(key=lambda p: p.get("time_s") if isinstance(p.get("time_s"), (int, float)) else 0)
    messages.sort(key=lambda m: m.get("time_s") if isinstance(m.get("time_s"), (int, float)) else 0)
    changes.sort(key=lambda c: c.get("time_s") if isinstance(c.get("time_s"), (int, float)) else 0)
    return path, messages, changes, added


# MATLAB export (matlab_export.py): browser users who may download the log request a .mat file, which is built in
# the background and reused for two weeks. API keys are refused: the export is meant for interactive downloads.
_export_jobs = None
_export_lock = threading.Lock()
def export_jobs():
    global _export_jobs
    from logbook import matlab_export  # h5py is only needed here
    with _export_lock:
        if _export_jobs is None:
            _export_jobs = matlab_export.Jobs(DATA_DIR / "exports", TMP_DIR, env_int("EXPORT_WORKERS"),
                                              env_int("EXPORT_MAX_BYTES"))
    return _export_jobs


def matlab_job_json(job):
    out = {k: job.get(k) for k in ("id", "status", "progress", "error", "size_bytes", "filename")}
    if job.get("bundle"):  # a .zip of several exports: how many of its logs are ready
        out.update(parts=job["parts"], ready=job["ready"])
    # always the same keys (download None until ready): MATLAB turns a list of exports into a struct array, which
    # needs every entry to have the same fields
    out["download"] = f"/api/matlab-exports/{job['id']}/download" if job["status"] == "ready" else None
    return out


MATLAB_LOG_COLUMNS = ("id, name, sha256, size_bytes, log_type, data_path, log_path, parser_version, start_utc,"
                      " date_override")
MATLAB_SUMMARY_KEYS = ("duration_s", "distance_m", "max_from_takeoff_m", "from_takeoff_m", "landed", "takeoff_lat",
                       "takeoff_lon", "takeoff_alt_m", "landing_lat", "landing_lon", "landing_alt_m",
                       "takeoff_voltage_v", "landing_voltage_v")
def matlab_unsupported(row):
    """Why this log cannot be exported for MATLAB, or None."""
    if row["log_type"] not in ("gcs", "onboard_sd") or not row["log_path"]:
        return "MATLAB export is available for Paparazzi .data files with their .log."
    if not (row["data_path"].endswith(".gz") and row["log_path"].endswith(".gz")):
        return "Uncompressed legacy storage is unsupported; delete and re-upload this test log."
    return None


def matlab_flights(con, log_id):
    """The flights of a log with a takeoff, in log order, with what the export needs."""
    return [dict(r) for r in con.execute(
        "SELECT f.id, f.idx, a.ac_id, f.takeoff_time_s, f.landing_time_s, f.takeoff_utc, f.landing_utc,"
        " COALESCE(f.verdict_override, f.verdict) AS verdict,"
        " f.assessment_json, f.duration_s, f.distance_m, f.max_from_takeoff_m, f.from_takeoff_m, f.landed,"
        " f.takeoff_lat, f.takeoff_lon, f.takeoff_alt_m, f.landing_lat, f.landing_lon, f.landing_alt_m,"
        " f.takeoff_voltage_v, f.landing_voltage_v, a.drone_id, COALESCE(d.name, a.name) AS aircraft_name"
        " FROM flights f JOIN aircraft a ON a.id=f.aircraft_id LEFT JOIN drones d ON d.id=a.drone_id"
        " WHERE a.log_id=? AND f.takeoff_time_s IS NOT NULL ORDER BY f.takeoff_time_s, f.id", (log_id,))]


def matlab_posix(utc):
    dt = parse_iso_utc(utc) if utc else None
    return dt.timestamp() if dt else None


def matlab_window(f, days):
    """Export window of a flight; index is the parser's flight number of that aircraft in its log, from 1."""
    return dict(index=(f["idx"] or 0) + 1, ac_id=f["ac_id"], takeoff_s=f["takeoff_time_s"],
                landing_s=f["landing_time_s"], takeoff_utc=shift_iso(f["takeoff_utc"], days),
                landing_utc=shift_iso(f["landing_utc"], days),
                takeoff_posix=matlab_posix(shift_iso(f["takeoff_utc"], days)),
                summary={k: f[k] for k in MATLAB_SUMMARY_KEYS}, assessment=dict(
                    verdict=f["verdict"],
                    reasons=(json.loads(f["assessment_json"] or "null") or {}).get("reasons") or []))


def matlab_logbook(con, flights, days, margin_s=None):
    """Per flight id the logbook view of that flight for the export: the entry as the Logbook shows it (comment,
    crew as linked people, project, operator, category, places), every recording of it (so a script can fetch the
    GCS log next to the SD one) and the setting changes and messages of those other recordings, moved onto this
    log's clock (log time, seconds), as the flight page combines them; with ``margin_s`` only those from margin_s
    before takeoff to margin_s after landing (a flight export), else all (a whole-log export). Telemetry of the
    other logs is not included."""
    wanted = {f["id"] for f in flights}
    entries = {s["flight_id"]: r for r in logbook_rows(copy=False) for s in r["sources"] if s["flight_id"] in wanted}
    out = {}
    for f in flights:
        e = entries.get(f["id"])
        if e is None:
            continue
        person = lambda role: (e.get(role + "_user") or {}).get("display_name") or e.get(role) or ""  # noqa: E731
        recordings = [dict(flight_id=s["flight_id"], log_id=s["log_id"], log_type=s["log_type"],
                           log_name=s.get("log_name") or "", this=int(s["flight_id"] == f["id"]))
                      for s in e["sources"]]
        others = [s["flight_id"] for s in e["sources"] if s["flight_id"] != f["id"]]
        changes = messages = []
        if others:
            takeoff = utc_epoch(shift_iso(f["takeoff_utc"], days))
            own = dict(takeoff_time_s=f["takeoff_time_s"], landing_time_s=f["landing_time_s"],
                       base=takeoff - f["takeoff_time_s"] if takeoff is not None else None)
            _, merged_messages, merged_changes, _ = combine_other_logs(con, own, [], [], [], others)
            lo = hi = None
            if margin_s is not None:
                lo = f["takeoff_time_s"] - margin_s
                hi = f["landing_time_s"] + margin_s if f["landing_time_s"] is not None else None
            inside = lambda t: (lo is None or t >= lo) and (hi is None or t <= hi)  # noqa: E731
            messages = [dict(t=m["time_s"], text=m.get("text") or "", log=m.get("log") or "")
                        for m in merged_messages if inside(m["time_s"])]
            changes = [dict(t=c["time_s"], index=c.get("idx"), name=c.get("var") or "", from_value=c.get("from_value"),
                            to_value=c.get("to_value"), log=c.get("log") or "")
                       for c in merged_changes if inside(c["time_s"])]
        out[f["id"]] = dict(
            number=f["id"], comment=e.get("comment") or "", goal=e.get("goal") or "",
            pic=person("pic"), pac=person("pac"), gcs=person("gcs"), project=e.get("project_name") or "",
            operator=e.get("operator_name") or "", category=e.get("category_label") or "",
            authorisation=e.get("authorisation_name") or "", takeoff_place=e.get("takeoff_place") or "",
            landing_place=e.get("landing_place") or "", indoor=int(bool(e.get("indoor"))),
            recordings=recordings, other_setting_changes=changes, other_messages=messages)
    return out


def matlab_extras(con, row, days):
    """Crew, simulation, settings, checklist and configuration per aircraft of a log, and the UTC of log time 0."""
    aircraft = {}
    for a in con.execute("SELECT id, ac_id, pic, pac, gcs, goal, simulation, preflight_checks, config_gz"
                         " FROM aircraft WHERE log_id=?", (row["id"],)):
        config = db.unpack(a["config_gz"]) or {}
        aircraft[a["ac_id"]] = dict(
            pic=a["pic"], pac=a["pac"], gcs=a["gcs"], goal=a["goal"],
            simulation=json.loads(a["simulation"]) if a["simulation"] else None,
            checklist=json.loads(a["preflight_checks"] or "[]"), settings=config.get("settings") or [],
            config=dict(xml=config.get("xml") or {}, flight_plan=config.get("flight_plan") or {}),
            setting_changes=[dict(r) for r in con.execute(
                "SELECT time_s, idx, var, from_value, to_value, in_flight FROM setting_changes"
                " WHERE aircraft_id=? ORDER BY time_s, id", (a["id"],))])
    time0_utc = shift_iso(row["start_utc"], days)
    return dict(aircraft=aircraft, time0_utc=time0_utc, time0_posix=matlab_posix(time0_utc))


def matlab_module():
    try:
        from logbook import matlab_export
    except ImportError:
        abort(make_response(jsonify(
            error="MATLAB export needs the h5py package on the server (see requirements.txt)."), 503))
    return matlab_export


def submit_log_export(matlab_export, con, row, scope, flights, all_flights, limit=None, check=False):
    """Queue (or reuse) the export of one log; ``flights`` are the exported flights (unused for scope log).
    With ``check`` nothing is queued: the job id (which changes with the log, parser, exporter and logbook data)
    and its status (``missing`` when no such export exists) let a client reuse a file it already has."""
    days = clock_shift_days(row["start_utc"], row["date_override"])  # same date correction as the pages
    logbook = matlab_logbook(con, all_flights if scope == "log" else flights, days,
                             None if scope == "log" else matlab_export.MARGIN_S)
    window = lambda f: dict(matlab_window(f, days), logbook=logbook.get(f["id"]))  # noqa: E731
    windows = None if scope == "log" else [window(f) for f in flights]
    extras = dict(matlab_extras(con, row, days),
                  flights=[window(f) for f in all_flights] if scope == "log" else [])
    identity = json.dumps([row["sha256"], scope, matlab_export.EXPORTER_VERSION, matlab_export.EXPORT_REVISION,
                           matlab_export.MARGIN_S,
                           row["parser_version"], windows, extras], sort_keys=True, default=str)
    job_id = hashlib.sha256(identity.encode()).hexdigest()[:32]
    stem = posixpath.splitext(posixpath.basename(row["name"]))[0]
    suffix = {"log": "whole_log", "flights": "flights", "flight": f"flight_{flights[0]['id']}" if flights else ""}[scope]
    filename = safe_filename(f"{stem}_{suffix}.mat")
    if check:
        known = export_jobs().status(job_id)
        return dict(known or dict(id=job_id, status="missing", progress=0.0, error=None), filename=filename)
    info = dict(name=row["name"], sha256=row["sha256"], log_type=row["log_type"], size_bytes=row["size_bytes"],
                scope=scope)
    data_gz, log_gz = STORAGE_DIR / row["data_path"], STORAGE_DIR / row["log_path"]

    def task(out_path, work_dir, progress):
        return matlab_export.export(FASTREADER, data_gz, log_gz, out_path, info, work_dir, windows, progress,
                                    env_int("LOCAL_MIN_FREE_BYTES"), extras)
    kw = {} if limit is None else dict(limit=limit)
    return export_jobs().submit(job_id, row["id"], filename, task, **kw)


class _Sink:
    """Unseekable write target that collects what zipfile writes so it can be streamed out."""

    def __init__(self):
        self.chunks = []

    def write(self, b):
        self.chunks.append(bytes(b))
        return len(b)

    def flush(self):
        pass

    def take(self):
        out, self.chunks = b"".join(self.chunks), []
        return out


def zip_stream(files):
    """Stream stored files into a ZIP without building it on disk. `files`: (name in the ZIP, path, gzip-stored,
    deflate level); level 0 copies a file that is compressed already (video, images) at almost no CPU. A bytes path
    is written as is (a small listing)."""
    sink = _Sink()
    with zipfile.ZipFile(sink, "w", zipfile.ZIP_DEFLATED, compresslevel=1, allowZip64=True) as z:
        for arc, path, compressed, level in files:
            z.compresslevel = level
            with z.open(arc, "w", force_zip64=True) as dst:
                for chunk in [path] if isinstance(path, bytes) else storage.chunks(path, compressed=compressed):
                    dst.write(chunk)
                    yield sink.take()
    yield sink.take()


def flight_track(con, flight_id):
    """A flight's path as [(utc seconds, lat, lon, GPS altitude)], sorted (lat None where the point has no GPS), with
    the log's date correction: media sync places photos and checks file times against it."""
    row = con.execute(
        "SELECT f.path_idx, l.paths_file, l.start_utc, l.date_override" + (", f.path_gz" if HAVE_PATH_GZ else "") +
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id WHERE f.id=?",
        (flight_id,)).fetchone()
    if row is None:
        return []
    path = flight_path(row["paths_file"], row["path_idx"], clock_shift_days(row["start_utc"], row["date_override"]),
                       row["path_gz"] if HAVE_PATH_GZ else None)
    points = []
    for p in path:
        t, pos = utc_epoch(p.get("utc")), p.get("position") or {}
        if t is not None:
            ok = has_position(p)
            points.append((t, pos["lat"] if ok else None, pos["lon"] if ok else None, pos.get("gps_alt_m")))
    return sorted(points, key=lambda q: q[0])


def flight_log(con, flight_id):
    """Where the log of a flight is and how its clock runs, for modules (Core.flight_log): its stored files (`data`; `log`
    None when it is not a Paparazzi log with its .log file; `blackbox`: the decoder for a Blackbox log), the UTC epoch
    of log time 0 (`base`, as the replay uses it), the flight's start and end (UTC), its `track` [(log time, lat, lon,
    GPS altitude)] and the battery power on its path [(log time, W)]. None for a flight without a clock."""
    row = con.execute(
        "SELECT f.path_idx, a.ac_id, l.data_path, l.log_path, l.paths_file, l.start_utc, l.date_override, l.log_type"
        + (", f.path_gz" if HAVE_PATH_GZ else "") +
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id WHERE f.id=?",
        (flight_id,)).fetchone()
    path = flight_path(row["paths_file"], row["path_idx"], clock_shift_days(row["start_utc"], row["date_override"]),
                       row["path_gz"] if HAVE_PATH_GZ else None) if row else []
    first = next((p for p in path if p.get("utc")), None)
    if first is None:
        return None
    base = utc_epoch(first["utc"]) - first["time_s"]
    return dict(data=STORAGE_DIR / row["data_path"],
                log=STORAGE_DIR / row["log_path"] if row["log_path"] and row["ac_id"] is not None else None,
                ac_id=row["ac_id"], base=base,
                blackbox=BLACKBOX_DECODE if row["log_type"] in (mav_parse.LOG_BF, mav_parse.LOG_INDI) else None, start=base + path[0]["time_s"], end=base + path[-1]["time_s"],
                track=[(p["time_s"], p["position"]["lat"], p["position"]["lon"], p["position"].get("gps_alt_m"))
                       for p in path if has_position(p)],
                power=[(p["time_s"], p["battery_voltage_v"] * p["battery_current_a"]) for p in path
                       if p.get("battery_voltage_v") is not None and p.get("battery_current_a") is not None])


FLIGHT_FILES, READ_FILE = attachments.register(
    app, lambda: conn(), STORAGE_DIR, session_required, now, env_int("ATTACHMENT_MAX_BYTES"),
    office=env("OFFICE"), categories=parse_categories(env("ATTACHMENT_CATEGORIES")),
    same_day=same_day_flights, flights_on=flights_on_dates, partners=entry_partner_flights, thumbs=DATA_DIR / "thumbs",
    ffmpeg=env("FFMPEG"), staging=DATA_DIR / "incoming-attachments",
    min_free=env_int("LOCAL_MIN_FREE_BYTES"), track=flight_track, zone=flights.local_zone)
qualifications.register(app, lambda: conn(), STORAGE_DIR, session_required,
                        history_items=lambda con, start: MODULES.collect("approval_history", con, start),
                        queue_items=lambda con, user: MODULES.collect("approval_queue", con, user))
tags.register(app, lambda: conn(), db.write_lock, admin_required)
training.register(app, lambda: conn(), DATA_DIR, session_required)
profiles.register(app, lambda: conn(), session_required, now)
welcome.register(app, lambda: conn(), session_required, now, PAGES_DIR)
documents.register(app, lambda: conn(), STORAGE_DIR)
safety.register(app, lambda: conn(), STORAGE_DIR, session_required)
uas_zones.register(app, lambda: conn(), admin_required)
accounts.routes.register(app)
admin.routes.register(app)
people.routes.register(app)
projects.routes.register(app)
places.routes.register(app)
fleet.routes.register(app)
technical_log.routes.register(app)
configuration.routes.register(app)
software.routes.register(app)
named_configurations.routes.register(app)
aircraft_documents.routes.register(app)
catalogs.routes.register(app)
world.routes.register(app)
chunked.routes.register(app)
pages.routes.register(app)
records.routes.register(app)
downloads.routes.register(app)
overview.routes.register(app)
incomplete.routes.register(app)
missing_info.routes.register(app)
unregistered.routes.register(app)
flights.routes.register(app)
message_series.routes.register(app)
flight_plots.routes.register(app)
logbook.routes.register(app)
logs.routes.register(app)
audit.register(app, lambda: conn(), now)  # after the sign-in hook (require_login): g.user is known
# Modules (LOGDB_MODULES, modules/): registered after the built-in routes, so they cannot take their paths
if config.retired()[0]:
    sys.exit("; ".join(config.retired()[0]))
modules.add_path(env("MODULES_PATH"))
MODULES = modules.Registry().load(app, modules.configured(env("MODULES")), PUBLIC_ENDPOINTS, conn=lambda: conn(),
                                  write_lock=db.write_lock, now=now, require_session=session_required,
                                  require_admin=admin_required, logbook_rows=lambda: logbook_rows(),
                                  logbook_unrelated=db.logbook_unrelated, storage_dir=STORAGE_DIR,
                                  ffmpeg=lambda: app.config["ATTACHMENT_FFMPEG"], flight_log=flight_log,
                                  flight_files=FLIGHT_FILES, read_file=READ_FILE)
web.MODULES = MODULES
audit.MODULE_AREAS.update(MODULES.audit_areas)  # their own areas of the Audit log (Core.audit_area)
if MODULES.scopes:  # Module admins: the person whose role changes is told (always, at once)
    mail.add_kind("module_roles", ("Admin roles", "When an administrator gives you an admin role of a module (such "
                                   "as servers) or removes it.", ("immediate",), "immediate", False),
                  lambda user, con: con is not None and con.execute(
                      "SELECT 1 FROM module_scopes WHERE user_id=?", (user["id"],)).fetchone() is not None,
                  after="account")  # listed on My account for role holders; sent also when the last role goes


if __name__ == "__main__" and len(sys.argv) > 1:
    cli(sys.argv[1:])
    sys.exit(0)

start_workers()
if not conn().execute("SELECT 1 FROM users LIMIT 1").fetchone():
    print("No accounts yet. Create one with:  python3 app.py create-user <username> --admin --email <address>", file=sys.stderr)

if __name__ == "__main__":
    host, port = config.bind_address()
    app.run(host=host, port=port, threaded=True)
