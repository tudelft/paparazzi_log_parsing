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
from urllib.parse import urlencode
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from pathlib import Path

from flask import (Flask, Response, abort, g, jsonify, make_response, redirect, request, send_file, send_from_directory,
                   session, stream_with_context)
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

if __name__ == "__main__" and sys.argv[1:2] == ["check-config"]:
    import config
    sys.exit(1 if config.check() else 0)

import db
import gps_quality
import attachments
import branding
import historical
import home
import links
import date_suggest
import operators
import categories
import choices
import countries
import profiles
import welcome
import storage
import storage_usage
import local_cache
import saml
import config
import qualifications
import training
import audit
import retention
import tags
import ground_risk
import documents
import safety
import uas_zones
import scopes
import mail
import weather
import mav_parse
import firmware
import modules
from config import env, env_bool, env_float, env_int, env_path, parse_categories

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
jobs: "queue.Queue[int]" = queue.Queue()
ingest_jobs: "queue.Queue[int]" = queue.Queue()
HAVE_PATH_GZ = False  # older databases kept each flight path on the flight row


def local_zone():
    """The time zone of local times (LOGDB_TIME_ZONE): the agenda, and local times next to UTC times of flights."""
    try:
        return ZoneInfo(env("TIME_ZONE") or "Europe/Amsterdam")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def conn():
    return db.connect(DB_PATH)


_file_conn = conn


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


EARTH_RADIUS_M = 6378137.0


def track_origin(con, flight_id):
    """Where a track without GPS starts on the map: the location set on the flight, else its project's default.
    {place_id, name, source: flight | project, lat, lon, project_place: {id, name} | None}, or None when neither is
    set."""
    row = con.execute(
        "SELECT f.track_origin_place_id AS flight, p.track_origin_place_id AS project FROM flights f"
        " LEFT JOIN projects p ON p.id = f.project_id WHERE f.id=?", (flight_id,)).fetchone()
    if row is None:
        return None
    found = {key: con.execute("SELECT id, name, shape FROM places WHERE id=?", (row[key],)).fetchone()
             for key in ("flight", "project") if row[key] is not None}
    source = next((key for key in ("flight", "project") if found.get(key) is not None), None)
    if source is None:
        return None
    place = found[source]
    lat, lon = home.place_centre(place["shape"])
    project = found.get("project")
    return dict(place_id=place["id"], name=place["name"], source=source, lat=lat, lon=lon,
                project_place=dict(id=project["id"], name=project["name"]) if project is not None else None)


def origin_places(con, *keep):
    """The locations this person may choose as a track origin (Edit flight, Edit project): administrators every one,
    others only those they may see on the Locations page (where a flight they can see took off or landed, as in
    list_places), plus `keep` (the current values, so they stay shown). [{id, name, indoor}]"""
    rows = [dict(r) for r in con.execute("SELECT id, name, indoor FROM places ORDER BY name COLLATE NOCASE")]
    if g.user["is_admin"]:
        return rows
    seen = {k for k in keep if k is not None}
    for f in logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT")):
        seen.update({f.get("takeoff_place_id"), f.get("landing_place_id")} - {None})
    return [r for r in rows if r["id"] in seen]


def origin_ids(con, flight_id):
    """(the flight's own track origin, its project's) place ids."""
    row = con.execute("SELECT f.track_origin_place_id AS flight, p.track_origin_place_id AS project FROM flights f"
                      " LEFT JOIN projects p ON p.id = f.project_id WHERE f.id=?", (flight_id,)).fetchone()
    return (row["flight"], row["project"]) if row else (None, None)


def has_local_track(path):
    """A path without any GPS position but with a local (north/east) position that has no map coordinates of its
    own (Paparazzi logs place theirs from the logged origin), e.g. motion capture or simulation."""
    if db.path_has_gps_position(path):
        return False
    return any(isinstance(((p.get("ins") or {}).get("position_ned_m") or {}).get("north"), (int, float))
               and not valid_gps_location((p.get("ins") or {}).get("lat"), (p.get("ins") or {}).get("lon"))
               for p in path)


def place_local_track(path, origin):
    """The path with the local north/east position placed at the origin's centre as `ins` lat/lon (flat earth; no
    rotation, so only a rough location). Only for tracks without GPS; `position` (GPS) stays empty, so places,
    distance and weather never use these coordinates. Returns a new list; the cached path is not changed."""
    if origin is None or not has_local_track(path):
        return path
    lat0, lon0 = math.radians(origin["lat"]), origin["lon"]
    out = []
    for p in path:
        ins = p.get("ins") or {}
        ned = ins.get("position_ned_m") or {}
        n, e = ned.get("north"), ned.get("east")
        if (valid_gps_location(ins.get("lat"), ins.get("lon")) or not isinstance(n, (int, float))
                or not isinstance(e, (int, float)) or not math.isfinite(n) or not math.isfinite(e)):
            out.append(p)
            continue
        lat = origin["lat"] + math.degrees(n / EARTH_RADIUS_M)
        lon = lon0 + math.degrees(e / (EARTH_RADIUS_M * math.cos(lat0)))
        out.append({**p, "ins": {**ins, "lat": round(lat, 8), "lon": round(lon, 8), "placed": True}})
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------------------------------------------------
def parse_log(log_id):
    con = conn()
    row = con.execute("SELECT * FROM logs WHERE id=?", (log_id,)).fetchone()
    if row is None:
        return

    def mark_parsing():
        con.execute("UPDATE logs SET status='parsing', error=NULL WHERE id=?", (log_id,))
        con.commit()

    db.retry_locked(mark_parsing, con)
    out_path = new_paths = None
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
            doc = mav_parse.parse(data_path, sha256=row["sha256"], path_rate=PATH_RATE, log_type=kind,
                                 blackbox_decode=BLACKBOX_DECODE)
        else:
            cmd = [FASTREADER, "-r", str(PATH_RATE), "--sha256", row["sha256"], str(data_path)]
            fd, out_path = tempfile.mkstemp(dir=TMP_DIR, suffix=".json")
            with os.fdopen(fd, "wb") as out:
                proc = subprocess.run(cmd, stdout=out, stderr=subprocess.PIPE)
            if proc.returncode != 0:
                raise RuntimeError(proc.stderr.decode(errors="replace").strip() or f"parser exit code {proc.returncode}")
            with open(out_path, "rb") as f:
                doc = json.load(f)
            os.remove(out_path)
            out_path = None
        firmware.enrich(doc, con, env("FIRMWARE_GITHUB_REPOS"), env("FIRMWARE_GITHUB_TOKEN"),
                        env_bool("FIRMWARE_GITHUB_ENABLED"))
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
                db.store_parsed(con, log_id, doc, paths_rel)
                mark_default_names_shared(con, log_id)  # "ArduPilot-1" never links by name
                link_log_aircraft(con, log_id)
                assign_log_flights(con, log_id, kept)
                assign_paired_logs(con, log_id)
                attachments.restore(con, log_id, kept_files)
                con.execute("UPDATE logs SET status='done', error=NULL, parsed_at=?, parse_seconds=? WHERE id=?",
                            (now(), round(seconds, 3), log_id))
                date_from_name(con, log_id)
                links.auto_link(con, now())
                con.commit()

        db.retry_locked(save, con)
        new_paths = None
        if old_paths and old_paths != paths_rel:
            (STORAGE_DIR / old_paths).unlink(missing_ok=True)
            local_cache.drop_paths(old_paths)
    except Exception as e:  # noqa: BLE001 - any failure is reported on the log row
        try:
            con.rollback()
        except sqlite3.Error:
            pass
        if new_paths is not None:
            new_paths.unlink(missing_ok=True)
            local_cache.drop_paths(paths_rel)

        def mark_error():
            con.execute("UPDATE logs SET status='error', error=? WHERE id=?", (str(e)[:2000], log_id))
            name = (con.execute("SELECT name FROM logs WHERE id=?", (log_id,)).fetchone() or ["?"])[0]
            mail.notify_admins(con, f"Log {log_id} failed to parse", f"{name} could not be parsed:\n{str(e)[:500]}",
                               f"/logs#log{log_id}", key=f"parse-error:{log_id}:{hashlib.sha256(str(e).encode()).hexdigest()[:12]}")
            con.commit()

        db.retry_locked(mark_error, con)
    finally:
        if unpacked is not None:
            unpacked.cleanup()
        if out_path and os.path.exists(out_path):
            os.remove(out_path)


def worker():
    while True:
        log_id = jobs.get()
        db.activity.what = f"parsing log {log_id}"
        try:
            parse_log(log_id)
        finally:
            db.activity.what = None
            jobs.task_done()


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


def migrate_modules(con):
    """The schema steps of the modules; tables they created get the logbook's triggers (db.init made them before)."""
    if MODULES.migrate(con, db.write_lock):
        with db.write_lock:
            db.logbook_version_triggers(con)
            con.commit()


def start_workers():
    global HAVE_PATH_GZ
    STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    STAGE_DIR.mkdir(parents=True, exist_ok=True)
    LOCAL_STAGE_DIR.mkdir(parents=True, exist_ok=True)
    db.init(DB_PATH)
    con = conn()
    migrate_modules(con)
    HAVE_PATH_GZ = "path_gz" in {r[1] for r in con.execute("PRAGMA table_info(flights)")}
    backfill_gps_positions(con)
    seed_drone_projects_from_defaults(con)
    if marked := mark_default_names_shared(con):
        app.logger.warning("marked default autopilot name(s) as shared: %s", ", ".join(marked))
    con.commit()
    relink_unlinked_aircraft(con)
    if gone := remove_file_name_aliases(con):
        app.logger.warning("removed %d aircraft alias(es) that were only a log file name", gone)
    assign_open_flights(con)
    links.auto_link(con, now())
    if merged := attachments.merge_duplicates(con, STORAGE_DIR):
        app.logger.warning("merged %d duplicate attachment(s)", merged)
    requeue_no_gps_logs(con)
    con.execute("UPDATE logs SET status='queued' WHERE status IN ('queued', 'parsing')")
    con.execute("UPDATE ingest SET status='accepted' WHERE status='hashing'")
    con.commit()
    for r in con.execute("SELECT id FROM logs WHERE status='queued' ORDER BY id"):
        jobs.put(r["id"])
    for r in con.execute("SELECT id FROM ingest WHERE status='accepted' ORDER BY id"):
        ingest_jobs.put(r["id"])
    for _ in range(max(1, WORKERS)):
        threading.Thread(target=worker, daemon=True).start()
    mail.start(lambda: conn(), daily=[queue_preflight_reminders], rounds=[lambda con: MODULES.call("mail_round", con)])
    MODULES.call("start", lambda: conn())  # background work of modules (the agenda: SuperSaaS bookings)
    if configure_cache():  # STORAGE_DIR exists now
        local_cache.start(lambda: conn())
    threading.Thread(target=compress_old_messages, daemon=True, name="compress-messages").start()
    for _ in range(max(1, INGEST_WORKERS)):
        threading.Thread(target=ingest_worker, daemon=True).start()


def compress_old_messages():
    """Once after an update: move older aircraft rows' text messages into the compressed column."""
    try:
        if n := db.compress_info_messages(DB_PATH):
            app.logger.warning("compressed the messages of %d aircraft; run VACUUM once to return the space", n)
    except Exception:
        app.logger.exception("compressing older messages failed; they stay readable uncompressed")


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


def new_stage_rel():
    return str(Path("local") / uuid.uuid4().hex)


def drop_stage(stage):
    """Delete a staging directory and its parents in STAGE_DIR once they are empty."""
    shutil.rmtree(stage, ignore_errors=True)
    for parent in stage.parents:
        if parent in (STAGE_DIR, LOCAL_STAGE_DIR):
            break
        try:
            parent.rmdir()
        except OSError:
            break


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
        except OSError:
            drop_stage(ingest_stage(row["stage_dir"]))
            raise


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
    iid = insert_ingest(con, kind, name, pair_rel, data_name, log_name, size, user_id, tags=tags)
    ingest_jobs.put(iid)
    return iid, size


def explode_zip(con, row):
    """Unpack a zip in the background and enqueue Paparazzi pairs plus single-file logs."""
    stage = ingest_stage(row["stage_dir"])
    zip_path = stage / row["data_name"]
    try:
        zf = zipfile.ZipFile(zip_path)
    except zipfile.BadZipFile:
        set_ingest(con, row["id"], status="error", error="not a valid zip file")
        drop_stage(stage)
        return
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
    shutil.rmtree(unpacked, ignore_errors=True)
    try:
        zip_path.unlink(missing_ok=True)
    except OSError:
        pass
    if n == 0:
        set_ingest(con, row["id"], status="rejected", error="zip had no recognised log files")
        drop_stage(stage)
        return
    set_ingest(con, row["id"], status="stored", error=None)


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
    is_admin = False
    if user_id:
        u = con.execute("SELECT is_admin FROM users WHERE id=?", (user_id,)).fetchone()
        is_admin = bool(u and u["is_admin"])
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
        if existing["log_path"] is None and log_src and log_src.is_file():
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


def pending_upload_work(con):
    return dict(con.execute(
        "SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes),0) AS bytes FROM ("
        " SELECT size_bytes FROM ingest WHERE status IN ('accepted','hashing')"
        " UNION ALL SELECT size_bytes FROM logs WHERE status IN ('queued','parsing'))").fetchone())


@app.post("/api/upload-reservations")
def reserve_bulk_upload():
    con = conn()
    if not can_upload_any(con):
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
            storage.ensure_space(DATA_DIR, 2 * size + held["bytes"], env_int("LOCAL_MIN_FREE_BYTES"))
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
    stage = ingest_stage(stage_rel)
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
        iid = insert_ingest(con, "pair", clean_relpath(names[0]), stage_rel, "log.data", "log.log",
                            size, g.user["id"], reservation=token, tags=given_tags)
        accepted = True
        ingest_jobs.put(iid)
        return jsonify(results=[dict(status="accepted", ingest_id=iid)])
    except tags.TagError as exc:
        return jsonify(error=str(exc)), exc.status
    except OSError as exc:
        app.logger.exception("Could not stage reserved upload")
        return jsonify(error=f"Could not stage upload: {exc}"), 503, {"Retry-After": "5"}
    finally:
        if not accepted:
            drop_stage(stage)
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
            return tags.dump(tags.resolve(con, names, g.user["id"], now()))
    return db.retry_locked(go, con)


@app.post("/api/upload")
def upload():
    """Save files to disk and return immediately. Hashing, duplicates and parse run in the background."""
    con = conn()
    if not can_upload_any(con):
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
    if not files:
        return jsonify(error="no files"), 400
    stage_rel = new_stage_rel()
    stage = ingest_stage(stage_rel)
    stage.mkdir(parents=True, exist_ok=True)
    saved = []
    try:
        for i, f in enumerate(files):
            rel = clean_relpath(names[i] if i < len(names) else f.filename or f"file{i}")
            if not rel:
                continue
            dest_name = f"{i}_{safe_filename(posixpath.basename(rel))}"
            dest = stage / dest_name
            storage.copy_local(f.stream, dest, env_int("LOCAL_MIN_FREE_BYTES"))
            saved.append((rel, dest_name, dest))
    except OSError as exc:
        drop_stage(stage)
        app.logger.exception("Could not stage upload")
        return jsonify(error=f"Could not stage upload: {exc}"), 503, {"Retry-After": "5"}
    if not saved:
        drop_stage(stage)
        return jsonify(error="no files"), 400
    results = []
    zips = [(rel, dest_name, dest) for rel, dest_name, dest in saved if rel.lower().endswith(".zip")]
    others = [(rel, dest_name, dest) for rel, dest_name, dest in saved if not rel.lower().endswith(".zip")]
    for rel, dest_name, dest in zips:
        zip_rel = new_stage_rel()
        zip_dir = ingest_stage(zip_rel)
        zip_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(str(dest), zip_dir / dest_name)
        iid = insert_ingest(con, "zip", rel, zip_rel, dest_name, None,
                            (zip_dir / dest_name).stat().st_size, g.user["id"], tags=given_tags)
        ingest_jobs.put(iid)
        results.append({"name": rel, "status": "accepted", "ingest_id": iid})
    found = {}
    ignored = []
    for rel, dest_name, dest in others:
        d, base = posixpath.split(rel)
        stem, ext = posixpath.splitext(base)
        ext = ext.lower()
        if ext in mav_parse.MAV_SINGLE_EXTS:
            iid, size = enqueue_staged_log(con, stage_rel, rel, dest, g.user["id"], tags=given_tags)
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
            iid, size = enqueue_staged_log(con, stage_rel, name, stage / parts[".data"], g.user["id"],
                                           companion=stage / parts[".log"], tags=given_tags)
            results.append({"name": name, "status": "accepted", "ingest_id": iid, "size_bytes": size})
            continue
        if ".log" in parts and ".data" not in parts:
            log_name = posixpath.join(d, stem + ".log") if d else stem + ".log"
            iid, size = enqueue_staged_log(con, stage_rel, log_name, stage / parts[".log"], g.user["id"], tags=given_tags)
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


# ---------------------------------------------------------------------------------------------------------------------
# Accounts and login
# ---------------------------------------------------------------------------------------------------------------------
# Local passwords plus TU Delft NetID SAML 2.0. IdP metadata:
#   https://login.tudelft.nl/sso/saml2/idp/metadata.php
PUBLIC_ENDPOINTS = {"login_page", "login", "login_options", "setup_page", "setup_info", "setup_password",
                    "theme_css", "theme_js", "favicon", "logo", "saml_login", "saml_acs", "saml_metadata", "saml_sls",
                    "cli_login_start", "cli_login_token"}  # modules add theirs (the agenda: agenda.calendar_feed)
SETUP_HOURS = 48
MAX_FAILURES, FAILURE_WINDOW_S = 8, 300
_failures: dict = {}
_failures_lock = threading.Lock()


def too_many_failures(key):
    with _failures_lock:
        recent = [t for t in _failures.get(key, []) if time.time() - t < FAILURE_WINDOW_S]
        _failures[key] = recent
        return len(recent) >= MAX_FAILURES


def note_failure(key):
    with _failures_lock:
        _failures.setdefault(key, []).append(time.time())


def password_ended(u):
    """True when the person's local password sign-in has passed its end date (users.password_until, inclusive, UTC)."""
    return bool(u["password_until"]) and u["password_until"] < now()[:10]


def sign_in_label(u):
    """How a person signs in, for the badge on their page (not how the account was made: users.provider stays
    "local" when a TU Delft sign-in is linked later)."""
    if (u["provider"] or "") == "log":
        return "Not active yet"  # made from a crew name in logs
    if u["is_external"]:
        return "External crew"
    sso = bool(u["subject"]) or u["provider"] == "saml"
    password = bool(u["password_hash"]) and not password_ended(u)
    return ("TU Delft + password" if password else "TU Delft sign-in") if sso else "Password" if password else "No sign-in yet"


def user_public(u):
    return {"id": u["id"], "username": u["username"], "display_name": u["display_name"] or u["username"],
            "is_admin": bool(u["is_admin"]), "provider": u["provider"],
            "has_password": bool(u["password_hash"])}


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
                          "/indiflight.js", "/upload.js", "/preflight.js", "/download.js", "/area_editor.js", "/uas_zones.js",
                          "/edit-dialogs.js", "/person-dialog.js"):
        # kept, but checked on every page load (ETag / Last-Modified: 304 when unchanged), so a release shows at once
        resp.headers["Cache-Control"] = "no-cache"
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


@app.get("/theme.css")
def theme_css():
    return send_from_directory(PAGES_DIR, "theme.css")


@app.get("/theme.js")
def theme_js():
    """theme.js, after window.SITE: the configured site name, logos and footer text (see branding.py)."""
    with open(os.path.join(PAGES_DIR, "theme.js"), encoding="utf-8") as f:
        source = f.read()
    site = json.dumps(branding.site()).replace("<", "\\u003c")
    scripts = json.dumps(MODULES.scripts()).replace("<", "\\u003c")  # page scripts of modules (theme.js loads them)
    resp = Response(f"window.SITE = {site};\nwindow.MODULE_SCRIPTS = {scripts};\n{source}", mimetype="text/javascript")
    resp.add_etag()  # with Cache-Control: no-cache the browser asks again and gets 304 while unchanged
    return resp.make_conditional(request)


@app.get("/matlab.js")
def matlab_js():
    return send_from_directory(PAGES_DIR, "matlab.js")


@app.get("/indiflight.js")
def indiflight_js():
    return send_from_directory(PAGES_DIR, "indiflight.js")


@app.get("/area_editor.js")
def area_editor_js():
    return send_from_directory(PAGES_DIR, "area_editor.js")


@app.get("/uas_zones.js")
def uas_zones_js():
    return send_from_directory(PAGES_DIR, "uas_zones.js")


@app.get("/edit-dialogs.js")
def edit_dialogs_js():
    """The Edit <item> dialogs of the list pages and the item pages."""
    return send_from_directory(PAGES_DIR, "edit-dialogs.js")


@app.get("/person-dialog.js")
def person_dialog_js():
    """The Edit person dialog of People and the person page (administrators)."""
    return send_from_directory(PAGES_DIR, "person-dialog.js")


@app.get("/upload.js")
def upload_js():
    return send_from_directory(PAGES_DIR, "upload.js")


@app.get("/preflight.js")
def preflight_js():
    return send_from_directory(PAGES_DIR, "preflight.js")


@app.get("/download.js")
def download_js():
    return send_from_directory(PAGES_DIR, "download.js")


@app.get("/favicon.svg")
def favicon():
    return send_from_directory(PAGES_DIR, "favicon.svg", mimetype="image/svg+xml")


@app.get("/logos/<name>.svg")
def logo(name):
    return send_from_directory(os.path.join(PAGES_DIR, "logos"), name + ".svg", mimetype="image/svg+xml")


API_KEY_PREFIX = "logdb_"


def user_for_key(key):
    if not key.startswith(API_KEY_PREFIX):
        return None
    con = conn()
    h = hashlib.sha256(key.encode()).hexdigest()
    row = con.execute("SELECT k.id AS key_id, k.last_used_at AS key_used, k.read_only AS key_read_only,"
                      " k.scopes AS key_scopes, u.*"
                      " FROM api_keys k JOIN users u ON u.id = k.user_id"
                      " WHERE k.key_hash=? AND u.is_active=1 AND u.is_external=0"
                      " AND (k.expires_at IS NULL OR k.expires_at > ?)", (h, now())).fetchone()
    if row is None:
        return None
    stamp = now()
    if (row["key_used"] or "")[:16] != stamp[:16]:
        try:
            con.execute("UPDATE api_keys SET last_used_at=? WHERE id=?", (stamp, row["key_id"]))
            con.commit()
        except sqlite3.OperationalError:
            con.rollback()
    return row


def session_required():
    """Keys can upload and read, but cannot manage keys or the account."""
    if g.via_key:
        abort(403)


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
        if allowed is not None and request.url_rule is not None and not scopes.allows(
                allowed, request.method, request.endpoint):
            if allowed == ["read"] and stored is None:
                return jsonify(error="this API key is read-only"), 403
            needed = scopes.scope_for(request.endpoint)
            return jsonify(error=f"this API key does not have the {needed} scope" if needed else
                           "API keys with scopes cannot do this; use a signed-in browser"), 403
        g.user, g.via_key, g.key_scopes = user, True, allowed
        return None
    uid = session.get("uid")
    user = conn().execute("SELECT * FROM users WHERE id=? AND is_active=1 AND is_external=0", (uid,)).fetchone() if uid else None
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
    g.user = user
    if session.get("view_as"):
        target = view_as_target(conn(), user, session["view_as"])
        if target is None:  # switched off, no longer an admin, or the person can no longer sign in
            session.pop("view_as", None)
        else:
            g.real_user, g.user = user, target
            if request.endpoint in VIEW_AS_BLOCKED:
                return jsonify(error="Not possible while viewing as another user: stop viewing as them first."), 403
            return None  # no profile prompt: that is the person's own step
    if (request.method == "GET" and not request.path.startswith("/api/") and request.path != "/profile"
            and request.endpoint not in MODULES.profile_steps  # a module's step of the profile (Core.profile_step)
            and "." not in request.path.rsplit("/", 1)[-1] and profiles.needs_profile(conn(), user)):
        # pages wait for a complete profile; the API (and scripts) keep working. (The welcome message is a card on
        # the Home page, never a redirect.)
        return redirect("/profile?" + urlencode({"next": request.full_path.rstrip("?")}))
    return None


def safe_next(target):
    """A page of this site to return to after signing in; nothing or anything else (other sites, //host) goes to
    the Home page (/home)."""
    target = target or ""
    if not target.startswith("/") or target.startswith("//") or "\\" in target or any(ord(c) < 32 for c in target):
        return "/home"
    return target


# Silent TU Delft check (SAML IsPassive): the first visit to /login in a browser session goes to TU Delft without
# showing anything. With a TU Delft session the person is signed in without a click; without one TU Delft answers
# NoPassive at once and the normal login page shows (?sso=none). The session flag keeps it to one try, and signing
# out sets it so a sign-out is not undone by the next visit to /login.
SSO_CHECKED = "sso_checked"
PASSIVE_RELAY = "passive:"  # RelayState prefix: the session cookie (SameSite=Lax) is not sent with TU Delft's POST


def passive_fallback(target):
    """The login page after a silent check that did not sign anyone in."""
    return "/login?" + urlencode({"sso": "none", **({"next": target} if target != "/home" else {})})


@app.get("/login")
def login_page():
    if (saml.passive_enabled() and not session.get("uid") and not session.get(SSO_CHECKED)
            and not any(k in request.args for k in ("local", "ready", "error", "sso"))):
        session[SSO_CHECKED] = True
        return redirect("/login/tudelft?" + urlencode({"passive": "1", "next": safe_next(request.args.get("next"))}))
    return send_from_directory(PAGES_DIR, "login.html")


@app.get("/api/login-options")
def login_options():
    return jsonify(saml=saml.saml_enabled(),
                   idp_metadata_url=saml.metadata_url() if saml.saml_enabled() else None)


def unique_username(con, base):
    name = base
    n = 2
    while con.execute("SELECT 1 FROM users WHERE username=?", (name,)).fetchone():
        suffix = str(n)
        name = (base[:40 - len(suffix)] + suffix)
        n += 1
    return name


def login_saml_identity(ident):
    """Find or create a user for a finished TU Delft SAML login, then open a session."""
    subject, email = ident.get("subject"), ident.get("email")
    if not subject:
        return None, "TU Delft did not send a user id"
    con = conn()
    row = con.execute("SELECT * FROM users WHERE subject=?", (subject,)).fetchone()
    if row is None and email:
        row = con.execute("SELECT * FROM users WHERE email=? COLLATE NOCASE AND is_active=1", (email,)).fetchone()
    if row is None:
        names = qualifications.user_keys(con)
        for key in (ident.get("display_name"), ident.get("username")):
            uid = names.get((key or "").casefold()) if key else None
            if uid:
                row = con.execute("SELECT * FROM users WHERE id=? AND is_active=1 AND is_external=0", (uid,)).fetchone()
                if row:
                    break
    if row is None:
        username = unique_username(con, ident.get("netid") or ident.get("username") or "user")
        cur = con.execute(
            "INSERT INTO users (username, display_name, email, password_hash, is_admin, provider, subject, created_at)"
            " VALUES (?,?,?,?,0,'saml',?,?)",
            (username, ident.get("display_name"), email, None, subject, now()))
        row = con.execute("SELECT * FROM users WHERE id=?", (cur.lastrowid,)).fetchone()
    elif not row["is_active"]:
        return None, "this account is disabled"
    elif row["is_external"]:
        return None, "external people cannot sign in"
    else:
        sync_saml_display_name(con, row, ident.get("display_name"))
        # the email follows TU Delft's too, unless another account already has that address
        if email and email.casefold() != (row["email"] or "").casefold():
            if con.execute("SELECT 1 FROM users WHERE email=? COLLATE NOCASE AND id!=?", (email, row["id"])).fetchone():
                app.logger.warning("TU Delft email of user %s not taken: another account has it", row["id"])
            else:
                con.execute("UPDATE users SET email=? WHERE id=?", (email, row["id"]))
        # a stored transient NameID (SimpleSAMLphp: "_" + hex) never comes back: replace it with the stable id
        if not row["subject"] or (row["subject"].startswith("_") and row["subject"] != subject):
            prov = row["provider"] or ""
            if prov in ("", "log", "saml"):
                prov = "saml"
            con.execute("UPDATE users SET subject=?, provider=? WHERE id=?", (subject, prov, row["id"]))
        sync_saml_username(con, row, ident.get("netid"))
        row = con.execute("SELECT * FROM users WHERE id=?", (row["id"],)).fetchone()
    stamp = now()
    sent = json.dumps(ident.get("attributes") or {}, ensure_ascii=False, sort_keys=True)
    con.execute("UPDATE users SET last_login=?, saml_attributes=?, saml_attributes_at=? WHERE id=?",
                (stamp, sent if len(sent) <= SAML_ATTRIBUTES_MAX else None, stamp, row["id"]))
    con.commit()
    session.clear()
    session.permanent = True
    session["uid"] = row["id"]
    return row, None


def sync_saml_username(con, row, netid):
    """The username follows the NetID TU Delft sends (lowercase), unless another account already has that username
    (ignoring case), or the account still has a working local password: that password sign-in asks for the username,
    so another name would silently lock the person out of it (an administrator can still rename it in Edit account;
    a change of case only is fine, as the password sign-in ignores case)."""
    if not netid or netid == row["username"]:
        return
    if (netid != row["username"].casefold() and row["provider"] == "local" and row["password_hash"]
            and not password_ended(row)):
        app.logger.info("username of user %s kept: the account still signs in with a password", row["id"])
        return
    if con.execute("SELECT 1 FROM users WHERE username=? COLLATE NOCASE AND id!=?", (netid, row["id"])).fetchone():
        app.logger.warning("NetID of user %s not taken as username: another account has it", row["id"])
        return
    app.logger.info("username of user %s follows the TU Delft NetID", row["id"])
    con.execute("UPDATE users SET username=? WHERE id=?", (netid, row["id"]))


SSO_EMAIL_LOCKED = "The email comes from TU Delft (it follows their address at every sign-in)."


def sso_synced(user):
    """The name and email came from TU Delft: the account has signed in since they follow TU Delft's. Before that
    (an old or mistyped value) administrators can still correct them."""
    return bool(user["subject"] and user["saml_attributes_at"])


def sso_email_locked(user, email):
    """With a TU Delft sign-in the email follows TU Delft's, so Edit account only fills it in while there is none."""
    return bool(sso_synced(user) and user["email"] and email.casefold() != user["email"].casefold())


SAML_ATTRIBUTES_MAX = 64 * 1024  # a normal sign-in sends about 1 kB; more is not kept


def sync_saml_display_name(con, row, name):
    """The display name follows TU Delft's at every sign-in. As with Edit account, the old name stays a log alias
    (unless another person has it as display name), and nothing changes while the new name is another person's
    log alias."""
    name = (name or "").strip()[:80]
    old = row["display_name"]
    if not name or name == old:
        return
    alias = con.execute("SELECT user_id FROM user_aliases WHERE alias=?", (name,)).fetchone()
    if alias and alias["user_id"] != row["id"]:
        app.logger.warning("TU Delft name %r of user %s not taken: it is another person's log alias", name, row["id"])
        return
    if old and not con.execute("SELECT 1 FROM users WHERE id!=? AND display_name=? COLLATE NOCASE",
                               (row["id"], old.strip())).fetchone() \
            and not con.execute("SELECT 1 FROM user_aliases WHERE alias=?", (old,)).fetchone():
        con.execute("INSERT INTO user_aliases(user_id,alias) VALUES (?,?)", (row["id"], old))
    con.execute("UPDATE users SET display_name=? WHERE id=?", (name, row["id"]))
    assign_open_flights(con)


@app.get("/login/tudelft")
def saml_login():
    if not saml.saml_enabled():
        return redirect("/login")
    passive = request.args.get("passive") == "1"
    target = safe_next(request.args.get("next"))
    try:
        auth = saml.auth_for(request, DATA_DIR)
        url = auth.login(return_to=PASSIVE_RELAY + target if passive else target, is_passive=passive)
    except Exception:
        app.logger.exception("SAML login start failed (metadata %s)", saml.metadata_url())
        return redirect(passive_fallback(target) if passive else "/login?error=sso")
    return redirect(url)


@app.post("/saml/acs")
def saml_acs():
    if not saml.saml_enabled():
        return redirect("/login")
    relay = request.form.get("RelayState") or ""
    passive = relay.startswith(PASSIVE_RELAY)
    target = safe_next(relay[len(PASSIVE_RELAY):] if passive else relay)
    # a silent check that does not sign anyone in shows the login page without an error
    fail = passive_fallback(target) if passive else "/login?error=sso"
    try:
        auth = saml.auth_for(request, DATA_DIR)
        auth.process_response()
        errors = auth.get_errors()
        if errors or not auth.is_authenticated():
            # NoPassive (no TU Delft session) is the normal answer to a silent check, so not a warning
            (app.logger.info if passive else app.logger.warning)(
                "SAML response rejected%s: errors=%s reason=%s url=%s secure=%s host=%s",
                " (silent check)" if passive else "", errors, auth.get_last_error_reason(), request.url,
                request.is_secure, request.host)
            return redirect(fail)
        ident = saml.identity_from_auth(auth)
        user, err = login_saml_identity(ident)
    except Exception:
        app.logger.exception("SAML response handling failed")
        return redirect(fail)
    if err or user is None:
        app.logger.warning("SAML login refused for subject=%r email=%r: %s",
                           ident.get("subject"), ident.get("email"), err)
        return redirect(fail)
    return redirect(target)


@app.get("/saml/metadata")
def saml_metadata():
    auth = saml.auth_for(request, DATA_DIR)
    xml = auth.get_settings().get_sp_metadata()
    errors = auth.get_settings().validate_metadata(xml)
    if errors:
        return jsonify(error="; ".join(errors)), 500
    return Response(xml, mimetype="application/samlmetadata+xml")


@app.get("/saml/sls")
def saml_sls():
    session.clear()
    session[SSO_CHECKED] = True  # signed out: no silent sign-in on the next visit to /login
    return redirect("/login")


@app.post("/login")
def login():
    body = request.get_json(silent=True) or request.form
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""
    key = f"{request.remote_addr}|{username.lower()}"
    if too_many_failures(key):
        return jsonify(error="too many failed attempts, try again in a few minutes"), 429
    user = conn().execute("SELECT * FROM users WHERE username=? AND is_active=1 AND is_external=0 AND provider='local'",
                          (username,)).fetchone()
    # check against a dummy hash for unknown users so timing does not reveal which usernames exist
    pw_hash = (user and user["password_hash"]) or generate_password_hash("x")
    if not check_password_hash(pw_hash, password) or user is None or not user["password_hash"]:
        note_failure(key)
        return jsonify(error="wrong username or password"), 401
    if password_ended(user):  # only this password sign-in ends: TU Delft SSO keeps working
        return jsonify(error=f"Your password sign-in ended on {user['password_until']}. Ask an administrator to extend it."), 403
    con = conn()
    con.execute("UPDATE users SET last_login=? WHERE id=?", (now(), user["id"]))
    con.commit()
    session.clear()
    session.permanent = True
    session["uid"] = user["id"]
    return jsonify(user=user_public(user))


@app.post("/logout")
def logout():
    session.clear()
    session[SSO_CHECKED] = True  # signed out: no silent sign-in on the next visit to /login
    return jsonify(ok=True)


# ---------------------------------------------------------------------------------------------------------------------
# View as another user (LOGDB_VIEW_AS)
# ---------------------------------------------------------------------------------------------------------------------
# An administrator's browser session can stand in for another active account: g.user becomes that person (so every
# page, list and change follows their access and is recorded in their name) and g.real_user is the administrator.
# Credentials stay out of reach: changing the password, managing API keys and approving script sign-ins are refused.
VIEW_AS_BLOCKED = {"change_password", "create_key", "narrow_key", "revoke_all_keys", "delete_key", "cli_login_decide",
                   "dismiss_home_message",  # dismissing a Home message is the person's own step
                   "module_scopes_list", "grant_module_scope", "revoke_module_scope"}


def view_as_target(con, admin, uid):
    """The account `admin` may view the site as, or None (feature off, not an admin, themself, or no active account)."""
    if not env_bool("VIEW_AS") or not admin or not admin["is_admin"] or uid == admin["id"]:
        return None
    return con.execute("SELECT * FROM users WHERE id=? AND is_active=1 AND is_external=0 AND provider!='log'",
                       (uid,)).fetchone()


@app.post("/api/view-as/<int:uid>")
def start_view_as(uid):
    session_required()
    admin = g.real_user or g.user
    target = view_as_target(conn(), admin, uid)
    if target is None:
        abort(404)
    session["view_as"] = uid
    app.logger.warning("view as: admin %s (%s) started viewing as user %s (%s)",
                       admin["id"], admin["username"], target["id"], target["username"])
    return jsonify(user=user_public(target))


@app.post("/api/view-as/stop")
def stop_view_as():
    session_required()
    if session.pop("view_as", None) is not None and g.real_user:
        app.logger.warning("view as: admin %s (%s) stopped viewing as user %s (%s)",
                           g.real_user["id"], g.real_user["username"], g.user["id"], g.user["username"])
    return jsonify(ok=True)


@app.get("/account")
def account_page():
    return send_from_directory(PAGES_DIR, "account.html")


@app.get("/download/upload_logs.py")
def download_upload_script():
    return send_from_directory(HERE, "upload_logs.py", as_attachment=True, mimetype="text/x-python")


@app.post("/api/account/password")
def change_password():
    session_required()
    if g.user["provider"] != "local" or not g.user["password_hash"]:
        return jsonify(error="Passwords for this account are managed by its identity provider."), 403
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify(error="send a JSON object"), 400
    current, password = body.get("current_password"), body.get("password")
    if not isinstance(current, str) or not isinstance(password, str) or not 10 <= len(password) <= 1024:
        return jsonify(error="new password must be 10–1024 characters"), 400
    key = ("password-change", g.user["id"])
    if too_many_failures(key):
        return jsonify(error="Too many attempts. Try again in five minutes."), 429
    if len(current) > 1024 or not check_password_hash(g.user["password_hash"], current):
        note_failure(key)
        return jsonify(error="Current password is incorrect."), 403
    con = conn()
    con.execute("UPDATE users SET password_hash=? WHERE id=?",
                (generate_password_hash(password), g.user["id"]))
    con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL",
                (now(), g.user["id"]))
    con.commit()
    return jsonify(ok=True)


@app.get("/api/keys")
def list_keys():
    session_required()
    con = conn()
    drop_expired_keys(con, g.user["id"])
    con.commit()
    rows = con.execute("SELECT id, name, prefix, created_at, last_used_at, read_only, expires_at, scopes FROM api_keys"
                       " WHERE user_id=? ORDER BY id DESC", (g.user["id"],))
    return jsonify([key_json(r) for r in rows])


def key_json(row):
    """A key for the lists: scopes is a list, or null for an old full key (shown as full (old))."""
    return dict(row, read_only=bool(row["read_only"]), scopes=scopes.of_key(row["scopes"], row["read_only"]))


def set_key_scopes(con, key_id, user_id, body, is_admin):
    """Narrow a key to the scopes in body; a key never gets a scope it did not have."""
    row = con.execute("SELECT * FROM api_keys WHERE id=? AND user_id=?", (key_id, user_id)).fetchone()
    if row is None:
        return jsonify(error="no such key"), 404
    try:
        new = scopes.parse(body.get("scopes"), is_admin)
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    if not scopes.narrower(new, scopes.of_key(row["scopes"], row["read_only"]), is_admin):
        return jsonify(error="a key can only be narrowed; create a new key for more scopes"), 400
    con.execute("UPDATE api_keys SET scopes=?, read_only=? WHERE id=?", (" ".join(new), int(new == ["read"]), key_id))
    con.commit()
    return jsonify(ok=True, scopes=new)


@app.post("/api/keys")
def create_key():
    session_required()
    body = request.get_json(silent=True) or {}
    name = (body.get("name") or "").strip()
    if not name or len(name) > 60:
        return jsonify(error="give the key a name (max 60 characters)"), 400
    read_only = body.get("read_only", False)
    if type(read_only) is not bool:
        return jsonify(error="read_only must be true or false"), 400
    is_admin = bool(g.user["is_admin"])
    if "scopes" in body:
        try:
            chosen = scopes.parse(body["scopes"], is_admin)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
    else:  # without scopes only read (read_only is accepted for older scripts; it makes no difference now)
        chosen = ["read"]
    read_only = chosen == ["read"]
    con = conn()
    drop_expired_keys(con, g.user["id"])
    if con.execute("SELECT COUNT(*) FROM api_keys WHERE user_id=?", (g.user["id"],)).fetchone()[0] >= MAX_KEYS:
        con.commit()
        return jsonify(error=f"at most {MAX_KEYS} keys per user"), 400
    key = API_KEY_PREFIX + secrets.token_urlsafe(32)
    cur = con.execute("INSERT INTO api_keys (user_id, name, key_hash, prefix, created_at, read_only, scopes)"
                      " VALUES (?,?,?,?,?,?,?)", (g.user["id"], name, hashlib.sha256(key.encode()).hexdigest(),
                                                  key[:10], now(), int(read_only), " ".join(chosen)))
    con.commit()
    return jsonify(id=cur.lastrowid, name=name, key=key, read_only=read_only, scopes=chosen)


@app.put("/api/keys/<int:key_id>")
def narrow_key(key_id):
    """Narrow one of your keys: {"scopes": [...]}, a subset of what it has (an old full key: scopes.old_full)."""
    session_required()
    return set_key_scopes(conn(), key_id, g.user["id"], request.get_json(silent=True) or {}, bool(g.user["is_admin"]))


@app.post("/api/keys/revoke-all")
def revoke_all_keys():
    """Revoke the user's keys from script (browser) logins, or with include_manual also those made on the account
    page. The former also with an API key, so the Python and MATLAB clients can do it; include_manual needs a
    browser session, so a leaked one-week key cannot delete the long-lived keys."""
    include_manual = (request.get_json(silent=True) or {}).get("include_manual", False)
    if type(include_manual) is not bool:
        return jsonify(error="include_manual must be true or false"), 400
    if include_manual and g.via_key:
        return jsonify(error="revoking the keys made on the account page needs a signed-in browser"), 403
    con = conn()
    cur = con.execute("DELETE FROM api_keys WHERE user_id=?" + ("" if include_manual else " AND expires_at IS NOT NULL"),
                      (g.user["id"],))
    con.commit()
    return jsonify(revoked=cur.rowcount)


MAX_KEYS = 20


def drop_expired_keys(con, user_id):
    con.execute("DELETE FROM api_keys WHERE user_id=? AND expires_at IS NOT NULL AND expires_at <= ?", (user_id, now()))


# Browser login for scripts (RFC 8628 device authorization): the client gets a secret device code it polls with and
# a short user code it shows; the user opens /cli-login?code=<user code> in a signed-in browser, compares the code
# and approves. The next poll then receives a new full-access API key that expires after CLI_KEY_DAYS. The device
# code never appears in a URL, so browser history and server logs cannot be used to collect the key.
CLI_LOGIN_SECONDS, CLI_POLL_SECONDS, CLI_KEY_DAYS = 600, 5, 7
CLI_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ"  # no vowels (no words), no look-alike digits


def iso_in(seconds):
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%SZ")


def normal_user_code(code):
    code = "".join(c for c in (code or "").upper() if c.isalnum())
    return f"{code[:4]}-{code[4:]}" if len(code) == 8 else None


def cli_error(code, description, status=400):
    return jsonify(error=code, error_description=description), status


@app.post("/api/cli-login")
def cli_login_start():
    """Start a browser login for a script; the client shows user_code and opens verification_uri_complete."""
    if too_many_failures(f"cli|{request.remote_addr}"):
        return cli_error("slow_down", "too many logins from this address, try again in a few minutes", 429)
    note_failure(f"cli|{request.remote_addr}")  # counts every start: at most MAX_FAILURES per window and address
    body = request.get_json(silent=True) or request.form
    client = " ".join(str(body.get("client") or "script").split())[:80] or "script"
    con = conn()
    con.execute("DELETE FROM cli_logins WHERE expires_at <= ?", (now(),))
    device_code = secrets.token_urlsafe(32)
    for _ in range(5):
        user_code = normal_user_code("".join(secrets.choice(CLI_CODE_ALPHABET) for _ in range(8)))
        try:
            con.execute("INSERT INTO cli_logins (device_hash, user_code, client, address, created_at, expires_at)"
                        " VALUES (?,?,?,?,?,?)", (hashlib.sha256(device_code.encode()).hexdigest(), user_code,
                                                  client, request.remote_addr, now(), iso_in(CLI_LOGIN_SECONDS)))
            break
        except sqlite3.IntegrityError:
            continue
    else:
        return cli_error("server_error", "could not create a login code", 503)
    con.commit()
    base = request.host_url.rstrip("/")
    return jsonify(device_code=device_code, user_code=user_code, verification_uri=f"{base}/cli-login",
                   verification_uri_complete=f"{base}/cli-login?{urlencode({'code': user_code})}",
                   expires_in=CLI_LOGIN_SECONDS, interval=CLI_POLL_SECONDS)


@app.post("/api/cli-login/token")
def cli_login_token():
    """Poll for the key of a browser login; RFC 8628 errors until the user has approved it, then the key once."""
    body = request.get_json(silent=True) or request.form
    device_code = body.get("device_code")
    if not isinstance(device_code, str) or not device_code:
        return cli_error("invalid_request", "device_code is required")
    con = conn()
    row = con.execute("SELECT * FROM cli_logins WHERE device_hash=?",
                      (hashlib.sha256(device_code.encode()).hexdigest(),)).fetchone()
    if row is None or row["status"] == "used":
        return cli_error("invalid_grant", "unknown or already used login")
    if row["expires_at"] <= now():
        return cli_error("expired_token", "the login expired; start a new one")
    if row["status"] == "denied":
        return cli_error("access_denied", "the login was denied in the browser")
    stamp = now()
    too_fast = row["polled_at"] and (datetime.fromisoformat(stamp[:-1]) - datetime.fromisoformat(
        row["polled_at"][:-1])).total_seconds() < CLI_POLL_SECONDS - 1
    con.execute("UPDATE cli_logins SET polled_at=? WHERE id=?", (stamp, row["id"]))
    con.commit()
    if too_fast:
        return cli_error("slow_down", f"poll at most every {CLI_POLL_SECONDS} s")
    if row["status"] == "pending":
        return cli_error("authorization_pending", "waiting for approval in the browser")
    user = con.execute("SELECT * FROM users WHERE id=? AND is_active=1 AND is_external=0",
                       (row["user_id"],)).fetchone()
    if user is None:
        return cli_error("access_denied", "the approving account is disabled")
    # claim the approved login first, so two polls at the same moment cannot both receive a key
    if con.execute("UPDATE cli_logins SET status='used' WHERE id=? AND status='approved'",
                   (row["id"],)).rowcount != 1:
        con.rollback()
        return cli_error("invalid_grant", "unknown or already used login")
    name = f"Login: {row['client']}"[:60]
    drop_expired_keys(con, user["id"])
    # a new login of the same program on the same computer replaces its previous key
    con.execute("DELETE FROM api_keys WHERE user_id=? AND name=? AND expires_at IS NOT NULL", (user["id"], name))
    if con.execute("SELECT COUNT(*) FROM api_keys WHERE user_id=?", (user["id"],)).fetchone()[0] >= MAX_KEYS:
        con.rollback()
        return cli_error("access_denied", f"at most {MAX_KEYS} API keys per user; revoke one on the account page")
    key = API_KEY_PREFIX + secrets.token_urlsafe(32)
    expires = iso_in(CLI_KEY_DAYS * 86400)
    con.execute("INSERT INTO api_keys (user_id, name, key_hash, prefix, created_at, read_only, expires_at, scopes)"
                " VALUES (?,?,?,?,?,0,?,?)", (user["id"], name, hashlib.sha256(key.encode()).hexdigest(), key[:10],
                                              now(), expires, " ".join(scopes.LOGIN_SCOPES)))
    con.commit()
    return jsonify(access_token=key, token_type="Bearer", expires_in=CLI_KEY_DAYS * 86400, expires_at=expires,
                   user=user_public(user))


@app.get("/cli-login")
def cli_login_page():
    return send_from_directory(PAGES_DIR, "cli-login.html")


def pending_cli_login(con, user_code):
    """The pending login with this user code, or 404 (with a failure count against guessing codes)."""
    limit = f"cli-code|{g.user['id']}"
    if too_many_failures(limit):
        abort(429)
    row = con.execute("SELECT * FROM cli_logins WHERE user_code=? AND status='pending' AND expires_at > ?",
                      (normal_user_code(user_code) or "", now())).fetchone()
    if row is None:
        note_failure(limit)
        abort(404)
    return row


@app.get("/api/cli-login/<user_code>")
def cli_login_info(user_code):
    session_required()
    row = pending_cli_login(conn(), user_code)
    age = datetime.now(timezone.utc) - datetime.fromisoformat(row["created_at"][:-1]).replace(tzinfo=timezone.utc)
    return jsonify(user_code=row["user_code"], client=row["client"], address=row["address"],
                   created_at=row["created_at"], age_s=max(0, int(age.total_seconds())),
                   expires_at=row["expires_at"], key_days=CLI_KEY_DAYS)


@app.post("/api/cli-login/<user_code>")
def cli_login_decide(user_code):
    """Approve or deny a pending login in the signed-in browser: ``{"approve": true}``. JSON only, so another site
    cannot submit it as a form."""
    session_required()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or type(body.get("approve")) is not bool:
        return jsonify(error="approve must be true or false"), 400
    con = conn()
    row = pending_cli_login(con, user_code)
    con.execute("UPDATE cli_logins SET status=?, user_id=? WHERE id=? AND status='pending'",
                ("approved" if body["approve"] else "denied", g.user["id"], row["id"]))
    con.commit()
    return jsonify(ok=True, approved=body["approve"])


@app.delete("/api/keys/<int:key_id>")
def delete_key(key_id):
    session_required()
    con = conn()
    cur = con.execute("DELETE FROM api_keys WHERE id=? AND user_id=?", (key_id, g.user["id"]))
    con.commit()
    if cur.rowcount == 0:
        return jsonify(error="no such key"), 404
    return jsonify(ok=True)


@app.post("/api/logs/check")
def check_logs():
    """Which of these .data hashes are already stored, and uploaded by this user? Lets a client skip uploading them.
    For logs the user may see (as GET /api/logs/<id>), also the log id, name, status and its flights, so a client that
    knows a file only by its hash can attach files to the log or comment on its flights."""
    hashes = (request.get_json(silent=True) or {}).get("sha256")
    if not isinstance(hashes, list) or len(hashes) > 5000:
        return jsonify(error="send {\"sha256\": [up to 5000 hashes]}"), 400
    wanted = [h.lower() for h in hashes if isinstance(h, str) and len(h) == 64]
    con = conn()
    where, params = own_clause()
    known = {}
    for i in range(0, len(wanted), 500):
        chunk = wanted[i:i + 500]
        done = {}
        marks = ",".join("?" * len(chunk))
        for r in con.execute(f"SELECT id, sha256, name, status, uploaded_by, log_path IS NOT NULL AS has_log,"
                             f" ({where}) AS visible FROM logs WHERE sha256 IN ({marks})", (*params, *chunk)):
            # mine=False: a client uploads the file anyway, which proves it has it and adds a co-uploader.
            entry = {"has_log": bool(r["has_log"]), "mine": is_uploader(con, r["id"], r["uploaded_by"])}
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


@app.route("/api/account/email", methods=["GET", "PUT"])
def account_email():
    """Which email notifications this person gets (see mail.py)."""
    con = conn()
    if request.method == "PUT":
        choices = (request.get_json(silent=True) or {}).get("modes")
        if not isinstance(choices, dict):
            return jsonify(error="send modes as {kind: mode}"), 400
        try:
            with db.write_lock, con:
                con.execute("BEGIN IMMEDIATE")
                mail.set_preferences(con, g.user, choices)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
    return jsonify(enabled=mail.enabled(), email=g.user["email"], kinds=mail.preferences(con, g.user),
                   modes=mail.MODE_LABELS, groups=mail.GROUPS)


@app.post("/api/account/email/test")
def account_email_test():
    admin_required()
    if not mail.enabled():
        return jsonify(error="Email is not set up on this server (LOGDB_SMTP_HOST)."), 400
    if not g.user["email"]:
        return jsonify(error="Your account has no email address."), 400
    try:
        mail.send_test(g.user)
    except Exception as exc:  # noqa: BLE001 - show the relay's answer to the admin
        return jsonify(error=f"Sending failed: {exc}"), 502
    return jsonify(ok=True, email=g.user["email"])


@app.get("/api/me")
def me():
    return jsonify(user=user_public(g.user), webui_version=WEBUI_VERSION,
                   viewing_as_by=dict(id=g.real_user["id"], display_name=g.real_user["display_name"] or g.real_user["username"])
                   if g.get("real_user") else None, training=env_bool("TRAINING"),
                   **{"bookings": False, "operations": False, **MODULES.extend("me")},  # the agenda turns them on
                   documents=env_bool("DOCUMENTS"), safety=env_bool("SAFETY"),
                   can_upload=can_upload_any(conn()), person_profile=profiles.enabled(), email=mail.enabled(),
                   module_nav=MODULES.nav(bool(g.user["is_admin"]), g.user, conn()))


@app.get("/api/people")
def list_people():
    """Active accounts for PIC/PAC/GCS menus and the People directory (name and username only)."""
    rows = conn().execute(
        "SELECT id, username, display_name, is_admin, is_external FROM users WHERE is_active=1"
        " ORDER BY COALESCE(display_name, username), username")
    return jsonify([{"id": r["id"], "username": r["username"],
                     "display_name": r["display_name"] or r["username"],
                     "is_admin": bool(r["is_admin"]), "is_external": bool(r["is_external"])} for r in rows])


@app.get("/api/people-directory")
def people_directory():
    """People the current user may open, with aliases and qualifications they are allowed to see."""
    con = conn()
    allowed = qualifications.directory_user_ids(con, g.user)
    with_logs = people_with_logs(con)
    users = []
    for r in con.execute(
            "SELECT id, username, display_name, is_admin, is_external, provider FROM users WHERE is_active=1"
            " ORDER BY COALESCE(display_name, username), username"):
        if r["id"] not in allowed:
            continue
        quals = None
        if qualifications.can_see_quals(con, g.user, r["id"]):
            quals = qualifications.qualifications_payload(con, g.user, r["id"])
        users.append({"id": r["id"], "username": r["username"],
                      "display_name": r["display_name"] or r["username"],
                      "is_admin": bool(r["is_admin"]), "is_external": bool(r["is_external"]),
                      "provider": r["provider"] or "local",
                      "pending": (r["provider"] or "") == "log", "qualifications": quals,
                      "has_logs": r["id"] in with_logs,
                      "aliases": [a["alias"] for a in con.execute(
                          "SELECT alias FROM user_aliases WHERE user_id=? ORDER BY alias", (r["id"],))]})
    return jsonify(users=users)


@app.get("/api/people-pic-flights")
def people_pic_flights():
    """Small bulk read model for directory PIC totals under the shared browser flight filters."""
    allowed = qualifications.directory_user_ids(conn(), g.user)
    rows = []
    for f in logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT")):
        uid = (f.get("pic_user") or {}).get("id")
        if uid not in allowed:
            continue
        rows.append(dict(
            user_id=uid,
            **{key: f.get(key) for key in (
                "takeoff_utc", "date_override", "date_ok", "date_estimated", "duration_s",
                "flight_count", "indoor", "verdict", "operator_own")},
            simulation={"detected": bool((f.get("simulation") or {}).get("detected"))}))
    return jsonify(flights=rows)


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
        if not con.execute("SELECT 1 FROM users WHERE username=?", (a.username,)).fetchone():
            sys.exit("No such user")
        con.execute("UPDATE users SET password_hash=? WHERE username=?", (ask_password(), a.username))
        print("Password changed")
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


def people_with_logs(con):
    """Ids of users who uploaded a log or are crew on a log flight or paper record."""
    ids = {r[0] for r in con.execute("SELECT DISTINCT uploaded_by FROM logs WHERE uploaded_by IS NOT NULL"
                                     " UNION SELECT user_id FROM log_uploaders")}
    resolve = person_resolver(con)
    for a in con.execute("SELECT DISTINCT pic, pac, gcs FROM aircraft"):
        for role in ROLES:
            person = resolve(role, a[role], None)
            if person:
                ids.add(person["id"])
    for table in ("flights", "flight_records"):
        for role in ROLES:
            ids.update(r[0] for r in con.execute(
                f"SELECT DISTINCT {role}_user_id FROM {table} WHERE {role}_user_id IS NOT NULL"))
    return ids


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


def guess_drone_from_log_path(con, log_name, autopilot=None, autopilots=None):
    """If a folder in the upload path uniquely matches one fleet aircraft, use that.

    PX4 and Blackbox logs often lack a fleet nickname; the dropped folder is named after the aircraft
    even when the files sit in dated subfolders. The deepest folder is tried first, so a person or project
    folder above it does not win. Only a unique match links, so 'Quadrotor' does not steal every quad.
    With the log's autopilot family and {drone id: families it flies}, an aircraft that only flies another
    autopilot is no match (aircraft do not switch autopilots; one without logs yet still is): it is not guessed
    alone, and among several matches the only one that fits wins.
    """
    for folder in reversed(log_folder_labels(log_name)):
        hits = matching_drones_for_folder(con, folder)
        if autopilot and autopilots is not None:
            hits = [h for h in hits if not autopilots.get(h["id"]) or autopilot in autopilots[h["id"]]]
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
    """After a PX4/ArduPilot log is linked, remember the logged name and board id as aliases (not a file name)."""
    if is_file_name(logged_name, log_name):
        return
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
        except sqlite3.IntegrityError:
            pass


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


def parse_unique_id(raw):
    uid = (raw or "").strip()
    if not uid or len(uid) > 40:
        return False
    return uid


DRONE_STATUSES = ("Ready", "Maintenance", "Development", "Discard")


def parse_status(raw):
    if raw in (None, ""):
        return None
    key = str(raw).strip().casefold()
    for s in DRONE_STATUSES:
        if s.casefold() == key:
            return s
    return False


def clip_text(raw, max_len):
    v = (raw or "").strip()
    return v[:max_len] if v else None


def fold_ac(name):
    return "".join(c for c in (name or "").casefold() if c.isalnum())


def match_inventory_project(con, label):
    label = (label or "").strip()
    if not label or label.casefold() in ("none", "n/a", "-"):
        return None, None
    row = con.execute("SELECT id, name FROM projects WHERE name=?", (label,)).fetchone()
    if row:
        return row["id"], row["name"]
    want = fold_ac(label)
    hits = [r for r in con.execute("SELECT id, name FROM projects") if fold_ac(r["name"]) == want]
    if len(hits) == 1:
        return hits[0]["id"], hits[0]["name"]
    return None, label


def find_import_drone(con, name, uid):
    row = con.execute("SELECT * FROM drones WHERE unique_id=?", (uid,)).fetchone()
    if row:
        return row
    row = con.execute("SELECT * FROM drones WHERE name=?", (name,)).fetchone()
    if row:
        return row
    # Only fuzzy-match aircraft that do not already have a fleet serial, so a short
    # name like Splash cannot swallow later rows such as Splash White.
    want = fold_ac(name)
    hits = []
    for d in con.execute("SELECT * FROM drones"):
        have_uid = (d["unique_id"] or "").upper()
        if have_uid.startswith("TUD"):
            continue
        have = fold_ac(d["name"])
        if have == want or (have and len(have) >= 8 and want.startswith(have)):
            hits.append(d)
    if len(hits) == 1:
        return hits[0]
    return None


def unique_import_name(con, name, uid, drone_id=None):
    if not name_taken(con, name, drone_id):
        return name
    alt = f"{name} ({uid})"
    if len(alt) > 80:
        alt = alt[:80]
    if not name_taken(con, alt, drone_id):
        return alt
    n = 2
    while True:
        alt = f"{name} ({uid}-{n})"[:80]
        if not name_taken(con, alt, drone_id):
            return alt
        n += 1


def apply_drone_fields(con, drone_id, fields, old_name=None):
    con.execute(
        "UPDATE drones SET name=?, unique_id=?, default_project_id=?, manager_id=?, current_user=?,"
        " status=?, bought_on=?, inventory_project=?, comments=? WHERE id=?",
        (fields["name"], fields["unique_id"], fields["default_project_id"], fields["manager_id"],
         fields["current_user"], fields["status"], fields["bought_on"], fields["inventory_project"],
         fields["comments"], drone_id))
    if old_name and old_name.casefold() != fields["name"].casefold() and not name_taken(con, old_name, drone_id):
        try:
            con.execute("INSERT INTO drone_aliases (drone_id, alias) VALUES (?,?)", (drone_id, old_name))
        except sqlite3.IntegrityError:
            pass


SERIAL_PREFIX, SERIAL_DIGITS = "TUD", 5
SERIAL_FIRST = 401  # numbers up to TUD00400 may belong to old aircraft that are no longer listed: never reuse them


def next_serial(con):
    """The lowest free TUDxxxxx serial from SERIAL_FIRST on, so gaps left by removed aircraft there are filled first."""
    used = {int(r[0][len(SERIAL_PREFIX):]) for r in con.execute(
        "SELECT unique_id FROM drones WHERE unique_id LIKE ?", (SERIAL_PREFIX + "%",))
        if re.fullmatch(SERIAL_PREFIX + r"\d{%d}" % SERIAL_DIGITS, r[0], re.IGNORECASE)}
    n = next(i for i in range(SERIAL_FIRST, SERIAL_FIRST + len(used) + 1) if i not in used)
    return f"{SERIAL_PREFIX}{n:0{SERIAL_DIGITS}d}"


def unique_id_taken(con, uid, drone_id=None):
    row = con.execute("SELECT id FROM drones WHERE unique_id=?", (uid,)).fetchone()
    return bool(row and row["id"] != drone_id)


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
    learned = []
    for a in con.execute(f"SELECT id, name, ac_id, drone_id, mcu_uid, simulation FROM aircraft WHERE {where}",
                         params).fetchall():
        override = con.execute("SELECT drone_id FROM log_aircraft_links WHERE log_id=? AND ac_id=?",
                               (log_id, a["ac_id"])).fetchone()
        key = (a["name"] or "").strip().casefold()
        ambiguous = key in names and names[key] is None
        # The autopilot board ID (parser 1.9.0+) identifies the hardware; not in simulation (a PC machine ID).
        board = a["mcu_uid"] if a["mcu_uid"] and not (json.loads(a["simulation"] or "{}") or {}).get("detected") else None
        d = drones.get(override["drone_id"]) if override else resolve_drone(names, drones, a["name"])
        if board and d is not None and boards.get(board, 0) == 0:  # learn it from a hand link or a clear name
            boards[board] = d["id"]
            con.execute("INSERT OR IGNORE INTO drone_boards (mcu_uid, drone_id, source, created_at) VALUES (?,?,?,?)",
                        (board, d["id"], "manual" if override else "auto", now()))
            learned.append(board)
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
            autopilots = None if counts is None else {
                drone: {f for f, n in c.items() if n - (f == autopilot and drone == a["drone_id"]) > 0}
                for drone, c in counts.items()}
            d = guess_drone_from_log_path(con, log_name, autopilot, autopilots)
        if d is not None and not ambiguous and not override and remember_identity:
            remember_drone_log_identity(con, d["id"], a["name"], log_name)
            drones, names = drone_name_map(con)
            if cache is not None:
                cache["names"] = drones, names
        new_id = d["id"] if d else None
        if new_id != a["drone_id"]:
            con.execute("UPDATE aircraft SET drone_id=? WHERE id=?", (new_id, a["id"]))
    for board in learned:  # earlier recordings of this board that no name could place
        for r in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE mcu_uid=? AND drone_id IS NULL AND log_id!=?",
                             (board, log_id)).fetchall():
            link_log_aircraft(con, r["log_id"], cache=cache)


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


def relink_all_aircraft(con):
    cache = {}
    for r in con.execute("SELECT id FROM logs").fetchall():
        link_log_aircraft(con, r["id"], cache=cache)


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
        " f.preflight_special, f.tags, f.track_origin_place_id FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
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


def current_drone_project_id(periods):
    open_ = [p for p in periods if not p.get("end_date")]
    if len(open_) == 1:
        return open_[0]["project_id"]
    if periods:
        return max(periods, key=lambda p: (p.get("end_date") or p["start_date"] or "", p["start_date"] or ""))["project_id"]
    return None


def validate_drone_periods(periods):
    """periods is a list of {project_id, start_date, end_date}. Returns an error string or None."""
    if not periods:
        return None
    cleaned = []
    for p in periods:
        pid = parse_project_id(p.get("project_id"))
        if not pid:
            return "each period needs a project"
        start = parse_date_override(p.get("start_date"))  # None: from the start (only the first period)
        end = parse_date_override(p.get("end_date")) if p.get("end_date") not in (None, "") else None
        if start is False or end is False:
            return "enter dates as YYYY-MM-DD"
        if end and start and end < start:
            return "until must be on or after from"
        cleaned.append({"project_id": pid, "start_date": start, "end_date": end})
    if sum(1 for p in cleaned if p["start_date"] is None) > 1:
        return "only the first period can be without a from date"
    cleaned.sort(key=lambda p: (p["start_date"] or "", p["end_date"] or "9999-12-31"))
    prev_end = None
    for p in cleaned:
        end = p["end_date"] or "9999-12-31"
        if prev_end and (p["start_date"] or "") <= prev_end:
            return "these dates overlap; one aircraft cannot be on two projects on the same day"
        prev_end = end
    return None


def replace_drone_periods(con, drone_id, periods):
    err = validate_drone_periods(periods)
    if err:
        return err
    cleaned = []
    for p in periods:
        start = parse_date_override(p.get("start_date"))
        end = parse_date_override(p.get("end_date")) if p.get("end_date") not in (None, "") else None
        cleaned.append({"project_id": int(p["project_id"]), "start_date": start, "end_date": end})
    con.execute("DELETE FROM drone_projects WHERE drone_id=?", (drone_id,))
    for p in cleaned:
        if not live_project(con, p["project_id"]):
            return "no such project"
        con.execute(
            "INSERT INTO drone_projects (drone_id, project_id, start_date, end_date) VALUES (?,?,?,?)",
            (drone_id, p["project_id"], p["start_date"], p["end_date"]))
    current = current_drone_project_id(cleaned)
    con.execute("UPDATE drones SET default_project_id=? WHERE id=?", (current, drone_id))
    redo_undated_projects(con, drone_id=drone_id)
    return None


def only_project_of_drone(con, drone_id):
    """The project of an aircraft whose timeline is one period without start or end date: right whatever the day."""
    rows = con.execute("SELECT project_id, start_date, end_date FROM drone_projects WHERE drone_id=?",
                       (drone_id,)).fetchall()
    if len(rows) == 1 and not rows[0]["start_date"] and not rows[0]["end_date"]:
        return live_project(con, rows[0]["project_id"])
    return None


def pick_flight_project(con, row, resolve):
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


def import_drone_project_period(con, drone_id, project_id, start):
    periods = drone_periods(con, drone_id)
    before = [dict(p) for p in periods if (p["start_date"] or "") < start]
    after = [dict(p) for p in periods if (p["start_date"] or "") > start]
    previous_day = (datetime.strptime(start, "%Y-%m-%d").date() - timedelta(days=1)).isoformat()
    for p in before:
        if not p["end_date"] or p["end_date"] >= start:
            p["end_date"] = previous_day
    next_start = min((p["start_date"] for p in after), default=None)
    end = ((datetime.strptime(next_start, "%Y-%m-%d").date() - timedelta(days=1)).isoformat()
           if next_start else None)
    err = replace_drone_periods(con, drone_id, [
        *before, {"project_id": project_id, "start_date": start, "end_date": end}, *after])
    if err:
        raise historical.RecordError(err)
    rows = con.execute(
        "SELECT f.id, f.takeoff_utc, l.start_utc AS log_start_utc, l.date_override"
        " FROM flights f JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
        " WHERE a.drone_id=? AND (f.project_source='timeline'"
        " OR (f.project_source IS NULL AND f.project_id IS NULL))", (drone_id,)).fetchall()
    for row in rows:
        day = flight_calendar_day(row["takeoff_utc"], row["log_start_utc"], row["date_override"])
        if day and day >= start and (end is None or day <= end):
            con.execute("UPDATE flights SET project_id=?, project_source='timeline' WHERE id=?",
                        (project_id, row["id"]))


def paired_flight_project(con, f):
    """Project of the linked recording of the same flight, for a recording under a shared (ambiguous) airframe name
    that is not linked to an aircraft itself: the logbook takes its aircraft from that partner (merge_sources),
    so its project, and the log's project for access, follow it too. A split decision keeps them apart."""
    if f["drone_id"] or not con.execute("SELECT 1 FROM ambiguous_drone_names WHERE name=TRIM(?) COLLATE NOCASE",
                                        (f["name"] or "",)).fetchone():
        return None
    days = clock_shift_days(f["log_start_utc"], f["date_override"]) or 0
    start = _ts(shift_iso(f["takeoff_utc"], days))
    if start is None:
        return None
    end = _ts(shift_iso(f["landing_utc"], days)) or start + (f["duration_s"] or 0)
    best = None
    for g in con.execute(
            "SELECT f.id, f.idx, a.ac_id, a.log_id, f.project_id, f.takeoff_utc, f.landing_utc, f.duration_s,"
            " l.start_utc, l.date_override"
            " FROM flights f JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
            " WHERE a.drone_id IS NOT NULL AND f.project_id IS NOT NULL AND a.log_id!=? AND l.log_type!=?"
            " AND f.takeoff_utc BETWEEN ? AND ?",
            (f["log_id"], f["log_type"], shift_iso(f["takeoff_utc"], days - 1), shift_iso(f["takeoff_utc"], days + 1))):
        g_days = clock_shift_days(g["start_utc"], g["date_override"])
        g_start = _ts(shift_iso(g["takeoff_utc"], g_days))
        if g_start is None:
            continue
        g_end = _ts(shift_iso(g["landing_utc"], g_days)) or g_start + (g["duration_s"] or 0)
        if g_start > end + SAME_FLIGHT_SLACK_S or g_end < start - SAME_FLIGHT_SLACK_S:
            continue
        mine, theirs = (f["log_id"], f["ac_id"], f["idx"]), (g["log_id"], g["ac_id"], g["idx"])
        if con.execute("SELECT 1 FROM source_links WHERE same=0 AND ((a_log_id=? AND a_ac_id=? AND a_idx=?"
                       " AND b_log_id=? AND b_ac_id=? AND b_idx=?) OR (a_log_id=? AND a_ac_id=? AND a_idx=?"
                       " AND b_log_id=? AND b_ac_id=? AND b_idx=?))", (*mine, *theirs, *theirs, *mine)).fetchone():
            continue  # a person split these recordings
        score = abs(g_start - start) + abs(g_end - end)
        if best is None or score < best[0]:
            best = (score, g["project_id"])
    return live_project(con, best[1]) if best else None


def assign_log_flights(con, log_id, kept=None):
    """Fill empty flight projects, restoring kept values from a re-parse first."""
    kept = kept or {}
    resolve = person_resolver(con)
    log = con.execute("SELECT uploaded_by, project_id, upload_tags FROM logs WHERE id=?", (log_id,)).fetchone()
    if log is None:
        return
    for f in con.execute(
            "SELECT f.id, f.idx, f.project_id, f.project_source, f.takeoff_utc, f.landing_utc, f.duration_s, a.ac_id,"
            " a.drone_id, a.pic, a.gcs, a.name, a.log_id, l.log_type, l.uploaded_by, l.start_utc AS log_start_utc,"
            " l.date_override"
            " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id"
            " WHERE a.log_id=?", (log_id,)):
        restore = kept.get((f["ac_id"], f["idx"])) or {}
        if not restore and log["upload_tags"]:  # a new flight: the tags given with the upload (tags.py)
            con.execute("UPDATE flights SET tags=? WHERE id=?", (log["upload_tags"], f["id"]))
        if restore:
            con.execute("UPDATE flights SET pic_user_id=?, pac_user_id=?, gcs_user_id=?, comment=?, hidden=?, operator_id=?,"
                        " category=?, authorisation_id=?, verdict_override=?, goal_override=?, preflight_by=?, preflight_at=?,"
                        " preflight_special=?, tags=?, track_origin_place_id=? WHERE id=?",
                        (restore.get("pic_user_id"), restore.get("pac_user_id"), restore.get("gcs_user_id"),
                         restore.get("comment"), restore.get("hidden", 0), restore.get("operator_id"),
                         restore.get("category"), restore.get("authorisation_id"), restore.get("verdict_override"),
                         restore.get("goal_override"), restore.get("preflight_by"), restore.get("preflight_at"),
                         restore.get("preflight_special"), restore.get("tags"), restore.get("track_origin_place_id"),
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
        pid, source = pick_flight_project(con, f, resolve)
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


def fill_drone_defaults(con, drone_id):
    """Fill unassigned flights from this aircraft's project timeline."""
    assign_open_flights(con)


# ---------------------------------------------------------------------------------------------------------------------
# Named places (shapes drawn on a map) for takeoff/landing locations
# ---------------------------------------------------------------------------------------------------------------------
def _valid_shape(sh):
    try:
        if sh["type"] == "circle":
            lat, lon = map(float, sh["center"])
            return {"type": "circle", "center": [lat, lon], "radius_m": float(sh["radius_m"])} if float(sh["radius_m"]) > 0 else None
        if sh["type"] == "polygon":
            pts = [[float(p[0]), float(p[1])] for p in sh["points"]]
            return {"type": "polygon", "points": pts} if len(pts) >= 3 else None
    except (KeyError, TypeError, ValueError, IndexError):
        pass
    return None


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


@app.get("/api/places")
def list_places():
    """Named places with the (real) flights the current user can see in them, plus the takeoff/landing positions
    of those flights rounded to ~100 m as a hint where to draw. Admins get every place; others only the places
    that appear on a flight they can see."""
    con = conn()
    admin = bool(g.user["is_admin"])
    dates = {}
    for key in ("from", "to"):
        value = request.args.get(key, "")
        if value:
            try:
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                    raise ValueError
                datetime.strptime(value, "%Y-%m-%d")
            except ValueError:
                return jsonify(error=f"Invalid {key} date; use YYYY-MM-DD."), 400
        dates[key] = value
    if dates["from"] and dates["to"] and dates["from"] > dates["to"]:
        return jsonify(error="The end date must be on or after the start date."), 400
    stats, pts, visible_places = {}, {}, set()
    include_nonflights = request.args.get("nonflights") == "1"
    include_unknown_dates = request.args.get("unknown_dates") == "1"
    include_indoor = request.args.get("indoor") != "0"
    operator = request.args.get("operator", "all")  # all | own | other, as the flight filters
    if operator not in ("all", "own", "other"):
        return jsonify(error="operator must be all, own or other."), 400
    category = request.args.get("category", "all")  # all | a category | unknown | check, as the flight filters
    if category not in ("all", "unknown", "check", *categories.CATEGORIES):
        return jsonify(error="unknown category filter."), 400
    # tags as the flight filters: only with any of `tags`, none of `not_tags`; hidden ones only when asked for
    only = {t.casefold() for t in request.args.get("tags", "").split(",") if t}
    leave_out = {t.casefold() for t in request.args.get("not_tags", "").split(",") if t}
    for f in logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT")):
        place_ids = {f.get("takeoff_place_id"), f.get("landing_place_id")} - {None}
        visible_places.update(place_ids)
        entry_tags = {t.casefold() for t in f.get("tags") or []}
        if ((only and not only & entry_tags) or leave_out & entry_tags
                or {t.casefold() for t in f.get("tags_hidden") or []} - only):
            continue
        if not include_indoor and f.get("indoor"):
            continue
        if (operator == "own" and not f["operator_own"]) or (operator == "other" and f["operator_own"]):
            continue
        if category != "all" and not (f["category_check"] if category == "check"
                                      else not f["category"] if category == "unknown" else f["category"] == category):
            continue
        real = f.get("verdict") not in ("ground", "uncertain")
        day = ((f.get("takeoff_utc") or f.get("date_override") or "") if f.get("date_ok")
               else (f.get("date_override") or ""))[:10]
        if not include_nonflights and (not real or (f.get("simulation") or {}).get("detected")):
            continue
        if not day:
            if not include_unknown_dates:
                continue
        elif (dates["from"] and day < dates["from"]) or (dates["to"] and day > dates["to"]):
            continue
        for pid in place_ids:
            s = stats.setdefault(pid, {"flights": 0, "seconds": 0.0, "last": None})
            s["flights"] += f.get("flight_count", 1)
            s["seconds"] += f.get("duration_s") or 0
            s["last"] = max(s["last"] or "", f.get("takeoff_utc") or "") or None
        for end in ("takeoff", "landing"):
            lat, lon = f.get(end + "_lat"), f.get(end + "_lon")
            if lat is not None and lon is not None:
                k = (round(lat, 3), round(lon, 3))
                point = pts.setdefault(k, {"count": 0, "unnamed_count": 0})
                point["count"] += 1
                if f.get(end + "_place_id") is None:
                    point["unnamed_count"] += 1
    places = [dict(id=r["id"], name=r["name"], indoor=bool(r["indoor"]), bookable=bool(r["bookable"]),
                   max_height_m=r["max_height_m"], flight_area=json.loads(r["flight_area"]) if r["flight_area"] else None,
                   flight_area_inside=ground_risk.assess(json.loads(r["flight_area"]) if r["flight_area"] else None,
                                                         r["max_height_m"], json.loads(r["shape"]))["inside"],
                   **MODULES.extend("place", con, r, admin),  # e.g. the agenda's booking settings
                   shape=json.loads(r["shape"]),
                   country=r["country"], operator_id=r["operator_id"], category=r["category"], authorisation_id=r["authorisation_id"],
                   **stats.get(r["id"], {"flights": 0, "seconds": 0.0, "last": None}))
              for r in con.execute("SELECT * FROM places ORDER BY name") if admin or r["id"] in visible_places]
    return jsonify(places=places, points=[{"lat": k[0], "lon": k[1], **n} for k, n in pts.items()],
                   admin=admin, countries=countries.choices(), operations=bool(MODULES.extend("me").get("operations")))


@app.post("/api/admin/places")
def admin_add_place():
    admin_required()
    body = request.get_json(silent=True) or {}
    name, shape = (body.get("name") or "").strip(), _valid_shape(body.get("shape"))
    if not name or len(name) > 80 or shape is None:
        return jsonify(error="a name (max 80 characters) and a valid shape are required"), 400
    con = conn()
    operator_id = operators.parse_id(con, body.get("operator_id"))
    if operator_id is False:
        return jsonify(error="no such operator"), 400
    try:
        category, authorisation_id = categories.parse(con, body)
    except categories.CategoryError as exc:
        return jsonify(error=str(exc)), exc.status
    try:
        country = countries.parse(body.get("country"))
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    if type(body.get("bookable", False)) is not bool:
        return jsonify(error="bookable must be true or false"), 400
    cur = con.execute("INSERT INTO places (name, indoor, shape, operator_id, category, authorisation_id, country, bookable)"
                      " VALUES (?,?,?,?,?,?,?,?)", (name, int(bool(body.get("indoor"))), json.dumps(shape), operator_id,
                                                    category, authorisation_id, country,
                                                    int(body.get("bookable", False) and not body.get("indoor"))))
    con.commit()
    return jsonify(id=cur.lastrowid)


@app.put("/api/admin/places/<int:place_id>")
def admin_update_place(place_id):
    admin_required()
    body = request.get_json(silent=True) or {}
    con = conn()
    row = con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone()
    if row is None:
        abort(404)
    name = (body.get("name") or row["name"]).strip()
    shape = _valid_shape(body["shape"]) if "shape" in body else json.loads(row["shape"])
    if not name or len(name) > 80 or shape is None:
        return jsonify(error="invalid name or shape"), 400
    indoor = int(bool(body["indoor"])) if "indoor" in body else row["indoor"]
    if "bookable" in body and type(body["bookable"]) is not bool:
        return jsonify(error="bookable must be true or false"), 400
    bookable = int(body["bookable"]) if "bookable" in body else row["bookable"]
    height = body["max_height_m"] if "max_height_m" in body else row["max_height_m"]
    if height is not None and (type(height) is not int or not 1 <= height <= 1000):
        return jsonify(error="the maximum height is a whole number of metres (1 to 1000)"), 400
    try:  # outdoor operations: the default flight area (null removes it)
        area = ground_risk.parse_area(body["flight_area"]) if "flight_area" in body else (
            json.loads(row["flight_area"]) if row["flight_area"] else None)
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    operator_id = operators.parse_id(con, body["operator_id"]) if "operator_id" in body else row["operator_id"]
    if operator_id is False:
        return jsonify(error="no such operator"), 400
    category, authorisation_id = row["category"], row["authorisation_id"]
    if "category" in body or "authorisation_id" in body:
        try:
            category, authorisation_id = categories.parse(con, body)
        except categories.CategoryError as exc:
            return jsonify(error=str(exc)), exc.status
    try:
        country = countries.parse(body["country"]) if "country" in body else row["country"]
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    try:  # settings of modules (the agenda: how the location is booked); they may write their own settings here
        extra = MODULES.extend("place_save", con, body, place_id, row)
    except ValueError as exc:
        con.rollback()
        return jsonify(error=str(exc)), 400
    unknown = set(extra) - {c[1] for c in con.execute("PRAGMA table_info(places)")}
    if unknown:
        raise ValueError(f"a module saves unknown location columns: {sorted(unknown)}")
    fields = dict(name=name, indoor=indoor, shape=json.dumps(shape), operator_id=operator_id, category=category,
                  authorisation_id=authorisation_id, country=country, bookable=bookable, max_height_m=height,
                  flight_area=json.dumps(area) if area else None, **extra)
    con.execute(f"UPDATE places SET {', '.join(k + '=?' for k in fields)} WHERE id=?", (*fields.values(), place_id))
    con.commit()
    return jsonify(ok=True)


@app.delete("/api/admin/places/<int:place_id>")
def admin_delete_place(place_id):
    admin_required()
    con = conn()
    if con.execute("SELECT 1 FROM flight_records WHERE place_id=?", (place_id,)).fetchone():
        return jsonify(error="This location has historical records. Reassign or remove those records first."), 409
    con.execute("UPDATE users SET home_place_id=NULL WHERE home_place_id=?", (place_id,))  # also for older databases
    for table in ("flights", "projects"):
        con.execute(f"UPDATE {table} SET track_origin_place_id=NULL WHERE track_origin_place_id=?", (place_id,))
    con.execute("DELETE FROM places WHERE id=?", (place_id,))
    con.commit()
    return jsonify(ok=True)


@app.get("/api/operators")
def list_operators():
    """UAS operators flights can be flown under (operators.py); a reference catalog, like projects. Each with the
    qualification types needed to choose it (choices.py) and whether the signed-in person may."""
    con = conn()
    rules, may = choices.rules(con), choices.allowed(con, g.user)["operators"]
    catalog = [dict(o, qualification_types=rules.get(("operator", str(o["id"])), []), may_choose=may.get(o["id"], True))
               for o in operators.catalog(con)]
    return jsonify(operators=catalog, admin=bool(g.user["is_admin"]), countries=countries.choices(),
                   qualification_types=qualification_type_list(con))


def qualification_type_list(con):
    """The active qualification types, for the "Who may choose" fields."""
    return [dict(r) for r in con.execute("SELECT id, name, grp FROM qualification_types WHERE active=1"
                                         " ORDER BY sort_order, name COLLATE NOCASE")]


@app.post("/api/operators")
def add_operator():
    """Anyone who flies can add the operator of a new partner; changing or removing operators, and marking our
    own, stays with admins."""
    session_required()
    body = request.get_json(silent=True)
    if isinstance(body, dict) and body.get("own") and not g.user["is_admin"]:
        return jsonify(error="Only an administrator can mark our own operator."), 403
    if isinstance(body, dict) and body.get("qualification_types") and not g.user["is_admin"]:
        return jsonify(error="Only an administrator decides who may choose an operator."), 403
    con = conn()
    try:
        operator_id = operators.save(con, operators.validate(con, body), now())
        if isinstance(body, dict) and "qualification_types" in body:
            choices.set_types(con, "operator", operator_id, choices.parse_types(con, body["qualification_types"]))
    except (operators.OperatorError, choices.ChoiceError) as exc:
        con.rollback()
        return jsonify(error=str(exc)), exc.status
    con.commit()
    return jsonify(id=operator_id), 201


@app.post("/api/admin/operators")
@app.put("/api/admin/operators/<int:operator_id>")
def admin_save_operator(operator_id=None):
    admin_required()
    con = conn()
    if operator_id is not None and not con.execute("SELECT 1 FROM operators WHERE id=?", (operator_id,)).fetchone():
        return jsonify(error="no such operator"), 404
    body = request.get_json(silent=True)
    try:
        values = operators.validate(con, body, operator_id)
        operator_id = operators.save(con, values, now(), operator_id)
        if "qualification_types" in body:  # who may choose it (choices.py)
            choices.set_types(con, "operator", operator_id, choices.parse_types(con, body["qualification_types"]))
    except (operators.OperatorError, choices.ChoiceError) as exc:
        con.rollback()
        return jsonify(error=str(exc)), exc.status
    con.commit()
    return jsonify(id=operator_id)


@app.delete("/api/admin/operators/<int:operator_id>")
def admin_delete_operator(operator_id):
    admin_required()
    con = conn()
    if not con.execute("SELECT 1 FROM operators WHERE id=?", (operator_id,)).fetchone():
        return jsonify(error="no such operator"), 404
    used = {label: n for label, n in operators.usage(con, operator_id, MODULES.collect("choice_tables")).items() if n}
    if used:
        return jsonify(error="This operator is used by " + ", ".join(f"{n} {label}" for label, n in used.items())
                       + ". Choose another operator there first."), 409
    choices.forget(con, "operator", operator_id)
    con.execute("DELETE FROM operators WHERE id=?", (operator_id,))
    con.commit()
    return jsonify(ok=True)


@app.get("/api/authorisations")
def list_authorisations():
    """Operation categories and the authorisations (ROCs, operational authorisations) flights are flown under."""
    con = conn()
    used = {}  # where each authorisation is set by hand (flights by the date rule are not counted)
    for table, key in (("flights", "flights"), ("flight_records", "paper_records"), ("projects", "projects"),
                       ("places", "locations"),
                       *[(t, label.replace(" ", "_")) for label, t in MODULES.collect("choice_tables")]):
        for row in con.execute(f"SELECT authorisation_id, COUNT(*) FROM {table} WHERE authorisation_id IS NOT NULL"
                               " GROUP BY authorisation_id"):
            used.setdefault(row[0], {})[key] = row[1]
    rules, may = choices.rules(con), choices.allowed(con, g.user)  # who may choose each (choices.py)
    catalog = [dict(a, used=used.get(a["id"], {}), qualification_types=rules.get(("authorisation", str(a["id"])), []),
                    may_choose=may["authorisations"].get(a["id"], True)) for a in categories.catalog(con)]
    category_rules = {key: rules.get(("category", key), []) for key in categories.CATEGORIES}
    return jsonify(authorisations=catalog, categories=categories.CATEGORIES, admin=bool(g.user["is_admin"]),
                   category_rules=category_rules, may_choose_categories=may["categories"],
                   free_categories=list(choices.FREE_CATEGORIES), qualification_types=qualification_type_list(con))


@app.put("/api/admin/categories/<key>")
def admin_category_rule(key):
    """Who may choose a category (choices.py): {"qualification_types": [ids]}; [] = everyone. OPEN is always free."""
    admin_required()
    if key not in categories.CATEGORIES or key in choices.FREE_CATEGORIES:
        return jsonify(error="No such category, or one everyone may choose."), 404
    con = conn()
    try:
        choices.set_types(con, "category", key, choices.parse_types(con, (request.get_json(silent=True) or {})
                                                                    .get("qualification_types")))
    except choices.ChoiceError as exc:
        con.rollback()
        return jsonify(error=str(exc)), exc.status
    con.commit()
    return jsonify(ok=True)


@app.post("/api/admin/authorisations")
@app.put("/api/admin/authorisations/<int:authorisation_id>")
def admin_save_authorisation(authorisation_id=None):
    admin_required()
    con = conn()
    if authorisation_id is not None and not con.execute(
            "SELECT 1 FROM authorisations WHERE id=?", (authorisation_id,)).fetchone():
        return jsonify(error="no such authorisation"), 404
    body = request.get_json(silent=True)
    try:
        values = categories.validate(con, body, authorisation_id)
        authorisation_id = categories.save(con, values, now(), authorisation_id, MODULES.collect("choice_tables"))
        if "qualification_types" in body:  # who may choose it (choices.py)
            choices.set_types(con, "authorisation", authorisation_id,
                              choices.parse_types(con, body["qualification_types"]))
    except (categories.CategoryError, choices.ChoiceError) as exc:
        con.rollback()
        return jsonify(error=str(exc)), exc.status
    con.commit()
    return jsonify(id=authorisation_id)


@app.delete("/api/admin/authorisations/<int:authorisation_id>")
def admin_delete_authorisation(authorisation_id):
    admin_required()
    con = conn()
    if not con.execute("SELECT 1 FROM authorisations WHERE id=?", (authorisation_id,)).fetchone():
        return jsonify(error="no such authorisation"), 404
    used = {label: n for label, n in categories.usage(con, authorisation_id, MODULES.collect("choice_tables")).items() if n}
    if used:
        return jsonify(error="This authorisation is used by " + ", ".join(f"{n} {label}" for label, n in used.items())
                       + ". Choose another one there first."), 409
    choices.forget(con, "authorisation", authorisation_id)
    con.execute("DELETE FROM authorisations WHERE id=?", (authorisation_id,))
    con.commit()
    return jsonify(ok=True)


PLACE_CSV_COLUMNS = ("place", "lat", "lon", "radius_m", "indoor", "country")
# Columns of logbooks/places.csv that the database does not keep; they are accepted and ignored.
PLACE_CSV_IGNORED = ("timezone", "log_names", "source", "confirmed")


@app.post("/api/admin/places/import")
def admin_import_places():
    """Create or update circular places by name from a CSV (place, lat, lon, radius_m, indoor).
    With the form field preview=1 nothing is written. One bad row imports nothing."""
    admin_required()
    con = conn()
    preview = request.form.get("preview") == "1"
    try:
        headers, rows = read_catalog_csv()
        missing = [c for c in PLACE_CSV_COLUMNS[:4] if c not in headers]
        unknown = set(headers) - set(PLACE_CSV_COLUMNS) - set(PLACE_CSV_IGNORED)
        if missing or unknown:
            raise historical.RecordError("CSV columns are place, lat, lon, radius_m and optionally indoor and country"
                                         + (f"; missing {', '.join(missing)}" if missing else "")
                                         + (f"; unknown {', '.join(sorted(unknown))}" if unknown else "") + ".")
        existing = {}
        for r in con.execute("SELECT * FROM places"):
            existing.setdefault(r["name"].casefold(), []).append(r)
        result, seen = [], {}
        for line, rec in rows:
            name = rec["place"]
            if not name or len(name) > 80:
                raise historical.RecordError(f"Row {line}: place name is required (max 80 characters).")
            if name.casefold() in seen:
                raise historical.RecordError(f"Row {line}: place '{name}' is already on row {seen[name.casefold()]}.")
            seen[name.casefold()] = line
            try:
                lat, lon, radius = float(rec["lat"]), float(rec["lon"]), float(rec["radius_m"])
            except ValueError:
                raise historical.RecordError(f"Row {line}: lat, lon and radius_m must be numbers.") from None
            if not (-90 <= lat <= 90 and -180 <= lon <= 180 and 0 < radius <= 100_000):
                raise historical.RecordError(f"Row {line}: lat/lon out of range or radius_m not between 0 and 100000.")
            indoor_text = rec.get("indoor", "").casefold()
            if indoor_text not in ("", "yes", "no", "1", "0", "true", "false"):
                raise historical.RecordError(f"Row {line}: indoor must be yes or no.")
            indoor = int(indoor_text in ("yes", "1", "true"))
            try:  # an empty or missing country keeps the one already set
                country = countries.parse(rec.get("country"))
            except ValueError as exc:
                raise historical.RecordError(f"Row {line}: {exc}.") from None
            shape = {"type": "circle", "center": [lat, lon], "radius_m": radius}
            matches = existing.get(name.casefold(), [])
            if len(matches) > 1:
                raise historical.RecordError(f"Row {line}: more than one place is called '{name}'. Rename or delete one first.")
            item = dict(line=line, name=name, indoor=bool(indoor), shape=shape, country=country, warning=None)
            if not matches:
                item["action"] = "create"
            else:
                old = matches[0]
                item["id"] = old["id"]
                old_shape = json.loads(old["shape"])
                if country is None:
                    item["country"] = old["country"]
                if old_shape == shape and old["indoor"] == indoor and old["name"] == name and old["country"] == item["country"]:
                    item["action"] = "unchanged"
                else:
                    item["action"] = "update"
                    if old_shape["type"] == "polygon":
                        item["warning"] = "replaces a polygon drawn on the map with a circle"
            result.append(item)
        if not preview:
            with db.write_lock, con:
                con.execute("BEGIN IMMEDIATE")
                for item in result:
                    values = (item["name"], int(item["indoor"]), json.dumps(item["shape"]), item["country"])
                    if item["action"] == "create":
                        item["id"] = con.execute("INSERT INTO places (name, indoor, shape, country) VALUES (?,?,?,?)",
                                                 values).lastrowid
                    elif item["action"] == "update":
                        con.execute("UPDATE places SET name=?, indoor=?, shape=?, country=? WHERE id=?",
                                    (*values, item["id"]))
        counts = {a: sum(i["action"] == a for i in result) for a in ("create", "update", "unchanged")}
        return jsonify(preview=preview, rows=result, created=counts["create"], updated=counts["update"],
                       unchanged=counts["unchanged"])
    except (historical.RecordError, csv.Error) as exc:
        return jsonify(error=str(exc)), 400


@app.get("/api/admin/places/template")
def places_csv_template():
    admin_required()
    return Response(",".join(PLACE_CSV_COLUMNS + PLACE_CSV_IGNORED) + "\n"
                    'Example field,52.0,4.4,500,no,NL,Europe/Amsterdam,Field;Example,"survey, 2026",yes\n',
                    mimetype="text/csv", headers={"Content-Disposition": 'attachment; filename="places.csv"'})


def admin_required():
    if not g.user["is_admin"]:
        abort(403)
    g.audit_admin = True  # a change in this request is recorded in the Audit log (audit.py)


# --- Admin roles of modules (LOGDB_SCOPES, modules/__init__.py), granted per person by an administrator in People (Edit
# account); nobody has one by default (being an administrator gives none); refused while viewing as someone else.
def scope_actor(user):
    return user["display_name"] or user["username"]


def module_scopes_required():
    session_required()
    admin_required()
    if not MODULES.scopes:
        abort(404)


@app.get("/api/admin/module-scopes")
def module_scopes_list():
    module_scopes_required()
    con = conn()
    grants = [dict(r) for r in con.execute(
        "SELECT s.user_id, u.username, u.display_name, s.scope, s.granted_at, b.username AS granted_by"
        " FROM module_scopes s JOIN users u ON u.id=s.user_id LEFT JOIN users b ON b.id=s.granted_by"
        " ORDER BY s.scope, u.username")]
    people = [dict(r) for r in con.execute("SELECT id, username, display_name FROM users"
                                           " WHERE is_active=1 AND is_external=0 AND provider!='log' ORDER BY username")]
    return jsonify(scopes=[dict(scope=k, module=v) for k, v in sorted(MODULES.scopes.items())], grants=grants,
                   people=people)


@app.post("/api/admin/module-scopes")
def grant_module_scope():
    module_scopes_required()
    body = request.get_json(silent=True) or {}
    scope = body.get("scope")
    if scope not in MODULES.scopes:
        return jsonify(error="no such scope"), 400
    con = conn()
    try:
        user_id = int(body.get("user_id"))
    except (TypeError, ValueError):
        return jsonify(error="choose a person"), 400
    if not con.execute("SELECT 1 FROM users WHERE id=? AND is_active=1 AND is_external=0 AND provider!='log'",
                       (user_id,)).fetchone():
        return jsonify(error="choose a person"), 400
    with db.write_lock:
        added = con.execute("INSERT OR IGNORE INTO module_scopes(user_id, scope, granted_at, granted_by)"
                            " VALUES (?,?,?,?)", (user_id, scope, now(), g.user["id"])).rowcount
        if added:  # the person whose access changes is told; the history stays on Module admins and in the log
            mail.notify(con, user_id, "module_roles", f"You are now {scope} admin",
                        f"{scope_actor(g.user)} gave you the {scope} admin role (module {MODULES.scopes[scope]}). It gives you "
                        f"the admin parts of that module; ask an administrator if this is not right.")
        con.commit()
    app.logger.warning("module scope: admin %s (%s) granted %s to user %s", g.user["id"], g.user["username"], scope,
                       user_id)
    return jsonify(ok=True)


@app.delete("/api/admin/module-scopes/<int:user_id>/<scope>")
def revoke_module_scope(user_id, scope):
    module_scopes_required()
    con = conn()
    with db.write_lock:
        gone = con.execute("DELETE FROM module_scopes WHERE user_id=? AND scope=?", (user_id, scope)).rowcount
        if gone:
            mail.notify(con, user_id, "module_roles", f"Your {scope} admin role was removed",
                        f"{scope_actor(g.user)} removed your {scope} admin role (module {MODULES.scopes.get(scope, '-')}).")
        con.commit()
    if not gone:
        abort(404)
    app.logger.warning("module scope: admin %s (%s) removed %s from user %s", g.user["id"], g.user["username"], scope,
                       user_id)
    return jsonify(ok=True)


@app.get("/locations")
def locations_page():
    return send_from_directory(PAGES_DIR, "locations.html")


@app.get("/people")
def people_page():
    return send_from_directory(PAGES_DIR, "people.html")


@app.get("/projects")
def projects_page():
    return send_from_directory(PAGES_DIR, "projects.html")


@app.get("/aircraft")
def aircraft_page():
    return send_from_directory(PAGES_DIR, "aircraft.html")


ACCESS_ROLES = {"view": "See logs", "add": "Add logs", "edit": "See, add and edit", "full": "See, add, edit and delete",
                "manager": "Full, plus members and aircraft requests"}
MEMBER_ROLES = ("view", "add", "edit", "full")  # what a project manager may give; only admins appoint managers
ADD_ROLES = ("add", "edit", "full", "manager")
EDIT_ROLES = ("edit", "full", "manager")  # change flights, logs and paper records of the project, but not delete them
FULL_ROLES = ("full", "manager")


def project_log_summary(con, project_id):
    """The number of logs of a project and its newest log time (start, else upload time; None without logs)."""
    r = con.execute("SELECT COUNT(*) AS n, MAX(COALESCE(start_utc, uploaded_at)) AS last FROM logs WHERE project_id=?",
                    (project_id,)).fetchone()
    return r["n"], r["last"]


@app.get("/api/projects")
def list_projects():
    """Projects this user can open. Admins get every project."""
    con = conn()
    if g.user["is_admin"]:
        rows = con.execute("SELECT id, name, operator_id, category, authorisation_id, track_origin_place_id, 'full' AS role"
                           " FROM projects"
                           " ORDER BY name").fetchall()
    else:
        rows = con.execute(
            "SELECT p.id, p.name, p.operator_id, p.category, p.authorisation_id, p.track_origin_place_id, m.role"
            " FROM projects p"
            " JOIN project_members m ON m.project_id = p.id"
            " WHERE m.user_id=? ORDER BY p.name", (g.user["id"],)).fetchall()
    out = []
    for r in rows:
        n, last_log = project_log_summary(con, r["id"])
        members = [dict(user_id=m["user_id"], username=m["username"],
                        display_name=m["display_name"] or m["username"], role=m["role"])
                   for m in con.execute(
                       "SELECT m.user_id, m.role, u.username, u.display_name FROM project_members m"
                       " JOIN users u ON u.id = m.user_id WHERE m.project_id=? ORDER BY u.username", (r["id"],))]
        out.append({"id": r["id"], "name": r["name"], "role": r["role"], "log_count": n, "last_log_utc": last_log,
                    "can_add": r["role"] in ADD_ROLES,
                    "can_edit": r["role"] in EDIT_ROLES or bool(g.user["is_admin"]), "can_delete": r["role"] in FULL_ROLES or bool(g.user["is_admin"]),
                    "can_manage": bool(g.user["is_admin"]) or r["role"] == "manager", "members": members,
                    # the operator and category its flights fall under (shown on the Projects page)
                    "operator_id": r["operator_id"], "category": r["category"],
                    "authorisation_id": r["authorisation_id"],
                    # where its tracks without GPS (local position only) start on the map
                    "track_origin_place_id": r["track_origin_place_id"],
                    "track_origin_name": place_name(con, r["track_origin_place_id"])})
    return jsonify(out)


@app.post("/api/admin/projects")
def admin_add_project():
    admin_required()
    name = ((request.get_json(silent=True) or {}).get("name") or "").strip()
    if not name or len(name) > 80:
        return jsonify(error="a project name is required (max 80 characters)"), 400
    con = conn()
    try:
        cur = con.execute("INSERT INTO projects (name, created_at) VALUES (?,?)", (name, now()))
        con.commit()
    except sqlite3.IntegrityError:
        return jsonify(error="a project with that name already exists"), 409
    return jsonify(id=cur.lastrowid)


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


@app.get("/api/admin/projects/template")
def project_csv_template():
    admin_required()
    return Response("project,person,role\nExample project,Example Pilot,add\n", mimetype="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="projects.csv"'})


@app.post("/api/admin/projects/import")
def admin_import_projects():
    admin_required()
    con = conn()
    try:
        headers, rows = read_catalog_csv()
        if "project" not in headers or "person" not in headers or set(headers) - {"project", "person", "role"}:
            raise historical.RecordError("CSV columns must be project,person,role (role is optional).")
        names = qualifications.crew_keys(con)
        active = {r["id"] for r in con.execute("SELECT id FROM users WHERE is_active=1")}
        external = {r["id"] for r in con.execute("SELECT id FROM users WHERE is_external=1")}
        projects = {}
        for line, row in rows:
            name, person = row["project"], row["person"]
            if not name or len(name) > 80:
                raise historical.RecordError(f"Row {line}: project name is required (max 80 characters).")
            project = projects.setdefault(name.casefold(), {"name": name, "members": {}})
            role = row.get("role") or "add"
            if role not in ACCESS_ROLES:
                raise historical.RecordError(f"Row {line}: role must be view, add, full or manager.")
            if not person:
                if row.get("role"):
                    raise historical.RecordError(f"Row {line}: a role needs a person.")
                continue
            uid = names.get(person.casefold())
            if uid is None or uid not in active:
                raise historical.RecordError(f"Row {line}: unknown or ambiguous person '{person}'. Use a unique display name or alias.")
            if uid in external:
                raise historical.RecordError(f"Row {line}: '{person}' is external and cannot be a project member.")
            if uid in project["members"] and project["members"][uid] != role:
                raise historical.RecordError(f"Row {line}: conflicting roles for '{person}'.")
            project["members"][uid] = role
        created = updated = 0
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            for project in projects.values():
                existing = con.execute("SELECT id FROM projects WHERE name=?", (project["name"],)).fetchone()
                if existing:
                    pid = existing["id"]
                    updated += 1
                else:
                    pid = con.execute("INSERT INTO projects(name,created_at) VALUES(?,?)",
                                      (project["name"], now())).lastrowid
                    created += 1
                con.execute("DELETE FROM project_members WHERE project_id=?", (pid,))
                con.executemany("INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,?)",
                                [(pid, uid, role) for uid, role in project["members"].items()])
        return jsonify(created=created, updated=updated)
    except (historical.RecordError, csv.Error) as exc:
        return jsonify(error=str(exc)), 400


@app.put("/api/admin/projects/<int:project_id>")
def admin_update_project(project_id):
    """Rename a project, or set the operator its flights are flown under (operator_id; null = none), their
    default category (category and/or authorisation_id; both empty = none) or the location where its tracks without
    GPS start on the map (track_origin_place_id; null = none)."""
    admin_required()
    body = request.get_json(silent=True) or {}
    con = conn()
    row = con.execute("SELECT name FROM projects WHERE id=?", (project_id,)).fetchone()
    if row is None:
        return jsonify(error="no such project"), 404
    name = (body["name"] if "name" in body else row["name"]) or ""
    name = name.strip() if isinstance(name, str) else ""
    if not name or len(name) > 80:
        return jsonify(error="a project name is required (max 80 characters)"), 400
    operator_id = None
    if "operator_id" in body:
        operator_id = operators.parse_id(con, body["operator_id"])
        if operator_id is False:
            return jsonify(error="no such operator"), 400
    if "track_origin_place_id" in body:
        origin = parse_place_id(con, body["track_origin_place_id"])
        if origin is False:
            return jsonify(error="no such location"), 400
    if "category" in body or "authorisation_id" in body:
        try:
            category = categories.parse(con, body)
        except categories.CategoryError as exc:
            return jsonify(error=str(exc)), exc.status
    try:
        if name != row["name"]:
            con.execute("UPDATE projects SET name=? WHERE id=?", (name, project_id))
        if "operator_id" in body:
            con.execute("UPDATE projects SET operator_id=? WHERE id=?", (operator_id, project_id))
        if "category" in body or "authorisation_id" in body:
            con.execute("UPDATE projects SET category=?, authorisation_id=? WHERE id=?", (*category, project_id))
        if "track_origin_place_id" in body:
            con.execute("UPDATE projects SET track_origin_place_id=? WHERE id=?", (origin, project_id))
        con.commit()
    except sqlite3.IntegrityError:
        con.rollback()
        return jsonify(error="a project with that name already exists"), 409
    return jsonify(ok=True)


@app.delete("/api/admin/projects/<int:project_id>")
def admin_delete_project(project_id):
    admin_required()
    con = conn()
    if not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        return jsonify(error="no such project"), 404
    if con.execute("SELECT 1 FROM flight_records WHERE project_id=?", (project_id,)).fetchone():
        return jsonify(error="This project has historical records. Reassign or remove those records first."), 409
    con.execute("UPDATE logs SET project_id=NULL WHERE project_id=?", (project_id,))
    con.execute("UPDATE flights SET project_id=NULL WHERE project_id=?", (project_id,))
    con.execute("UPDATE drones SET default_project_id=NULL WHERE default_project_id=?", (project_id,))
    con.execute("UPDATE users SET default_project_id=NULL WHERE default_project_id=?", (project_id,))
    con.execute("DELETE FROM drone_projects WHERE project_id=?", (project_id,))
    con.execute("DELETE FROM drone_requests WHERE project_id=?", (project_id,))
    con.execute("DELETE FROM project_members WHERE project_id=?", (project_id,))
    con.execute("DELETE FROM projects WHERE id=?", (project_id,))
    con.commit()
    return jsonify(ok=True)


@app.get("/api/admin/projects")
def admin_project_detail():
    admin_required()
    con = conn()
    projects = []
    for p in con.execute("SELECT * FROM projects ORDER BY name"):
        members = [dict(user_id=m["user_id"], username=m["username"], display_name=m["display_name"] or m["username"],
                        role=m["role"]) for m in con.execute(
            "SELECT m.user_id, m.role, u.username, u.display_name FROM project_members m"
            " JOIN users u ON u.id = m.user_id WHERE m.project_id=? ORDER BY u.username", (p["id"],))]
        n, last_log = project_log_summary(con, p["id"])
        projects.append({"id": p["id"], "name": p["name"], "log_count": n, "last_log_utc": last_log, "members": members,
                         "operator_id": p["operator_id"], "category": p["category"],
                         "authorisation_id": p["authorisation_id"], "track_origin_place_id": p["track_origin_place_id"],
                         "track_origin_name": place_name(con, p["track_origin_place_id"])})
    # the locations a project's tracks without GPS can start from (Edit project)
    places = [dict(r) for r in con.execute("SELECT id, name, indoor FROM places ORDER BY name COLLATE NOCASE")]
    return jsonify(projects=projects, roles=ACCESS_ROLES, places=places)


def manages_project(con, project_id):
    """Admins, and managers of this project: they handle its members and its aircraft requests."""
    return bool(g.user["is_admin"]) or (project_id is not None and role_on(con, project_id) == "manager")


@app.route("/api/projects/<int:project_id>/track-origin", methods=["GET", "PUT"])
def project_track_origin(project_id):
    """The location where the project's tracks without GPS start on the map, for its managers (and admins): GET
    {place_id, places} (the locations they may choose: those they may see), PUT {"place_id": id or null}."""
    con = conn()
    row = con.execute("SELECT track_origin_place_id FROM projects WHERE id=?", (project_id,)).fetchone()
    if row is None:
        abort(404)
    if not manages_project(con, project_id):
        abort(403)
    current = row["track_origin_place_id"]
    if request.method in ("GET", "HEAD"):  # HEAD runs the view like GET: it reads
        return jsonify(place_id=current, places=origin_places(con, current))
    session_required()
    place_id = parse_place_id(con, (request.get_json(silent=True) or {}).get("place_id"))
    if place_id is False or (place_id is not None and place_id not in {p["id"] for p in origin_places(con, current)}):
        return jsonify(error="no such location"), 400
    con.execute("UPDATE projects SET track_origin_place_id=? WHERE id=?", (place_id, project_id))
    con.commit()
    return jsonify(ok=True)


@app.put("/api/admin/projects/<int:project_id>/members")
@app.put("/api/projects/<int:project_id>/members")
def admin_set_member(project_id):
    """Add, change or remove (empty role) a member. A project manager may give view, add or full; only admins appoint
    managers or change a manager's access (also a manager's own)."""
    body = request.get_json(silent=True) or {}
    role = body.get("role")
    try:
        user_id = int(body.get("user_id"))
    except (TypeError, ValueError):
        return jsonify(error="choose a user"), 400
    con = conn()
    if not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        return jsonify(error="no such project"), 404
    if not manages_project(con, project_id):
        abort(403)
    if not g.user["is_admin"]:
        current = con.execute("SELECT role FROM project_members WHERE project_id=? AND user_id=?",
                              (project_id, user_id)).fetchone()
        if (current and current["role"] == "manager") or role == "manager":
            return jsonify(error="only administrators appoint or change project managers"), 403
    member = con.execute("SELECT is_external FROM users WHERE id=? AND is_active=1", (user_id,)).fetchone()
    if member is None:
        return jsonify(error="no such user"), 404
    if member["is_external"] and role in ACCESS_ROLES:
        return jsonify(error="external people cannot be project members"), 400
    if role in ACCESS_ROLES:
        con.execute("INSERT INTO project_members (project_id, user_id, role) VALUES (?,?,?)"
                    " ON CONFLICT(project_id, user_id) DO UPDATE SET role=excluded.role",
                    (project_id, user_id, role))
    elif role in (None, ""):
        con.execute("DELETE FROM project_members WHERE project_id=? AND user_id=?", (project_id, user_id))
    else:
        return jsonify(error="choose an access level"), 400
    con.commit()
    return jsonify(ok=True)


def _group_unlinked_by_board(entries):
    """One Aircraft-page row per flight-controller id, even if airframe names differ."""
    leftover, by_board = [], {}
    for e in entries:
        bids = e.get("board_ids") or []
        if len(bids) != 1:
            leftover.append(e)
            continue
        by_board.setdefault(bids[0], []).append(e)
    out = leftover
    for bid, group in by_board.items():
        if len(group) == 1:
            e = dict(group[0])
            e.setdefault("names", [e["name"]])
            out.append(e)
            continue
        names, folders, cand, seen_c, autopilots = [], [], [], set(), []
        count = 0
        for e in sorted(group, key=lambda x: (-x["count"], x["name"].casefold())):
            names.append(e["name"])
            count += e["count"]
            autopilots += [f for f in e.get("autopilots") or [] if f not in autopilots]
            for folder in e["folders"]:
                if folder not in folders:
                    folders.append(folder)
            for c in e.get("candidates") or []:
                if c["id"] not in seen_c:
                    seen_c.add(c["id"])
                    cand.append(c)
        out.append({
            "name": names[0], "names": names, "count": count,
            "folders": folders, "board_ids": [bid], "candidates": cand, "autopilots": autopilots,
        })
    out.sort(key=lambda e: (-e["count"], e["name"].casefold()))
    return out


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
            "comments": d["comments"], "model_3d": d["model_3d"], "aliases": aliases, "log_count": n,
            "record_count": records,
            "boards": board_payload(con, d["id"])}


def board_payload(con, drone_id):
    """Autopilot board IDs known for an aircraft, with how many logs carry them and how many of those are linked
    to another aircraft (a board moved, or a name that says otherwise)."""
    return [dict(r) for r in con.execute(
        "SELECT b.mcu_uid, b.source,"
        " (SELECT COUNT(DISTINCT log_id) FROM aircraft WHERE mcu_uid=b.mcu_uid) AS log_count,"
        " (SELECT COUNT(DISTINCT log_id) FROM aircraft WHERE mcu_uid=b.mcu_uid AND drone_id IS NOT NULL"
        "  AND drone_id!=b.drone_id) AS other_count"
        " FROM drone_boards b WHERE b.drone_id IS ? ORDER BY b.created_at", (drone_id,))]


def fleet_payload(con, include_unlinked=False, project_ids=None, manager_id=None):
    """Fleet list. Unlinked log names and the project menu are only filled when include_unlinked is true.
    project_ids, if given, keeps only aircraft whose default or timeline project is in that set, plus the ones
    manager_id is the responsible person of (issue 225: everyone sees the drones they are responsible for)."""
    drones, names = drone_name_map(con)
    if project_ids is None:
        rows = con.execute("SELECT * FROM drones ORDER BY name")
    else:
        q = ",".join("?" * len(project_ids))
        rows = con.execute(
            f"SELECT * FROM drones WHERE manager_id=? OR default_project_id IN ({q})"
            f" OR id IN (SELECT drone_id FROM drone_projects WHERE project_id IN ({q})) ORDER BY name",
            (manager_id, *project_ids, *project_ids))
    fleet = []
    flies = drone_autopilot_counts(con) if include_unlinked else {}
    for d in rows:
        item = drone_payload(con, d)
        item["can_edit"] = can_edit_drone_details(con, d)
        if include_unlinked:  # for the Link to aircraft list: the same autopilot first
            item["autopilots"] = sorted(flies.get(d["id"], {}))
        fleet.append(item)
    unlinked, projects = [], []
    if include_unlinked:
        seen = {}
        for a in con.execute(
                "SELECT a.name AS ac_name, l.name AS log_name, l.log_type FROM aircraft a "
                "JOIN logs l ON l.id = a.log_id WHERE a.drone_id IS NULL AND a.name IS NOT NULL "
                "AND TRIM(a.name) != ''"):
            ac_name = (a["ac_name"] or "").strip()
            if not ac_name or resolve_drone(names, drones, ac_name) is not None:
                continue
            key = ac_name.casefold()
            if key in names and names[key] is None:
                continue
            e = seen.setdefault(key, {"name": ac_name, "count": 0, "folders": [], "board_ids": [], "autopilots": []})
            e["count"] += 1
            if (family := log_autopilot(a["log_type"], a["log_name"])) and family not in e["autopilots"]:
                e["autopilots"].append(family)
            for folder in log_folder_labels(a["log_name"]):
                if folder not in e["folders"]:
                    e["folders"].append(folder)
            for tok in identity_tokens(ac_name):
                if tok not in e["board_ids"]:
                    e["board_ids"].append(tok)
        unlinked = []
        for e in seen.values():
            cand, seen_ids = [], set()
            for folder in e["folders"]:
                for d in matching_drones_for_folder(con, folder):
                    if d["id"] not in seen_ids:
                        seen_ids.add(d["id"])
                        cand.append({"id": d["id"], "name": d["name"]})
            e["candidates"] = cand
            unlinked.append(e)
        unlinked = _group_unlinked_by_board(unlinked)
        projects = [dict(id=p["id"], name=p["name"]) for p in con.execute("SELECT id, name FROM projects ORDER BY name")]
    ambiguous = []
    if include_unlinked:
        for row in con.execute("SELECT name FROM ambiguous_drone_names ORDER BY name"):
            recordings = []
            for r in con.execute(
                    "SELECT a.log_id,a.ac_id,a.drone_id,a.mcu_uid,a.simulation,b.drone_id AS board_drone_id,"
                    " l.name AS log_name, l.log_type,"
                    " EXISTS(SELECT 1 FROM log_aircraft_links x WHERE x.log_id=a.log_id AND x.ac_id=a.ac_id) AS manual"
                    " FROM aircraft a JOIN logs l ON l.id=a.log_id LEFT JOIN drone_boards b ON b.mcu_uid=a.mcu_uid"
                    " WHERE TRIM(a.name)=? COLLATE NOCASE ORDER BY l.name,a.ac_id", (row["name"],)):
                r = dict(r)
                r["autopilot"] = log_autopilot(r.pop("log_type"), r["log_name"])
                # A simulated run reports the PC's machine ID, which is not a board (see link_log_aircraft).
                if (json.loads(r.pop("simulation") or "{}") or {}).get("detected"):
                    r["mcu_uid"] = r["board_drone_id"] = None
                recordings.append(r)
            ambiguous.append(dict(name=row["name"], recordings=recordings,
                                  default_name=is_default_log_name(row["name"])))  # always shared
    excluded = board_payload(con, None) if include_unlinked else []
    return dict(drones=fleet, unlinked=unlinked, projects=projects, ambiguous=ambiguous, excluded_boards=excluded)


@app.get("/api/drones")
def list_drones():
    """Fleet aircraft. Non-admins see aircraft of the projects they belong to and those they are responsible for."""
    con = conn()
    admin = bool(g.user["is_admin"])
    pids = None
    if not admin:
        pids = [r["project_id"] for r in con.execute(
            "SELECT project_id FROM project_members WHERE user_id=?", (g.user["id"],))]
    roles = {r["project_id"]: r["role"] for r in con.execute(
        "SELECT project_id, role FROM project_members WHERE user_id=?", (g.user["id"],))}
    request_projects = [] if admin else [dict(id=r["id"], name=r["name"]) for r in con.execute(
        "SELECT id, name FROM projects ORDER BY name") if roles.get(r["id"]) in ADD_ROLES]
    return jsonify(**fleet_payload(con, include_unlinked=admin, project_ids=pids, manager_id=g.user["id"]),
                   hide_unlinked_aircraft=env_bool("HIDE_UNLINKED_AIRCRAFT"), next_serial=next_serial(con) if admin else None,
                   requests=drone_requests_payload(con), request_projects=request_projects)


def drone_requests_payload(con):
    """Pending aircraft requests this user may see: their own, those of projects they manage, all for admins."""
    out = []
    for r in con.execute(
            "SELECT r.*, p.name AS project_name, COALESCE(u.display_name, u.username) AS requested_by_name"
            " FROM drone_requests r JOIN projects p ON p.id=r.project_id JOIN users u ON u.id=r.requested_by"
            " ORDER BY r.created_at, r.id"):
        decide = manages_project(con, r["project_id"])
        if not decide and r["requested_by"] != g.user["id"]:
            continue
        out.append(dict(id=r["id"], name=r["name"], comments=r["comments"],
                        project_id=r["project_id"], project_name=r["project_name"], requested_by=r["requested_by"],
                        requested_by_name=r["requested_by_name"], created_at=r["created_at"], can_decide=decide))
    return out


def notify_request_deciders(con, project_id, subject, text):
    """New aircraft request: mail the project's managers and the administrators."""
    for r in con.execute("SELECT m.user_id FROM project_members m JOIN users u ON u.id=m.user_id"
                         " WHERE m.project_id=? AND m.role='manager' AND u.is_admin=0", (project_id,)).fetchall():
        mail.notify(con, r["user_id"], "requests", subject, text, "/aircraft")
    mail.notify_admins(con, subject, text, "/aircraft")


@app.post("/api/drone-requests")
def request_drone():
    """A member who may add logs to a project asks for a new aircraft there; an admin or project manager decides.
    Nothing is reserved: the name is checked, and the serial generated, when it is approved."""
    session_required()
    body = request.get_json(silent=True) or {}
    con = conn()
    try:
        project_id = int(body.get("project_id"))
    except (TypeError, ValueError):
        return jsonify(error="choose a project"), 400
    project = con.execute("SELECT name FROM projects WHERE id=?", (project_id,)).fetchone()
    if project is None:
        return jsonify(error="no such project"), 404
    if role_on(con, project_id) not in ADD_ROLES:
        abort(403)
    name = (body.get("name") or "").strip()
    if not name or len(name) > 80:
        return jsonify(error="an aircraft name is required (max 80 characters)"), 400
    comments = clip_text(body.get("comments"), 400)
    cur = con.execute("INSERT INTO drone_requests (project_id, requested_by, name, comments, created_at)"
                      " VALUES (?,?,?,?,?)", (project_id, g.user["id"], name, comments, now()))
    who = g.user["display_name"] or g.user["username"]
    notify_request_deciders(con, project_id, f"Aircraft request: {name} for {project['name']}",
                            f"{who} asks to add the aircraft {name} to the project "
                            f"{project['name']}." + (f"\n\n{comments}" if comments else "")
                            + "\n\nApprove or reject it on the Aircraft page.")
    con.commit()
    return jsonify(id=cur.lastrowid), 201


def drone_request_row(con, request_id):
    row = con.execute("SELECT r.*, p.name AS project_name FROM drone_requests r JOIN projects p ON p.id=r.project_id"
                      " WHERE r.id=?", (request_id,)).fetchone()
    if row is None:
        abort(404)
    return row


@app.post("/api/drone-requests/<int:request_id>/approve")
def approve_drone_request(request_id):
    """Create the requested aircraft in its project (as an admin adding it would), linked to the requester as
    manager; it gets the next free serial. 409 when its name is taken by now."""
    session_required()
    con = conn()
    row = drone_request_row(con, request_id)
    if not manages_project(con, row["project_id"]):
        abort(403)
    try:
        drone_id, uid = create_drone(con, dict(name=row["name"], default_project_id=row["project_id"],
                                               comments=row["comments"],
                                               manager_id=row["requested_by"]))
    except DroneError as exc:
        con.rollback()
        if exc.status == 409:
            return jsonify(error=f"Cannot approve: {exc}. Reject the request with a note, or rename the existing "
                                 "aircraft first."), 409
        return jsonify(error=str(exc)), exc.status
    con.execute("DELETE FROM drone_requests WHERE id=?", (request_id,))
    mail.notify(con, row["requested_by"], "requests", f"Aircraft approved: {row['name']}",
                f"Your request to add {row['name']} to {row['project_name']} was approved. Its serial is {uid}.",
                f"/aircraft/{drone_id}")
    con.commit()
    return jsonify(id=drone_id, unique_id=uid)


@app.delete("/api/drone-requests/<int:request_id>")
def reject_drone_request(request_id):
    """Reject (admin or project manager; the requester gets a mail with the optional reason) or withdraw (the
    requester's own, no mail) a request. Either way it is removed."""
    session_required()
    con = conn()
    row = drone_request_row(con, request_id)
    decide = manages_project(con, row["project_id"])
    if not decide and row["requested_by"] != g.user["id"]:
        abort(403)
    reason = clip_text((request.get_json(silent=True) or {}).get("reason"), 400)
    con.execute("DELETE FROM drone_requests WHERE id=?", (request_id,))
    if decide and row["requested_by"] != g.user["id"]:
        mail.notify(con, row["requested_by"], "requests", f"Aircraft request rejected: {row['name']}",
                    f"Your request to add {row['name']} to {row['project_name']} was rejected."
                    + (f"\n\nReason: {reason}" if reason else ""), "/aircraft")
    con.commit()
    return jsonify(ok=True)


@app.get("/api/admin/drones")
def admin_drones():
    """Fleet aircraft, aliases, unlinked names from logs, and projects for the default-project menu."""
    admin_required()
    con = conn()
    return jsonify(**fleet_payload(con, include_unlinked=True), next_serial=next_serial(con))


class DroneError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def manager_fields(con, body, row=None):
    """The aircraft manager's account id from body: manager_id, or a manager name naming exactly one active,
    non-external account. Unchanged (row's) when neither is sent. A manager is always a person: free text, an unknown
    account or clearing a set manager raises DroneError."""
    current = row["manager_id"] if row else None
    if body.get("manager_id") not in (None, ""):
        try:
            uid = int(body["manager_id"])
        except (TypeError, ValueError):
            raise DroneError("no such person") from None
        if uid != current and not con.execute(
                "SELECT 1 FROM users WHERE id=? AND is_active=1 AND is_external=0", (uid,)).fetchone():
            raise DroneError("no such person")
        return uid
    name = (body.get("manager") or "").strip()
    if name:
        uid = db.user_by_name(con, name)
        if uid is None:
            raise DroneError(f"the manager must be a registered person; '{name}' is not exactly one account")
        return uid
    if current and ("manager" in body or "manager_id" in body):
        raise DroneError("an aircraft keeps its manager; pick another person instead")
    return current


def create_drone(con, body):
    """Add a fleet aircraft (admin form, or an approved request); relinks logs. Raises DroneError. Caller commits."""
    name = (body.get("name") or "").strip()
    if not name or len(name) > 80:
        raise DroneError("an aircraft name is required (max 80 characters)")
    # without a serial the aircraft gets the next free one
    uid = parse_unique_id(body.get("unique_id")) if (body.get("unique_id") or "").strip() else next_serial(con)
    if uid is False:
        raise DroneError("the unique ID can have at most 40 characters")
    project_id = parse_project_id(body.get("default_project_id"))
    if project_id is False:
        raise DroneError("no such project")
    if name_taken(con, name):
        raise DroneError("that name is already used by an aircraft or alias", 409)
    if unique_id_taken(con, uid):
        raise DroneError("that ID is already used by another aircraft", 409)
    if project_id is not None and not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        raise DroneError("no such project", 404)
    status = parse_status(body.get("status")) if "status" in body else None
    if status is False:
        raise DroneError("status must be Ready, Maintenance, Development or Discard")
    manager_id = manager_fields(con, body)
    if manager_id is None:
        raise DroneError("choose the aircraft's manager (a registered person)")
    try:
        cur = con.execute(
            "INSERT INTO drones (name, unique_id, default_project_id, manager_id, current_user, status,"
            " bought_on, inventory_project, comments, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (name, uid, project_id, manager_id, clip_text(body.get("current_user"), 80),
             status, clip_text(body.get("bought_on"), 20), clip_text(body.get("inventory_project"), 80),
             clip_text(body.get("comments"), 400), now()))
    except sqlite3.IntegrityError:
        raise DroneError("that ID is already used by another aircraft", 409) from None
    relink_all_aircraft(con)
    seed_drone_period(con, cur.lastrowid, project_id)  # from the start: earlier logs of this aircraft count too
    fill_drone_defaults(con, cur.lastrowid)
    return cur.lastrowid, uid


@app.post("/api/admin/drones")
def admin_add_drone():
    admin_required()
    con = conn()
    try:
        drone_id, uid = create_drone(con, request.get_json(silent=True) or {})
    except DroneError as exc:
        con.rollback()
        return jsonify(error=str(exc)), exc.status
    con.commit()
    return jsonify(id=drone_id, unique_id=uid)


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


# What a project manager (or the aircraft's linked manager) may change; name, serial, projects stay with admins.
DRONE_DETAIL_FIELDS = {"status", "current_user", "comments", "manager", "manager_id", "model_3d"}
DRONE_MODELS_3D = ("quad", "plane")  # the aircraft drawn in a flight's 3D view


@app.put("/api/admin/drones/<int:drone_id>")
@app.put("/api/drones/<int:drone_id>")
def admin_update_drone(drone_id):
    """Change an aircraft. Admins change everything; project managers and its linked manager only the details."""
    body = request.get_json(silent=True) or {}
    con = conn()
    row = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if row is None:
        return jsonify(error="no such aircraft"), 404
    if not g.user["is_admin"]:
        if not can_edit_drone_details(con, row):
            abort(403)
        if set(body) - DRONE_DETAIL_FIELDS:
            return jsonify(error="only administrators change the name, serial or project of an aircraft"), 403
    name = row["name"]
    if "name" in body:
        name = (body.get("name") or "").strip()
        if not name or len(name) > 80:
            return jsonify(error="an aircraft name is required (max 80 characters)"), 400
        if name_taken(con, name, drone_id):
            return jsonify(error="that name is already used by an aircraft or alias"), 409
    uid = row["unique_id"]
    if "unique_id" in body:
        uid = parse_unique_id(body.get("unique_id"))
        if uid is False:
            return jsonify(error="a unique ID is required (max 40 characters)"), 400
        if unique_id_taken(con, uid, drone_id):
            return jsonify(error="that ID is already used by another aircraft"), 409
    project_id = row["default_project_id"]
    if "default_project_id" in body:
        project_id = parse_project_id(body.get("default_project_id"))
        if project_id is False:
            return jsonify(error="no such project"), 400
        if project_id is not None and not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
            return jsonify(error="no such project"), 404
    status = row["status"]
    if "status" in body:
        status = parse_status(body.get("status"))
        if status is False:
            return jsonify(error="status must be Ready, Maintenance, Development or Discard"), 400
    try:
        manager_id = manager_fields(con, body, row)
    except DroneError as exc:
        return jsonify(error=str(exc)), exc.status
    current_user = clip_text(body.get("current_user"), 80) if "current_user" in body else row["current_user"]
    bought_on = clip_text(body.get("bought_on"), 20) if "bought_on" in body else row["bought_on"]
    inventory_project = clip_text(body.get("inventory_project"), 80) if "inventory_project" in body else row["inventory_project"]
    comments = clip_text(body.get("comments"), 400) if "comments" in body else row["comments"]
    model_3d = row["model_3d"]
    if "model_3d" in body:
        model_3d = body.get("model_3d") or None
        if model_3d not in (None, *DRONE_MODELS_3D):
            return jsonify(error="the 3D model must be quad, plane or empty (guessed per flight)"), 400
    old_name = row["name"]
    try:
        if name.casefold() != (old_name or "").casefold():
            con.execute("DELETE FROM drone_aliases WHERE drone_id=? AND alias=?", (drone_id, name))
        con.execute(
            "UPDATE drones SET name=?, unique_id=?, default_project_id=?, manager_id=?, current_user=?,"
            " status=?, bought_on=?, inventory_project=?, comments=?, model_3d=? WHERE id=?",
            (name, uid, project_id, manager_id, current_user, status, bought_on, inventory_project, comments,
             model_3d, drone_id))
        if name.casefold() != (old_name or "").casefold() and old_name and not name_taken(con, old_name, drone_id):
            try:
                con.execute("INSERT INTO drone_aliases (drone_id, alias) VALUES (?,?)", (drone_id, old_name))
            except sqlite3.IntegrityError:
                pass
    except sqlite3.IntegrityError:
        con.rollback()
        return jsonify(error="that name or ID is already used by another aircraft"), 409
    # Logs only need relinking when a name they are matched by changed (the name, its alias or the serial);
    # a manager, status or comment change touches no flight.
    renamed = name.casefold() != (old_name or "").casefold() or (uid or "") != (row["unique_id"] or "")
    if renamed:
        relink_all_aircraft(con)
    if "default_project_id" in body:
        seed_drone_period(con, drone_id, project_id, parse_loose_date(bought_on))
    if renamed or "default_project_id" in body:
        fill_drone_defaults(con, drone_id)
    con.commit()
    return jsonify(ok=True)


@app.put("/api/admin/drones/<int:drone_id>/projects")
def admin_set_drone_projects(drone_id):
    """Replace this aircraft's project timeline. Empty until is the current project."""
    admin_required()
    body = request.get_json(silent=True) or {}
    periods = body.get("periods")
    if not isinstance(periods, list):
        return jsonify(error="send a list of periods"), 400
    con = conn()
    if not con.execute("SELECT 1 FROM drones WHERE id=?", (drone_id,)).fetchone():
        return jsonify(error="no such aircraft"), 404
    err = replace_drone_periods(con, drone_id, periods)
    if err:
        return jsonify(error=err), 400
    fill_drone_defaults(con, drone_id)
    con.commit()
    return jsonify(ok=True, projects=drone_periods(con, drone_id))


@app.post("/api/admin/drones/import")
def admin_import_drones():
    """Create or update fleet aircraft from the organisation CSV (AC Nice Name, Serial Unique, …)."""
    admin_required()
    con = conn()
    created = updated = skipped = 0
    try:
        headers, rows = read_catalog_csv()
        def col(*names):
            return next((name.casefold() for name in names if name.casefold() in headers), None)
        name_k = col("AC Nice Name", "name")
        uid_k = col("Serial Unique", "unique_id", "serial")
        if not name_k or not uid_k:
            raise historical.RecordError("CSV needs columns AC Nice Name and Serial Unique.")
        mgr_k = col("Manager (Post Holder)", "manager")
        user_k = col("Current User", "current_user")
        status_k = col("Status")
        bought_k = col("Date Bought", "bought_on")
        proj_k = col("Project", "inventory_project")
        effective_k = col("project_effective_date", "Project Effective Date")
        cmt_k = col("Comments", "comments")
        seen = set()
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            for line, rec in rows:
                name, uid = rec[name_k], rec[uid_k]
                if not name or not uid:
                    raise historical.RecordError(f"Row {line}: aircraft name and serial are required.")
                if len(name) > 80 or len(uid) > 40:
                    raise historical.RecordError(f"Row {line}: name must be at most 80 characters and serial at most 40.")
                if uid.casefold() in seen:
                    raise historical.RecordError(f"Row {line}: duplicate aircraft serial '{uid}'.")
                seen.add(uid.casefold())
                existing = find_import_drone(con, name, uid)
                if unique_id_taken(con, uid, existing["id"] if existing else None):
                    raise historical.RecordError(f"Row {line}: serial '{uid}' is already used.")
                project_label = rec.get(proj_k) or ""
                proj_id, proj_label = match_inventory_project(con, project_label)
                if project_label and not proj_id:
                    raise historical.RecordError(f"Row {line}: unknown or ambiguous project '{project_label}'. Import projects first.")
                effective = rec.get(effective_k) or ""
                if effective and (parse_date_override(effective) is False or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", effective)):
                    raise historical.RecordError(f"Row {line}: project_effective_date must be YYYY-MM-DD.")
                if existing and proj_id and proj_id != existing["default_project_id"] and not effective:
                    raise historical.RecordError(f"Row {line}: changing the project requires project_effective_date (YYYY-MM-DD).")
                if effective and not proj_id:
                    raise historical.RecordError(f"Row {line}: project_effective_date requires a project.")
                status = parse_status(rec.get(status_k) if status_k else None)
                if status is False:
                    status = clip_text(rec.get(status_k), 40)
                fields = {
                    "name": unique_import_name(con, name, uid, existing["id"] if existing else None), "unique_id": uid,
                    "default_project_id": proj_id if proj_id else (existing["default_project_id"] if existing else None),
                    "inventory_project": proj_label if project_label else (existing["inventory_project"] if existing else None),
                }
                # the manager is a person: a name naming exactly one account; required for a new aircraft, and a
                # blank one keeps an existing aircraft's manager
                manager = (rec.get(mgr_k) or "").strip() if mgr_k else ""
                fields["manager_id"] = db.user_by_name(con, manager) if manager else (
                    existing["manager_id"] if existing else None)
                if manager and fields["manager_id"] is None:
                    raise historical.RecordError(f"Row {line}: manager '{manager}' is not exactly one registered person.")
                if not existing and fields["manager_id"] is None:
                    raise historical.RecordError(f"Row {line}: a new aircraft needs a Manager (Post Holder), a registered person.")
                for field, key, limit in (("current_user", user_k, 80),
                                          ("bought_on", bought_k, 20), ("comments", cmt_k, 400)):
                    fields[field] = clip_text(rec.get(key), limit) if key else (existing[field] if existing else None)
                fields["status"] = status if status_k else (existing["status"] if existing else None)
                if existing:
                    apply_drone_fields(con, existing["id"], fields, existing["name"])
                    drone_id = existing["id"]
                    updated += 1
                else:
                    cur = con.execute(
                        "INSERT INTO drones (name, unique_id, default_project_id, manager_id, current_user,"
                        " status, bought_on, inventory_project, comments, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (fields["name"], uid, fields["default_project_id"], fields["manager_id"],
                         fields["current_user"], fields["status"], fields["bought_on"], fields["inventory_project"],
                         fields["comments"], now()))
                    drone_id = cur.lastrowid
                    created += 1
                if effective:
                    import_drone_project_period(con, drone_id, proj_id, effective)
                else:
                    seed_drone_period(con, drone_id, fields["default_project_id"], parse_loose_date(fields["bought_on"]))
            relink_all_aircraft(con)
            assign_open_flights(con)
        return jsonify(created=created, updated=updated, skipped=skipped, errors=[])
    except (historical.RecordError, csv.Error, sqlite3.IntegrityError) as exc:
        return jsonify(error=str(exc)), 400


@app.get("/api/admin/drones/template")
def aircraft_csv_template():
    admin_required()
    return Response("AC Nice Name,Serial Unique,Manager (Post Holder),Project,project_effective_date\n"
                    "Example aircraft,EXAMPLE-001,Example person,Example project,2024-01-01\n", mimetype="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="aircraft.csv"'})


@app.delete("/api/admin/drones/<int:drone_id>")
def admin_delete_drone(drone_id):
    """Delete an aircraft that never flew: no log, flight or paper record links to it (else 409: discard it, status
    Discard, which keeps it and its flights). A copy of it with its aliases, boards and projects is kept in
    deleted_records (Audit log), with who deleted it and when."""
    admin_required()
    con = conn()
    row = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if row is None:
        return jsonify(error="no such aircraft"), 404
    logs = con.execute("SELECT COUNT(DISTINCT log_id) FROM aircraft WHERE drone_id=?", (drone_id,)).fetchone()[0]
    records = con.execute("SELECT COUNT(*) FROM flight_records WHERE drone_id=?", (drone_id,)).fetchone()[0]
    if logs or records:
        return jsonify(error=f"{row['name']} has " + " and ".join(filter(None, (
            f"{logs} linked log{'s' * (logs != 1)}" if logs else "",
            f"{records} paper record{'s' * (records != 1)}" if records else ""))) +
            ": discard it instead (status Discard), which keeps it and its flights.", logs=logs, records=records), 409
    body = request.get_json(silent=True)
    reason = body.get("reason") if isinstance(body, dict) else None
    reason = (reason.strip()[:retention.REASON_MAX] if isinstance(reason, str) else "") or "Aircraft deleted (no flights)"
    rows = lambda table: [dict(r) for r in con.execute(f"SELECT * FROM {table} WHERE drone_id=? ORDER BY rowid",  # noqa: E731
                                                       (drone_id,))]
    snapshot = dict(drone=dict(row), aliases=rows("drone_aliases"), boards=rows("drone_boards"),
                    projects=rows("drone_projects"))
    if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operation_drones'").fetchone():
        snapshot["operations"] = rows("operation_drones")  # agenda module: the teams that fly it
    label = f"Aircraft {row['name']}" + (f" ({row['unique_id']})" if row["unique_id"] else "")
    with con:
        retention.record_deletion(con, "aircraft", drone_id, label, snapshot, reason, g.user, now())
        con.execute("DELETE FROM drones WHERE id=?", (drone_id,))
    return jsonify(ok=True)


@app.post("/api/admin/drone-aliases")
def admin_add_drone_alias():
    admin_required()
    body = request.get_json(silent=True) or {}
    alias = (body.get("alias") or "").strip()
    if not alias or len(alias) > 80:
        return jsonify(error="alias must be 1-80 characters"), 400
    try:
        drone_id = int(body.get("drone_id"))
    except (TypeError, ValueError):
        return jsonify(error="choose an aircraft"), 400
    con = conn()
    if not con.execute("SELECT 1 FROM drones WHERE id=?", (drone_id,)).fetchone():
        return jsonify(error="no such aircraft"), 404
    if is_default_log_name(alias):
        return jsonify(error=f"{alias} is an autopilot's default name, shared by every drone where it was never "
                             "changed; link the board ID of its logs instead (Shared names)."), 409
    if name_taken(con, alias, drone_id):
        return jsonify(error="that name is already used by an aircraft or alias"), 409
    try:
        con.execute("INSERT INTO drone_aliases (drone_id, alias) VALUES (?,?)", (drone_id, alias))
    except sqlite3.IntegrityError:
        return jsonify(error="that name is already used by an aircraft or alias"), 409
    remember_drone_log_identity(con, drone_id, alias)
    relink_all_aircraft(con)
    fill_drone_defaults(con, drone_id)
    con.commit()
    return jsonify(ok=True)


@app.route("/api/admin/ambiguous-drone-names", methods=["POST", "DELETE"])
def admin_ambiguous_drone_name():
    session_required()
    admin_required()
    body = request.get_json(silent=True)
    name = body.get("name") if isinstance(body, dict) else None
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        return jsonify(error="name must be 1-80 characters"), 400
    name = name.strip()
    con = conn()
    if request.method == "POST":
        if con.execute("SELECT 1 FROM drones WHERE name=? OR unique_id=?", (name, name)).fetchone():
            return jsonify(error="A fleet name or serial cannot be marked ambiguous; use the generic logged name."), 409
        with con:
            con.execute("INSERT OR IGNORE INTO ambiguous_drone_names(name) VALUES(?)", (name,))
            con.execute("DELETE FROM drone_aliases WHERE alias=?", (name,))
            for row in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE TRIM(name)=? COLLATE NOCASE", (name,)):
                link_log_aircraft(con, row["log_id"], logged_name=name)
    else:
        if is_default_log_name(name):
            return jsonify(error=f"{name} is an autopilot's default name and stays shared; link the boards of its "
                                 "logs instead."), 409
        with con:
            con.execute("DELETE FROM ambiguous_drone_names WHERE name=?", (name,))
            for row in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE TRIM(name)=? COLLATE NOCASE", (name,)):
                link_log_aircraft(con, row["log_id"], logged_name=name)
    return jsonify(ok=True)


@app.put("/api/admin/logs/<int:log_id>/aircraft/<int:ac_id>")
def admin_log_aircraft_link(log_id, ac_id):
    session_required()
    admin_required()
    con = conn()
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
        link_log_aircraft(con, log_id, ac_id=ac_id)
    return jsonify(ok=True)


@app.delete("/api/admin/drone-aliases")
def admin_delete_drone_alias():
    admin_required()
    alias = ((request.get_json(silent=True) or {}).get("alias") or "").strip()
    if not alias or len(alias) > 80:
        return jsonify(error="alias must be 1-80 characters"), 400
    con = conn()
    con.execute("DELETE FROM drone_aliases WHERE alias=?", (alias,))
    key = alias.casefold()
    affected = [(r["log_id"], r["name"]) for r in con.execute("SELECT DISTINCT log_id, name FROM aircraft")
                if key == (r["name"] or "").strip().casefold()
                or any(key == token.casefold() for token in identity_tokens(r["name"]))]
    for log_id, name in affected:
        link_log_aircraft(con, log_id, logged_name=name, remember_identity=False)
    con.commit()
    return jsonify(ok=True)


@app.put("/api/admin/drone-boards")
def admin_link_drone_board():
    """Link an autopilot board ID to a fleet aircraft: every recording on that board follows it, now and in later
    uploads. Hand assignments of single recordings on the board are replaced; a clear name still wins."""
    admin_required()
    body = request.get_json(silent=True) or {}
    uid = (body.get("mcu_uid") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{2,128}", uid):
        return jsonify(error="send the board ID as hex"), 400
    con = conn()
    drone_id = body.get("drone_id")
    if not isinstance(drone_id, int) or not con.execute("SELECT 1 FROM drones WHERE id=?", (drone_id,)).fetchone():
        return jsonify(error="unknown aircraft"), 400
    con.execute("INSERT INTO drone_boards (mcu_uid, drone_id, source, created_at) VALUES (?,?,'manual',?)"
                " ON CONFLICT(mcu_uid) DO UPDATE SET drone_id=excluded.drone_id, source='manual'", (uid, drone_id, now()))
    con.execute("DELETE FROM log_aircraft_links WHERE (log_id, ac_id) IN"
                " (SELECT log_id, ac_id FROM aircraft WHERE mcu_uid=?)", (uid,))
    cache = {}
    for r in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE mcu_uid=?", (uid,)).fetchall():
        link_log_aircraft(con, r["log_id"], remember_identity=False, cache=cache)
    con.commit()
    return jsonify(ok=True)


@app.delete("/api/admin/drone-boards")
@app.post("/api/admin/drone-boards/allow")
def admin_drone_board():
    """Exclude an autopilot board ID from aircraft matching (DELETE), or let it be learned again (allow)."""
    admin_required()
    uid = ((request.get_json(silent=True) or {}).get("mcu_uid") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{2,128}", uid):
        return jsonify(error="send the board ID as hex"), 400
    con = conn()
    if request.method == "DELETE":
        con.execute("INSERT INTO drone_boards (mcu_uid, drone_id, source, created_at) VALUES (?,NULL,'manual',?)"
                    " ON CONFLICT(mcu_uid) DO UPDATE SET drone_id=NULL, source='manual'", (uid, now()))
    else:
        con.execute("DELETE FROM drone_boards WHERE mcu_uid=? AND drone_id IS NULL", (uid,))
    cache = {}
    for r in con.execute("SELECT DISTINCT log_id FROM aircraft WHERE mcu_uid=?", (uid,)).fetchall():
        link_log_aircraft(con, r["log_id"], remember_identity=False, cache=cache)
    con.commit()
    return jsonify(ok=True)


@app.put("/api/logs/<int:log_id>/project")
def set_log_project(log_id):
    admin_required()
    con = conn()
    visible_log(con, log_id, "id")
    raw = (request.get_json(silent=True) or {}).get("project_id")
    project_id = int(raw) if isinstance(raw, int) or (isinstance(raw, str) and raw.isdigit()) else None
    if raw not in (None, "") and project_id is None:
        return jsonify(error="no such project"), 400
    if project_id is not None and not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        return jsonify(error="no such project"), 404
    con.execute("UPDATE logs SET project_id=? WHERE id=?", (project_id, log_id))
    con.commit()
    return jsonify(ok=True)


@app.put("/api/logs/<int:log_id>/date")
def set_log_date(log_id):
    """Set or clear the calendar date used when the file clock is missing or 1980. Time of day is kept."""
    con = conn()
    row = visible_log(con, log_id)
    if not can_set_log_date(con, row):
        return jsonify(error="you cannot set the date of this log"), 403
    value = parse_date_override((request.get_json(silent=True) or {}).get("date_override"))
    if value is False:
        return jsonify(error="enter a date as YYYY-MM-DD"), 400
    con.execute("UPDATE logs SET date_override=?, date_override_by=?, date_override_note=NULL WHERE id=?",
                (value, g.user["id"] if value else None, log_id))
    redo_undated_projects(con, log_id=log_id)
    assign_log_flights(con, log_id)
    con.commit()
    out = log_dict(con.execute("SELECT * FROM logs WHERE id=?", (log_id,)).fetchone())
    out["can_edit_date"] = True
    return jsonify(ok=True, date_override=value, date_ok=out["date_ok"], start_utc=out.get("start_utc"))


def date_suggestions(con):
    return date_suggest.suggestions(con, clock_implausible)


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


def accept_date_suggestion(con, log_id, suggestion):
    con.execute("UPDATE logs SET date_override=?, date_override_by=?, date_override_note=? WHERE id=?",
                (suggestion["date"], g.user["id"], "suggested: " + suggestion["reason"], log_id))
    redo_undated_projects(con, log_id=log_id)
    assign_log_flights(con, log_id)


def log_folder(name):
    return (name or "").replace("\\", "/").rpartition("/")[0]


def folder_suggestions(con, row, found):
    """The suggestions for the logs in the same upload folder as row that this user may date (row's own included)."""
    folder = log_folder(row["name"])
    rows = con.execute(f"SELECT * FROM logs WHERE id IN ({','.join('?' * len(found))})", list(found)).fetchall() \
        if found else []
    return {r["id"]: found[r["id"]] for r in rows if log_folder(r["name"]) == folder and can_set_log_date(con, r)}


@app.post("/api/logs/<int:log_id>/date/suggestion")
def accept_log_date_suggestion(log_id):
    """Accept the date suggestion of this log (see date_suggest), or with {"folder": true} those of every log in its
    upload folder that the user may date; sets the date override."""
    con = conn()
    row = visible_log(con, log_id)
    if not can_set_log_date(con, row):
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


@app.get("/api/admin/date-suggestions")
def admin_date_suggestions():
    """List the date suggestions for logs without a usable date."""
    admin_required()
    con = conn()
    found = date_suggestions(con)
    names = {r["id"]: r["name"] for r in con.execute(
        f"SELECT id, name FROM logs WHERE id IN ({','.join('?' * len(found))})", list(found))} if found else {}
    return jsonify(suggestions=[dict(s, log_id=i, log_name=names.get(i)) for i, s in sorted(found.items())])


@app.post("/api/admin/date-suggestions")
def admin_accept_date_suggestions():
    """Accept the date suggestions: all, or only {"log_ids": [...]}."""
    admin_required()
    con = conn()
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


@app.put("/api/flights/<int:flight_id>/project")
def set_flight_project(flight_id):
    raw = (request.get_json(silent=True) or {}).get("project_id")
    project_id = parse_project_id(raw)
    if project_id is False:
        return jsonify(error="no such project"), 400
    con = conn()
    msg, code = apply_flight_project(con, flight_id, project_id)
    if msg == "missing":
        abort(404)
    if msg:
        return jsonify(error=msg), code
    con.commit()
    name = con.execute("SELECT name FROM projects WHERE id=?", (project_id,)).fetchone() if project_id else None
    return jsonify(ok=True, project_id=project_id, project_name=name["name"] if name else None)


@app.put("/api/flights/project")
def set_flights_project():
    """Set the project on several flights. null clears the project."""
    body = request.get_json(silent=True) or {}
    ids = body.get("flight_ids") or []
    try:
        ids = [int(x) for x in ids]
    except (TypeError, ValueError):
        return jsonify(error="choose flights"), 400
    if not ids:
        return jsonify(error="choose flights"), 400
    if "project_id" not in body:
        return jsonify(error="choose a project"), 400
    project_id = parse_project_id(body.get("project_id"))
    if project_id is False:
        return jsonify(error="no such project"), 400
    con = conn()
    for fid in ids:
        msg, code = apply_flight_project(con, fid, project_id)
        if msg == "missing":
            abort(404)
        if msg:
            return jsonify(error=msg), code
    con.commit()
    return jsonify(ok=True, updated=len(ids))


def parse_user_id(raw):
    if raw in (None, ""):
        return None
    if isinstance(raw, int) or (isinstance(raw, str) and str(raw).isdigit()):
        return int(raw)
    return False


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


def apply_flight_project(con, flight_id, project_id):
    row, err = visible_editable_flight(con, flight_id)
    if err == "missing":
        return "missing", 404
    if err == "forbidden":
        return "you cannot change the project of this flight", 403
    if project_id is not None and not live_project(con, project_id):
        return "no such project", 404
    if project_id is not None and not can_upload(con, project_id) and not g.user["is_admin"]:
        return "you cannot put flights in this project", 403
    con.execute("UPDATE flights SET project_id=?, project_source='manual' WHERE id=?", (project_id, flight_id))
    # a log without a project follows its flights when they are all in one project, so project members see the log
    con.execute(db.LOG_PROJECT_FROM_FLIGHTS + " AND id=?", (row["log_id"],))
    return None, None


def apply_flight_crew(con, flight_id, body):
    updates, params = [], []
    for role in ROLES:
        key = role + "_user_id"
        if key not in body:
            continue
        uid = parse_user_id(body.get(key))
        if uid is False:
            return "choose a person", 400
        if uid is not None and not con.execute("SELECT 1 FROM users WHERE id=? AND is_active=1", (uid,)).fetchone():
            return "no such user", 404
        updates.append(f"{role}_user_id=?")
        params.append(uid)
    if not updates:
        return "nothing to update", 400
    con.execute(f"UPDATE flights SET {', '.join(updates)} WHERE id=?", (*params, flight_id))
    return None, None


@app.put("/api/flights/crew")
def set_flights_crew():
    """Set PIC/PAC/GCS on several flights. Omitted fields are left as they are; null clears an override."""
    body = request.get_json(silent=True) or {}
    ids = body.get("flight_ids") or []
    try:
        ids = [int(x) for x in ids]
    except (TypeError, ValueError):
        return jsonify(error="choose flights"), 400
    if not ids:
        return jsonify(error="choose flights"), 400
    patch = {k: body[k] for k in ("pic_user_id", "pac_user_id", "gcs_user_id") if k in body}
    if not patch:
        return jsonify(error="choose a PIC, PAC or GCS"), 400
    con = conn()
    for fid in ids:
        row, err = visible_editable_flight(con, fid)
        if err == "missing":
            abort(404)
        if err == "forbidden":
            return jsonify(error="you cannot edit names on one of these flights"), 403
        msg, code = apply_flight_crew(con, fid, patch)
        if msg:
            return jsonify(error=msg), code
    con.commit()
    return jsonify(ok=True, updated=len(ids))


def flight_pic_id(con, flight_id, resolve):
    """The person who is PIC of a logged flight: set by hand, else matched from the name in the log (or the uploader)."""
    r = con.execute("SELECT f.pic_user_id, a.pic, l.uploaded_by FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                    " JOIN logs l ON l.id=a.log_id WHERE f.id=?", (flight_id,)).fetchone()
    if r is None:
        return None
    if r["pic_user_id"]:
        return r["pic_user_id"]
    person = resolve("pic", r["pic"], r["uploaded_by"])
    return person["id"] if person else None


@app.put("/api/logbook/records")
def update_logbook_records():
    """Atomically edit mixed logbook sources, or hide/restore them without deleting data. An admin's API key may
    only set the operator, category and authorisation, for scripted bulk annotation."""
    body = request.get_json(silent=True)
    if not (g.via_key and g.user["is_admin"] and isinstance(body, dict)
            and set(body) <= {"record_keys", "operator_id", "category", "authorisation_id"}):
        session_required()
    if not isinstance(body, dict):
        return jsonify(error="Send a JSON object."), 400
    keys = body.get("record_keys")
    if not isinstance(keys, list) or not keys or len(keys) > 5000:
        return jsonify(error="Select between 1 and 5000 source records."), 400
    targets = set()
    for key in keys:
        if not isinstance(key, str) or not re.fullmatch(r"(log|paper):[1-9][0-9]{0,18}", key):
            return jsonify(error="Invalid record key."), 400
        kind, identity = key.split(":")
        if int(identity) > 2**63 - 1:
            return jsonify(error="Invalid record key."), 400
        targets.add((kind, int(identity)))
    changes = {k: body[k] for k in ("project_id", "pic_user_id", "pac_user_id", "gcs_user_id", "operator_id", "hidden",
                                    "verdict", "preflight", "tags_add", "tags_remove") if k in body}
    if "category" in body or "authorisation_id" in body:
        changes["category"] = {k: body.get(k) for k in ("category", "authorisation_id")}
    if not changes:
        return jsonify(error="Choose fields to change."), 400
    if ("hidden" in changes or any(kind == "paper" for kind, _ in targets)) and not g.user["is_admin"]:
        return jsonify(error="Administrator access is required."), 403
    if "hidden" in changes and type(changes["hidden"]) is not bool:
        return jsonify(error="Hidden must be true or false."), 400
    if "preflight" in changes and type(changes["preflight"]) is not bool:
        return jsonify(error="Pre-flight inspection must be true or false."), 400
    if "verdict" in changes and changes["verdict"] not in ("flight", "ground", None):
        return jsonify(error="The classification must be flight, ground or null (automatic)."), 400
    if "verdict" in changes and any(kind == "paper" for kind, _ in targets):
        return jsonify(error="Paper records are always flights; only logged flights can be classified."), 400
    con = conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            try:  # tags: new names create tags; removed ones are ids (tags.py)
                if "tags_add" in changes:
                    changes["tags_add"] = tags.resolve(con, changes["tags_add"], g.user["id"], now())
                if "tags_remove" in changes:
                    changes["tags_remove"] = tags.known_ids(con, changes["tags_remove"])
            except tags.TagError as exc:
                raise historical.RecordError(str(exc), exc.status) from None
            tag_change = {"add": changes.pop("tags_add", ()), "remove": changes.pop("tags_remove", ())}
            for key in ("pic_user_id", "pac_user_id", "gcs_user_id"):
                if key not in changes:
                    continue
                uid = parse_user_id(changes[key])
                if uid is False or (uid is not None and not 1 <= uid <= 2**63 - 1):
                    raise historical.RecordError("Choose an active person.")
                if uid is not None and not con.execute(
                        "SELECT 1 FROM users WHERE id=? AND is_active=1", (uid,)).fetchone():
                    raise historical.RecordError("Choose an active person.")
                changes[key] = uid
            if "project_id" in changes:
                pid = parse_project_id(changes["project_id"])
                if pid is False or (pid is not None and not 1 <= pid <= 2**63 - 1):
                    raise historical.RecordError("Choose an existing project.")
                if pid is not None and not live_project(con, pid):
                    raise historical.RecordError("Choose an existing project.")
                changes["project_id"] = pid
            if "operator_id" in changes:  # null: back to the operator of the project, place or our own
                changes["operator_id"] = operators.parse_id(con, changes["operator_id"])
                if changes["operator_id"] is False:
                    raise historical.RecordError("Choose an existing operator.")
            if "category" in changes:  # both empty: back to the category of the project, place or date
                try:
                    changes["category"] = categories.parse(con, changes["category"])
                except categories.CategoryError as exc:
                    raise historical.RecordError(str(exc)) from None
            # who may choose this operator or category (choices.py): the person editing and each entry's PIC
            choice = {}
            if "operator_id" in changes:
                choice["operator_id"] = changes["operator_id"]
            if "category" in changes:
                choice["category"], choice["authorisation_id"] = changes["category"]
            resolve = person_resolver(con) if choice else None

            def may_choose(pic_id):
                try:
                    choices.check(con, g.user, pic_id, **choice)
                except choices.ChoiceError as exc:
                    raise historical.RecordError(str(exc), exc.status) from None
            log_flights = set()
            for kind, identity in sorted(targets):
                if kind == "paper":
                    row = historical.visible(con, g.user, identity)
                    values = {key: row[key] for key in historical.FIELDS}
                    values.update({key: value for key, value in changes.items() if key not in ("hidden", "category", "preflight")})
                    if "preflight" in changes:
                        values["preflight"] = 1 if changes["preflight"] else None
                    if "category" in changes:
                        values["category"], values["authorisation_id"] = changes["category"]
                    if values["pic_user_id"] is None or values["project_id"] is None:
                        raise historical.RecordError("Paper records require a PIC and project; choose Keep or a person/project.")
                    if choice:
                        may_choose(values["pic_user_id"])
                    if any(key != "hidden" for key in changes):
                        historical.store(con, values, g.user["id"], now(), identity)
                    if tag_change["add"] or tag_change["remove"]:
                        tags.change(con, "flight_records", identity, **tag_change)
                    if "hidden" in changes:
                        con.execute("UPDATE flight_records SET hidden=? WHERE id=?", (int(changes["hidden"]), identity))
                else:
                    _, err = visible_editable_flight(con, identity)
                    if err:
                        raise historical.RecordError("No such editable flight.", 404 if err == "missing" else 403)
                    if choice:
                        may_choose(changes["pic_user_id"] if "pic_user_id" in changes else flight_pic_id(con, identity, resolve))
                    if "project_id" in changes:
                        msg, code = apply_flight_project(con, identity, changes["project_id"])
                        if msg:
                            raise historical.RecordError(msg, code)
                    if any(key.endswith("_user_id") for key in changes):
                        msg, code = apply_flight_crew(con, identity, changes)
                        if msg:
                            raise historical.RecordError(msg, code)
                    if "operator_id" in changes:
                        con.execute("UPDATE flights SET operator_id=? WHERE id=?", (changes["operator_id"], identity))
                        log_flights.add(identity)
                    if "category" in changes:
                        con.execute("UPDATE flights SET category=?, authorisation_id=? WHERE id=?",
                                    (*changes["category"], identity))
                        log_flights.add(identity)
                    if "hidden" in changes:
                        con.execute("UPDATE flights SET hidden=? WHERE id=?", (int(changes["hidden"]), identity))
                    if "verdict" in changes:
                        con.execute("UPDATE flights SET verdict_override=? WHERE id=?", (changes["verdict"], identity))
                    if tag_change["add"] or tag_change["remove"]:
                        tags.change(con, "flights", identity, **tag_change)
                    if "preflight" in changes:
                        if changes["preflight"]:  # an earlier confirmation keeps who confirmed it and when
                            con.execute("UPDATE flights SET preflight_by=?, preflight_at=? WHERE id=? AND preflight_at IS NULL",
                                        (g.user["id"], now(), identity))
                        else:
                            con.execute("UPDATE flights SET preflight_by=NULL, preflight_at=NULL, preflight_special=NULL"
                                        " WHERE id=?", (identity,))
            if log_flights:  # the paper records linked to an entry carry its operator and category too
                for record_id in {k["record_id"] for k in links.resolved(con) if k["same"] and k["flight_id"] in log_flights}:
                    if "operator_id" in changes:
                        con.execute("UPDATE flight_records SET operator_id=? WHERE id=?", (changes["operator_id"], record_id))
                    if "category" in changes:
                        con.execute("UPDATE flight_records SET category=?, authorisation_id=? WHERE id=?",
                                    (*changes["category"], record_id))
            links.auto_link(con, now())
        return jsonify(ok=True, updated=len(targets))
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@app.put("/api/flights/<int:flight_id>/crew")
def set_flight_crew(flight_id):
    con = conn()
    row, err = visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot edit names on this flight"), 403
    msg, code = apply_flight_crew(con, flight_id, request.get_json(silent=True) or {})
    if msg:
        return jsonify(error=msg), code
    con.commit()
    return jsonify(ok=True)


@app.post("/api/links")
def decide_flight_link():
    """Mark a paper record and the telemetry flights of one logbook entry as the same flight (same=true) or as
    different flights (same=false, which also undoes a link and keeps automatic linking from making it again).
    Needs edit rights on the paper record and on every flight."""
    session_required()
    body = request.get_json(silent=True) or {}
    record_id, flight_ids, same = body.get("record_id"), body.get("flight_ids"), body.get("same")
    if (type(record_id) is not int or type(same) is not bool or not isinstance(flight_ids, list)
            or not flight_ids or len(flight_ids) > 50 or any(type(f) is not int for f in flight_ids)):
        return jsonify(error="record_id, flight_ids (list) and same (true/false) are required"), 400
    con = conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = historical.visible(con, g.user, record_id)
            if not historical.can_edit(con, g.user, row["project_id"]):
                raise historical.RecordError("Edit access to the project is required to change this record.", 403)
            for flight_id in flight_ids:
                _, err = visible_editable_flight(con, flight_id)
                if err:
                    raise historical.RecordError("No such editable flight.", 404 if err == "missing" else 403)
            links.decide(con, record_id, flight_ids, same, "manual", g.user["id"], now())
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@app.delete("/api/links")
def forget_flight_link():
    """Undo decisions between a paper record and flights: they return to automatic matching. Same rights as deciding."""
    session_required()
    body = request.get_json(silent=True) or {}
    record_id, flight_ids = body.get("record_id"), body.get("flight_ids")
    if (type(record_id) is not int or not isinstance(flight_ids, list) or not flight_ids or len(flight_ids) > 50
            or any(type(f) is not int for f in flight_ids)):
        return jsonify(error="record_id and flight_ids (list) are required"), 400
    con = conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = historical.visible(con, g.user, record_id)
            if not historical.can_edit(con, g.user, row["project_id"]):
                raise historical.RecordError("Edit access to the project is required to change this record.", 403)
            for flight_id in flight_ids:
                _, err = visible_editable_flight(con, flight_id)
                if err:
                    raise historical.RecordError("No such editable flight.", 404 if err == "missing" else 403)
            links.forget(con, record_id, flight_ids)
            links.auto_link(con, now())
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@app.get("/review")
def review_page():
    return send_from_directory(PAGES_DIR, "review.html")


def review_entry(r):
    """What the review page shows of a logbook row."""
    crew = {role: (r.get(role + "_user") or {}).get("display_name") or r.get(role) for role in ROLES}
    return dict({k: r.get(k) for k in ("takeoff_utc", "landing_utc", "duration_s", "verdict", "aircraft", "drone_id",
                                        "project_name", "takeoff_place", "goal", "comment", "flight_count",
                                        "record_kind", "reference")},
                **crew, flight_ids=[s["flight_id"] for s in r.get("sources") or []],
                log_types=sorted({s["log_type"] for s in r.get("sources") or []}),
                record_id=r.get("manual_id"), can_edit=bool(r.get("can_edit_record") if r.get("manual_id")
                                                            else r.get("can_edit_project")))


@app.get("/api/review")
def review_queue():
    """Open paper <-> log cases a person has to decide (#49): possible duplicates, paper records where only another
    aircraft flew at that time, and conflicts nobody accepted yet. Built from the rows the user can see, from the
    same read model as the logbook; decisions go through /api/links and need edit rights."""
    con = conn()
    rows = logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"))
    telemetry = [r for r in rows if r["source_type"] == "telemetry"]
    by_flight = {s["flight_id"]: r for r in telemetry for s in r["sources"]}
    decided = {(d["record_id"], d["flight_id"]) for d in links.resolved(con)}
    cases = []
    timed_telemetry = None
    for p in rows:
        if p["source_type"] != "paper":
            continue
        paper = review_entry(p)
        if p.get("possible_duplicates"):
            candidates = [review_entry(by_flight[d["flight_ids"][0]]) for d in p["possible_duplicates"]
                          if d["flight_ids"] and d["flight_ids"][0] in by_flight]
            cases.append(dict(kind="possible duplicate", paper=paper, candidates=candidates))
            continue
        window = links.paper_window(dict(date=p["takeoff_utc"][:10], takeoff_time=p["takeoff_utc"][11:19] or None,
                                         kind=p["record_kind"], duration_s=p["duration_s"]))
        if window is None:
            continue
        if timed_telemetry is None:
            timed_telemetry = []
            for i, r in enumerate(telemetry):
                if r.get("takeoff_utc") and not r.get("linked_records"):
                    start = links._ts(r["takeoff_utc"])
                    if start is not None:
                        timed_telemetry.append((start, i))
            timed_telemetry.sort()
        left = bisect.bisect_left(timed_telemetry, (window[0], -1))
        right = bisect.bisect_right(timed_telemetry, (window[1], len(telemetry)))
        # Keep the original logbook order, not the index's chronological order.
        nearby = (telemetry[i] for i in sorted(i for _, i in timed_telemetry[left:right]))
        others = [review_entry(r) for r in nearby
                  if r["drone_id"] != p["drone_id"]
                  and not any((p["manual_id"], s["flight_id"]) in decided for s in r["sources"])]
        if others:
            cases.append(dict(kind="other aircraft", paper=paper, candidates=others))
    for r in telemetry:
        open_conflicts = [c for c in r.get("conflicts") or [] if not c.get("reviewed_by")]
        if open_conflicts:
            cases.append(dict(kind="conflict", entry=review_entry(r), conflicts=open_conflicts,
                              linked_records=r["linked_records"]))
    cases.sort(key=lambda c: ((c.get("paper") or c.get("entry"))["aircraft"] or "",
                              (c.get("paper") or c.get("entry"))["takeoff_utc"] or ""))
    visible = {p["manual_id"] for p in rows if p["source_type"] == "paper"} | {
        l["id"] for r in telemetry for l in r.get("linked_records") or []}
    recent = [dict(r) for r in con.execute(
        "SELECT k.record_id, k.same, k.created_at, COALESCE(u.display_name, u.username) AS by_name,"
        " (SELECT reference FROM flight_records WHERE id=k.record_id) AS reference, f.id AS flight_id"
        " FROM flight_links k LEFT JOIN users u ON u.id=k.created_by"
        " JOIN aircraft a ON a.log_id=k.log_id AND COALESCE(a.ac_id, ?)=k.ac_id"
        " JOIN flights f ON f.aircraft_id=a.id AND f.idx=k.idx"
        " WHERE k.origin='manual' ORDER BY k.created_at DESC, k.id DESC LIMIT 200", (links.NO_AC_ID,))
        if r["record_id"] in visible][:30]
    return jsonify(cases=cases, recent=recent)


@app.post("/api/review/conflicts")
def accept_conflict():
    """Accept the log value for one conflict (record, field, both values as shown); other values reopen it."""
    body = request.get_json(silent=True) or {}
    record_id, field = body.get("record_id"), body.get("field")
    paper, log = body.get("paper"), body.get("log")
    if type(record_id) is not int or field not in ("aircraft", "project", "place", "PIC", "PAC", "GCS"):
        return jsonify(error="record_id and field are required"), 400
    con = conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = historical.visible(con, g.user, record_id)
            if not historical.can_edit(con, g.user, row["project_id"]):
                raise historical.RecordError("Edit access to the project is required to change this record.", 403)
            con.execute("INSERT OR REPLACE INTO conflict_reviews(record_id, field, paper, log, reviewed_by, reviewed_at)"
                        " VALUES (?,?,?,?,?,?)", (record_id, field, str(paper), str(log), g.user["id"], now()))
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@app.post("/api/sources/links")
def decide_source_link():
    """Correct the automatic SD/GCS merging by hand. same=true: all flight_ids are one flight (join);
    same=false: the first flight is not the same flight as each of the others (split it off).
    Needs edit rights on every flight."""
    session_required()
    body = request.get_json(silent=True) or {}
    flight_ids, same = body.get("flight_ids"), body.get("same")
    if (type(same) is not bool or not isinstance(flight_ids, list) or not 2 <= len(flight_ids) <= 20
            or any(type(f) is not int for f in flight_ids) or len(set(flight_ids)) < len(flight_ids)):
        return jsonify(error="flight_ids (2-20 different flights) and same (true/false) are required"), 400
    con = conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            for flight_id in flight_ids:
                _, err = visible_editable_flight(con, flight_id)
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
                    links.decide_sources(con, other, [f for f in flight_ids if f != other], True, g.user["id"], now())
            links.decide_sources(con, flight_ids[0], flight_ids[1:], same, g.user["id"], now())
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


COMMENT_MAX = 4000


@app.put("/api/flights/<int:flight_id>/comment")
def set_flight_comment(flight_id):
    con = conn()
    row, err = visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot comment on this flight"), 403
    comment = ((request.get_json(silent=True) or {}).get("comment") or "").strip() or None
    if comment and len(comment) > COMMENT_MAX:
        return jsonify(error="comment is too long (max 4000 characters)"), 400
    con.execute("UPDATE flights SET comment=? WHERE id=?", (comment, flight_id))
    con.commit()
    return jsonify(ok=True, comment=comment)


GOAL_MAX = 300


@app.put("/api/flights/<int:flight_id>/goal")
def set_flight_goal(flight_id):
    """Type the flight goal when the logged one is missing or wrong; empty returns to the logged goal. Same rights
    as the comment; kept across a re-parse."""
    con = conn()
    _, err = visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot change the goal of this flight"), 403
    raw = (request.get_json(silent=True) or {}).get("goal")
    if raw is not None and not isinstance(raw, str):
        return jsonify(error="goal must be text"), 400
    goal = " ".join((raw or "").split()) or None
    if goal and len(goal) > GOAL_MAX:
        return jsonify(error=f"goal is too long (max {GOAL_MAX} characters)"), 400
    con.execute("UPDATE flights SET goal_override=? WHERE id=?", (goal, flight_id))
    con.commit()
    return jsonify(ok=True, goal=goal)


def place_name(con, place_id):
    row = con.execute("SELECT name FROM places WHERE id=?", (place_id,)).fetchone() if place_id is not None else None
    return row["name"] if row else None


def parse_place_id(con, raw):
    """A location id from a request: the id, None for empty/null, or False when there is no such location."""
    if raw in (None, ""):
        return None
    try:
        place_id = int(raw)
    except (TypeError, ValueError):
        return False
    return place_id if con.execute("SELECT 1 FROM places WHERE id=?", (place_id,)).fetchone() else False


@app.put("/api/flights/<int:flight_id>/track-origin")
def set_flight_track_origin(flight_id):
    """Set the location where this flight's track without GPS starts on the map ({"place_id": id}; null = the
    project's default). Same rights as the goal; kept across a re-parse."""
    con = conn()
    _, err = visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot change the track origin of this flight"), 403
    place_id = parse_place_id(con, (request.get_json(silent=True) or {}).get("place_id"))
    if place_id is False or (place_id is not None and place_id not in
                             {p["id"] for p in origin_places(con, *origin_ids(con, flight_id))}):
        return jsonify(error="no such location"), 400  # also one this person may not see
    con.execute("UPDATE flights SET track_origin_place_id=? WHERE id=?", (place_id, flight_id))
    con.commit()
    return jsonify(ok=True)


@app.put("/api/flights/<int:flight_id>/tags")
def set_flight_tags(flight_id):
    """Set the tags of a logged flight ({"tags": [names]}; new names create tags, tags.py). Same rights as the goal;
    kept across a re-parse."""
    con = conn()
    _, err = visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot tag this flight"), 403
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            ids = tags.resolve(con, (request.get_json(silent=True) or {}).get("tags"), g.user["id"], now())
            tags.change(con, "flights", flight_id, replace=ids)
    except tags.TagError as exc:
        return jsonify(error=str(exc)), exc.status
    return jsonify(ok=True)


@app.put("/api/flights/<int:flight_id>/preflight")
def set_flight_preflight(flight_id):
    """Confirm that the pre-flight inspection was completed for a logged flight without a checklist in its log
    ({"completed": true}, optionally with "special": the special conditions of the location, airspace or weather and
    their mitigation), or take the confirmation back (false). Same rights as the goal; kept across a re-parse."""
    con = conn()
    _, err = visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot confirm the pre-flight inspection of this flight"), 403
    body = request.get_json(silent=True) or {}
    completed = body.get("completed")
    if type(completed) is not bool:
        return jsonify(error="completed must be true or false"), 400
    try:
        special = historical.special_value(body.get("special"))
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status
    if completed:  # an earlier confirmation keeps who confirmed it and when; its note can be changed
        con.execute("UPDATE flights SET preflight_by=?, preflight_at=? WHERE id=? AND preflight_at IS NULL",
                    (g.user["id"], now(), flight_id))
        if "special" in body:
            con.execute("UPDATE flights SET preflight_special=? WHERE id=?", (special, flight_id))
    else:
        con.execute("UPDATE flights SET preflight_by=NULL, preflight_at=NULL, preflight_special=NULL WHERE id=?",
                    (flight_id,))
    con.commit()
    return jsonify(ok=True)


def drone_choices(con):
    """Fleet aircraft this user may link a recording to: all for admins, else those whose timeline or default project
    is one where the user may upload (so a recording is not moved into someone else's project)."""
    rows = con.execute("SELECT id, name, unique_id, status, default_project_id FROM drones ORDER BY name COLLATE NOCASE").fetchall()
    if g.user["is_admin"]:
        return [dict(id=r["id"], name=r["name"], unique_id=r["unique_id"], status=r["status"]) for r in rows]
    mine = {r[0] for r in con.execute("SELECT project_id FROM project_members WHERE user_id=? AND role IN ("
                                      + ",".join("?" * len(ADD_ROLES)) + ")", (g.user["id"], *ADD_ROLES))}
    periods = {}
    for r in con.execute("SELECT drone_id, project_id FROM drone_projects"):
        periods.setdefault(r[0], set()).add(r[1])
    return [dict(id=r["id"], name=r["name"], unique_id=r["unique_id"], status=r["status"]) for r in rows
            if (periods.get(r["id"], set()) | {r["default_project_id"]}) & mine]


@app.get("/api/flights/<int:flight_id>/aircraft-choices")
def flight_aircraft_choices(flight_id):
    con = conn()
    _, err = visible_editable_flight(con, flight_id)
    if err:
        abort(404 if err == "missing" else 403)
    return jsonify(drones=drone_choices(con))


@app.put("/api/flights/<int:flight_id>/aircraft")
def set_flight_aircraft(flight_id):
    """Link the recording this flight is in (the log's aircraft) to a fleet aircraft, or clear that manual link
    (null) so the name decides again: the same per-log assignment as Aircraft Edit mode, for people who may edit
    the flight. It applies to every flight of that recording and survives a re-parse."""
    session_required()
    con = conn()
    row, err = visible_editable_flight(con, flight_id)
    if err == "missing":
        abort(404)
    if err == "forbidden":
        return jsonify(error="you cannot change the aircraft of this flight"), 403
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or "drone_id" not in body:
        return jsonify(error="send drone_id (or null to clear the manual assignment)"), 400
    drone_id = body["drone_id"]
    if drone_id is not None and (type(drone_id) is not int
                                 or drone_id not in {d["id"] for d in drone_choices(con)}):
        return jsonify(error="choose a fleet aircraft of a project you may upload to"), 400
    ac_id = con.execute("SELECT a.ac_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?",
                        (flight_id,)).fetchone()["ac_id"]
    with con:
        con.execute("DELETE FROM log_aircraft_links WHERE log_id=? AND ac_id=?", (row["log_id"], ac_id))
        if drone_id is not None:
            con.execute("INSERT INTO log_aircraft_links(log_id,ac_id,drone_id) VALUES(?,?,?)",
                        (row["log_id"], ac_id, drone_id))
        link_log_aircraft(con, row["log_id"], ac_id=ac_id)
    return jsonify(ok=True)


def issue_setup_token(con, user_id):
    """Invalidate any unused setup links for this user and return a new one-time token."""
    con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL", (now(), user_id))
    token = secrets.token_urlsafe(32)
    created = datetime.now(timezone.utc)
    expires = created + timedelta(hours=SETUP_HOURS)
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    con.execute("INSERT INTO password_setup_tokens (user_id, token_hash, created_at, expires_at) VALUES (?,?,?,?)",
                (user_id, hashlib.sha256(token.encode()).hexdigest(), created.strftime(fmt), expires.strftime(fmt)))
    return token, expires.strftime(fmt)


# New accounts need an email address; accounts made before this rule may still have none, but a set address can only be
# changed, not removed. External crew (no sign-in) and people created by imports or single sign-on are not affected.
EMAIL_REQUIRED = "an email address is required"


def clean_email(value):
    if value is None:
        return ""
    if not isinstance(value, str):
        return None
    email = value.strip()
    if not email:
        return ""
    if len(email) > 120 or any(c.isspace() for c in email) or email.count("@") != 1:
        return None
    local, domain = email.split("@")
    if not local or "." not in domain or domain.startswith(".") or domain.endswith("."):
        return None
    return email


def setup_url(token):
    return (config.env("PUBLIC_URL") or request.host_url).rstrip("/") + "/setup/" + token


def mail_setup_link(con, user_id, url, expires_at, new):
    """Email the setup link to the person; returns the address it goes to, or None."""
    action = "set a password for your new account" if new else "choose a new password"
    username = con.execute("SELECT username FROM users WHERE id=?", (user_id,)).fetchone()["username"]
    if not mail.notify(con, user_id, "account", branding.site_name() + ": " + ("your new account" if new else "set a new password"),
                       f"Open this link to {action} for {branding.site_name()}. It works once, until "
                       f"{expires_at.replace('T', ' ').replace('Z', ' UTC')}.\n\n{url}\n\n"
                       f"Your username, to sign in with afterwards: {username}"):
        return None
    return con.execute("SELECT email FROM users WHERE id=?", (user_id,)).fetchone()["email"]


def lookup_setup(token):
    row = conn().execute(
        "SELECT t.id AS token_id, t.expires_at, t.used_at, u.id AS user_id, u.username, u.display_name, u.is_active, u.provider "
        "FROM password_setup_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash=?",
        (hashlib.sha256(token.encode()).hexdigest(),)).fetchone()
    if (row is None or row["used_at"] or not row["is_active"] or row["expires_at"] <= now()
            or row["provider"] not in ("local", "log")):
        return None
    return row


@app.post("/api/admin/users")
def admin_add_user():
    admin_required()
    session_required()  # returns a setup link (a sign-in) and can create an administrator: never by API key
    body = request.get_json(silent=True) or {}
    username = (body.get("username") or "").strip()
    display_name = (body.get("display_name") or "").strip() or None
    email = clean_email(body.get("email"))
    if len(username) > 40 or any(c.isspace() for c in username):
        return jsonify(error="username must be 1–40 characters with no spaces"), 400
    if display_name and len(display_name) > 80:
        return jsonify(error="display name must be at most 80 characters"), 400
    if email is None:
        return jsonify(error="enter a valid email address"), 400
    if not email:
        return jsonify(error=EMAIL_REQUIRED), 400
    con = conn()
    default_project_id = parse_project_id(body.get("default_project_id"))
    if default_project_id is False:
        return jsonify(error="no such project"), 400
    if default_project_id is not None and not live_project(con, default_project_id):
        return jsonify(error="no such project"), 404
    if con.execute("SELECT 1 FROM users WHERE email=? COLLATE NOCASE", (email,)).fetchone():
        return jsonify(error="that email address is already used"), 409
    if not username:  # optional: the part of the email before @, numbered when taken (as for a first SSO login)
        username = unique_username(con, email.split("@")[0][:40].lower() or "user")
    try:
        cur = con.execute(
            "INSERT INTO users (username, display_name, email, password_hash, is_admin, created_at, default_project_id)"
            " VALUES (?,?,?,?,?,?,?)",
            (username, display_name, email or None, None, int(bool(body.get("is_admin"))), now(), default_project_id))
        token, expires_at = issue_setup_token(con, cur.lastrowid)
        if body.get("is_admin"):
            notify_new_admin(con, cur.lastrowid, g.user)
        mailed = mail_setup_link(con, cur.lastrowid, setup_url(token), expires_at, True) if body.get("send_email") else None
        con.commit()
    except sqlite3.IntegrityError:
        return jsonify(error="that username already exists"), 409
    return jsonify(id=cur.lastrowid, username=username, setup_url=setup_url(token), expires_at=expires_at,
                   mailed_to=mailed)


@app.delete("/api/admin/users/<int:user_id>/password")
def admin_remove_password(user_id):
    admin_required()
    session_required()
    con = conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT id, provider, is_admin FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None:
            return jsonify(error="no such user"), 404
        if row["provider"] != "local":
            return jsonify(error="This account does not use local password sign-in."), 400
        if row["is_admin"] and not con.execute(
                "SELECT 1 FROM users WHERE id!=? AND is_admin=1 AND is_active=1"
                " AND (subject IS NOT NULL OR password_hash IS NOT NULL) LIMIT 1",  # SSO linked or a password
                (user_id,)).fetchone():
            return jsonify(error="Cannot remove the last administrator's login method."), 400
        con.execute("UPDATE users SET password_hash=NULL WHERE id=?", (user_id,))
        con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL",
                    (now(), user_id))
    return jsonify(ok=True)


@app.delete("/api/admin/users/<int:user_id>/sso")
def admin_remove_sso(user_id):
    """Remove the TU Delft sign-in: the account keeps everything else and becomes a local account (name and email
    editable again; Set password gives it a normal login). Its saved TU Delft data goes too."""
    admin_required()
    session_required()
    con = conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None:
            return jsonify(error="no such user"), 404
        if not row["subject"]:
            return jsonify(error="This account has no TU Delft sign-in."), 400
        if row["is_admin"] and not con.execute(
                "SELECT 1 FROM users WHERE id!=? AND is_admin=1 AND is_active=1"
                " AND (subject IS NOT NULL OR password_hash IS NOT NULL) LIMIT 1",  # SSO linked or a password
                (user_id,)).fetchone():
            return jsonify(error="Cannot remove the last administrator's login method."), 400
        con.execute("UPDATE users SET subject=NULL, provider='local', saml_attributes=NULL, saml_attributes_at=NULL"
                    " WHERE id=?", (user_id,))
        qualifications.audit(con, user_id, g.user["id"], "sso_removed", {})
    return jsonify(ok=True)


@app.post("/api/admin/users/<int:user_id>/setup-link")
def admin_new_setup_link(user_id):
    admin_required()
    session_required()  # the link resets the account's password: never by API key
    con = conn()
    row = con.execute("SELECT id, is_active, is_external, provider FROM users WHERE id=?", (user_id,)).fetchone()
    if row is None or not row["is_active"]:
        return jsonify(error="no such user"), 404
    if row["is_external"]:
        return jsonify(error="External people cannot sign in."), 403
    if row["provider"] not in ("local", "log"):
        return jsonify(error="Passwords for this account are managed by its identity provider."), 403
    token, expires_at = issue_setup_token(con, user_id)
    send = (request.get_json(silent=True) or {}).get("send_email")
    mailed = mail_setup_link(con, user_id, setup_url(token), expires_at, False) if send else None
    con.commit()
    return jsonify(setup_url=setup_url(token), expires_at=expires_at, mailed_to=mailed)


@app.put("/api/admin/users/<int:user_id>/username")
@app.put("/api/admin/users/<int:user_id>/profile")
def admin_rename_user(user_id):
    admin_required()
    session_required()
    body = request.get_json(silent=True)
    profile = request.path.endswith("/profile")
    fields = {"username", "display_name", "email", "default_project_id"} if profile else {"username"}
    if not isinstance(body, dict) or set(body) != fields:
        return jsonify(error="send username, display_name, email and default_project_id" if profile else "send only a username"), 400
    display_name = None
    if profile:
        display_name = body["display_name"]
        if not isinstance(display_name, str):
            return jsonify(error="display name must be at most 80 characters without control characters"), 400
        display_name = display_name.strip()
        if len(display_name) > 80 or any(ord(c) < 32 or ord(c) == 127 for c in display_name):
            return jsonify(error="display name must be at most 80 characters without control characters"), 400
        display_name = display_name or None
    username = body["username"]
    if not isinstance(username, str):
        return jsonify(error="username must be 1-40 characters with no spaces"), 400
    username = username.strip()
    if not username or len(username) > 40 or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in username):
        return jsonify(error="username must be 1-40 characters with no spaces or control characters"), 400
    con = conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        user = con.execute("SELECT username,display_name,default_project_id,email,subject,saml_attributes_at FROM users WHERE id=?",
                           (user_id,)).fetchone()
        if user is None:
            return jsonify(error="no such user"), 404
        if profile:
            email = clean_email(body["email"])
            if email is None:
                return jsonify(error="enter a valid email address"), 400
            if not email and user["email"]:
                return jsonify(error=EMAIL_REQUIRED), 400
            if sso_email_locked(user, email):
                return jsonify(error=SSO_EMAIL_LOCKED), 400
            if email and con.execute("SELECT 1 FROM users WHERE email=? COLLATE NOCASE AND id!=?",
                                     (email, user_id)).fetchone():
                return jsonify(error="that email address is already used"), 409
            project_id = parse_project_id(body["default_project_id"])
            if project_id is False:
                return jsonify(error="no such project"), 400
            if project_id is not None and not live_project(con, project_id):
                return jsonify(error="no such project"), 404
        if con.execute("SELECT 1 FROM users WHERE username=? AND id!=?", (username, user_id)).fetchone():
            return jsonify(error="that username already exists"), 409
        if profile and sso_synced(user) and display_name != user["display_name"]:
            return jsonify(error="The display name comes from TU Delft (it follows their name at every sign-in)."), 400
        old_display = user["display_name"] if profile and display_name != user["display_name"] else None
        if old_display and any(
                r["display_name"].strip().casefold() == old_display.strip().casefold()
                for r in con.execute("SELECT display_name FROM users WHERE id!=? AND display_name IS NOT NULL",
                                     (user_id,))):
            old_display = None
        for name in filter(None, (display_name, old_display)):
            alias = con.execute("SELECT user_id FROM user_aliases WHERE alias=?", (name,)).fetchone()
            if alias and alias["user_id"] != user_id:
                return jsonify(error="a display name conflicts with another person's log alias; resolve the alias first"), 409
        if username != user["username"]:
            con.execute("UPDATE users SET username=? WHERE id=?", (username, user_id))
        if profile:
            if old_display and not con.execute("SELECT 1 FROM user_aliases WHERE alias=?", (old_display,)).fetchone():
                con.execute("INSERT INTO user_aliases(user_id,alias) VALUES (?,?)", (user_id, old_display))
            con.execute("UPDATE users SET display_name=? WHERE id=?", (display_name, user_id))
            con.execute("UPDATE users SET email=?, default_project_id=? WHERE id=?",
                        (email or None, project_id, user_id))
            # Open flights get a project from their crew's names and default project: only redo that when one changed.
            if (display_name != user["display_name"] or username != user["username"]
                    or project_id != user["default_project_id"]):
                assign_open_flights(con)
    return jsonify(ok=True)


@app.put("/api/admin/users/<int:user_id>")
def admin_update_user(user_id):
    admin_required()
    session_required()  # changes the email address that setup links and SSO matching use
    body = request.get_json(silent=True) or {}
    con = conn()
    user = con.execute("SELECT email, subject, saml_attributes_at, provider FROM users WHERE id=?", (user_id,)).fetchone()
    if user is None:
        return jsonify(error="no such user"), 404
    if "password_until" in body:  # end date of the password sign-in; TU Delft SSO is not affected
        until = body["password_until"] or None
        try:
            if until is not None and datetime.strptime(until, "%Y-%m-%d").strftime("%Y-%m-%d") != until:
                raise ValueError
        except (TypeError, ValueError):
            return jsonify(error="enter a date (YYYY-MM-DD) or leave it empty"), 400
        if user["provider"] == "saml" and until:
            return jsonify(error="Passwords for this account are managed by its identity provider."), 400
        # the date will end the only way in of the last administrator: refuse, as for Remove password
        if until and not user["subject"] and con.execute(
                "SELECT is_admin FROM users WHERE id=?", (user_id,)).fetchone()[0] and not con.execute(
                "SELECT 1 FROM users WHERE id!=? AND is_admin=1 AND is_active=1 AND (subject IS NOT NULL"
                " OR (password_hash IS NOT NULL AND (password_until IS NULL OR password_until>=?))) LIMIT 1",
                (user_id, now()[:10])).fetchone():
            return jsonify(error="Cannot end the last administrator's login method."), 400
        con.execute("UPDATE users SET password_until=? WHERE id=?", (until, user_id))
    if "email" in body:
        email = clean_email(body.get("email"))
        if email is None:
            return jsonify(error="enter a valid email address"), 400
        if sso_email_locked(user, email):
            return jsonify(error=SSO_EMAIL_LOCKED), 400
        if not email and user["email"]:
            return jsonify(error=EMAIL_REQUIRED), 400
        if con.execute("SELECT 1 FROM users WHERE email=? COLLATE NOCASE AND id!=?", (email, user_id)).fetchone():
            return jsonify(error="that email address is already used"), 409
        con.execute("UPDATE users SET email=? WHERE id=?", (email or None, user_id))
    if "default_project_id" in body:
        project_id = parse_project_id(body.get("default_project_id"))
        if project_id is False:
            return jsonify(error="no such project"), 400
        if project_id is not None and not live_project(con, project_id):
            return jsonify(error="no such project"), 404
        before = con.execute("SELECT default_project_id FROM users WHERE id=?", (user_id,)).fetchone()[0]
        con.execute("UPDATE users SET default_project_id=? WHERE id=?", (project_id, user_id))
        if project_id != before:
            assign_open_flights(con)
    if not {"email", "default_project_id", "password_until"} & set(body):
        return jsonify(error="nothing to update"), 400
    con.commit()
    return jsonify(ok=True)


@app.get("/setup/<token>")
def setup_page(token):
    return send_from_directory(PAGES_DIR, "setup.html")


@app.get("/api/setup/<token>")
def setup_info(token):
    row = lookup_setup(token)
    if row is None:
        return jsonify(error="This link is no longer valid. Ask an admin for a new one."), 400
    return jsonify(username=row["username"], display_name=row["display_name"] or row["username"])


@app.post("/api/setup/<token>")
def setup_password(token):
    row = lookup_setup(token)
    if row is None:
        return jsonify(error="This link is no longer valid. Ask an admin for a new one."), 400
    password = (request.get_json(silent=True) or {}).get("password") or ""
    if not isinstance(password, str) or not 10 <= len(password) <= 1024:
        return jsonify(error="password must be 10–1024 characters"), 400
    con = conn()
    con.execute(
        "UPDATE users SET password_hash=?, provider=CASE WHEN provider='log' THEN 'local' ELSE provider END WHERE id=?",
        (generate_password_hash(password), row["user_id"]))
    con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL", (now(), row["user_id"]))
    con.commit()
    return jsonify(ok=True, username=row["username"])


@app.delete("/api/admin/users/<int:user_id>")
def admin_delete_user(user_id):
    admin_required()
    if user_id == g.user["id"]:
        return jsonify(error="you cannot remove your own account"), 400
    con = conn()
    if con.execute("SELECT 1 FROM flight_records WHERE pic_user_id=? OR pac_user_id=? OR gcs_user_id=?",
                   (user_id, user_id, user_id)).fetchone():
        return jsonify(error="This person has historical records. Reassign or remove those records first."), 409
    row = con.execute("SELECT id, is_admin FROM users WHERE id=?", (user_id,)).fetchone()
    if row is None:
        return jsonify(error="no such user"), 404
    if row["is_admin"] and con.execute("SELECT COUNT(*) AS n FROM users WHERE is_admin=1 AND is_active=1 AND id!=?",
                                       (user_id,)).fetchone()["n"] < 1:
        return jsonify(error="the last admin account cannot be removed"), 400
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        if con.execute("SELECT 1 FROM qualification_submissions WHERE user_id=?", (user_id,)).fetchone():
            return jsonify(error="Remove this user's private qualification records and evidence before deleting the account."), 409
        for role in ROLES:
            con.execute(f"UPDATE flights SET {role}_user_id=NULL WHERE {role}_user_id=?", (user_id,))
        con.execute("DELETE FROM users WHERE id=?", (user_id,))
    return jsonify(ok=True)


# Merging accounts and moving a TU Delft sign-in (admins, People page Account tab). A merge moves everything of
# one account to another and removes the first; its names become aliases. Both are recorded in the audit log.
PROJECT_ROLE_RANK = {"view": 0, "add": 1, "edit": 2, "full": 3, "manager": 4}


def user_reference_columns(con):
    """Every (table, column) holding a users.id: the declared foreign keys plus the flight crew overrides."""
    out = [("flights", f"{role}_user_id") for role in ROLES]
    for (table,) in con.execute("SELECT name FROM sqlite_master WHERE type='table'"):
        out += [(table, r[3]) for r in con.execute(f"PRAGMA foreign_key_list({table})") if r[2] == "users"]
    return out


def account_merge_plan(con, source_id, target_id):
    """What merging source into target does, or an error message (nothing is changed)."""
    if source_id == target_id:
        return None, "Pick another account."
    src = con.execute("SELECT * FROM users WHERE id=?", (source_id,)).fetchone()
    dst = con.execute("SELECT * FROM users WHERE id=?", (target_id,)).fetchone()
    if src is None or dst is None:
        return None, "no such user"
    if source_id == g.user["id"]:
        return None, "Your own account cannot be merged away; merge the other account into yours."
    if bool(src["is_external"]) != bool(dst["is_external"]):
        return None, "An external person can only be merged with another external person."
    if src["subject"] and dst["subject"] and src["subject"] != dst["subject"]:
        return None, "Both accounts have a different TU Delft sign-in; move one of them first."
    if src["is_admin"] and not dst["is_admin"] and con.execute(
            "SELECT COUNT(*) FROM users WHERE is_admin=1 AND is_active=1 AND id!=?", (source_id,)).fetchone()[0] < 1:
        return None, "This is the last administrator; make the kept account an administrator first."
    count = lambda sql, *args: con.execute(sql, args).fetchone()[0]  # noqa: E731
    crew = {role: count(f"SELECT COUNT(*) FROM flights WHERE {role}_user_id=?", source_id) for role in ROLES}
    papers = count("SELECT COUNT(*) FROM flight_records WHERE ? IN (pic_user_id, pac_user_id, gcs_user_id)", source_id)
    uploads = count("SELECT COUNT(*) FROM logs WHERE uploaded_by=?", source_id) + count(
        "SELECT COUNT(*) FROM log_uploaders WHERE user_id=?", source_id)
    projects = [dict(r) for r in con.execute(
        "SELECT p.name, m.role, t.role AS kept_role FROM project_members m JOIN projects p ON p.id=m.project_id"
        " LEFT JOIN project_members t ON t.project_id=m.project_id AND t.user_id=? WHERE m.user_id=?"
        " ORDER BY p.name", (target_id, source_id))]
    known = {(dst["username"] or "").casefold(), (dst["display_name"] or "").casefold()}
    aliases = [r[0] for r in con.execute("SELECT alias FROM user_aliases WHERE user_id=? ORDER BY alias", (source_id,))]
    for name in (src["display_name"], src["username"]):
        if name and name.casefold() not in known | {a.casefold() for a in aliases} and not con.execute(
                "SELECT 1 FROM user_aliases WHERE alias=? COLLATE NOCASE", (name,)).fetchone():
            aliases.append(name)
    password = bool(dst["password_hash"] or src["password_hash"])
    subject = dst["subject"] or src["subject"]
    sign_in = " and ".join(x for x, on in (("password", password), ("TU Delft", subject)) if on) or "none yet"
    return dict(
        source=dict(id=src["id"], name=src["display_name"] or src["username"]),
        target=dict(id=dst["id"], name=dst["display_name"] or dst["username"]),
        crew=crew, paper_records=papers, uploads=uploads, projects=projects,
        qualifications=count("SELECT COUNT(*) FROM qualification_submissions WHERE user_id=?", source_id),
        api_keys=count("SELECT COUNT(*) FROM api_keys WHERE user_id=?", source_id),
        aliases=aliases, sign_in=sign_in, source_admin=bool(src["is_admin"]), target_admin=bool(dst["is_admin"]),
        _src=src, _dst=dst), None


def merge_accounts(con, plan):
    """Move every reference from the source account to the target, then remove the source (caller commits)."""
    src, dst = plan["_src"], plan["_dst"]
    source_id, target_id = src["id"], dst["id"]
    for project_id, role in con.execute("SELECT project_id, role FROM project_members WHERE user_id=?",
                                        (source_id,)).fetchall():
        kept = con.execute("SELECT role FROM project_members WHERE project_id=? AND user_id=?",
                           (project_id, target_id)).fetchone()
        if kept is None:
            con.execute("UPDATE project_members SET user_id=? WHERE project_id=? AND user_id=?",
                        (target_id, project_id, source_id))
        else:
            best = max(role, kept[0], key=lambda r: PROJECT_ROLE_RANK.get(r, -1))
            con.execute("UPDATE project_members SET role=? WHERE project_id=? AND user_id=?", (best, project_id, target_id))
    for status, loser in (("approved", "superseded"), ("pending", "withdrawn")):  # one per type and status
        for type_id, mine, theirs in con.execute(
                "SELECT s.type_id, s.id, t.id FROM qualification_submissions s JOIN qualification_submissions t"
                " ON t.type_id=s.type_id AND t.user_id=? AND t.status=s.status WHERE s.user_id=? AND s.status=?",
                (target_id, source_id, status)).fetchall():
            rows = {r["id"]: r for r in con.execute(
                "SELECT id, valid_until FROM qualification_submissions WHERE id IN (?,?)", (mine, theirs))}
            longest = lambda i: rows[i]["valid_until"] or "9999-12-31"  # noqa: E731
            drop = mine if status == "pending" or longest(mine) <= longest(theirs) else theirs
            con.execute("UPDATE qualification_submissions SET status=? WHERE id=?", (loser, drop))
    con.execute("UPDATE OR IGNORE log_uploaders SET user_id=? WHERE user_id=?", (target_id, source_id))
    for table in ("log_uploaders", "password_setup_tokens", "bulk_reservations", "project_members"):
        con.execute(f"DELETE FROM {table} WHERE user_id=?", (source_id,))
    # one person profile per person: the kept account's profile wins, the other one is only moved when it has none
    con.execute("DELETE FROM user_profiles WHERE user_id=? AND EXISTS (SELECT 1 FROM user_profiles WHERE user_id=?)",
                (source_id, target_id))
    # the welcome message counts as seen when either account saw it
    con.execute("UPDATE welcome_seen SET version=MAX(version, (SELECT version FROM welcome_seen WHERE user_id=?))"
                " WHERE user_id=? AND EXISTS (SELECT 1 FROM welcome_seen WHERE user_id=?)", (source_id, target_id, source_id))
    con.execute("DELETE FROM welcome_seen WHERE user_id=? AND EXISTS (SELECT 1 FROM welcome_seen WHERE user_id=?)",
                (source_id, target_id))
    # notices dismissed by either account stay dismissed (the newest version of the two)
    con.execute("UPDATE notice_dismissals SET version=MAX(version, (SELECT d.version FROM notice_dismissals d"
                " WHERE d.user_id=? AND d.notice_id=notice_dismissals.notice_id)) WHERE user_id=? AND notice_id IN"
                " (SELECT notice_id FROM notice_dismissals WHERE user_id=?)", (source_id, target_id, source_id))
    con.execute("DELETE FROM notice_dismissals WHERE user_id=? AND notice_id IN"
                " (SELECT notice_id FROM notice_dismissals WHERE user_id=?)", (source_id, target_id))
    for table, column in user_reference_columns(con):
        con.execute(f"UPDATE {table} SET {column}=? WHERE {column}=?", (target_id, source_id))
    # supervisors after the move: nobody supervises themselves, and each supervisor is listed once
    con.execute("DELETE FROM user_supervisors WHERE user_id=supervisor_id")
    con.execute("DELETE FROM user_supervisors WHERE id NOT IN (SELECT MIN(id) FROM user_supervisors"
                " GROUP BY user_id, supervisor_id, external_name)")
    con.execute("DELETE FROM log_uploaders WHERE user_id=? AND log_id IN (SELECT id FROM logs WHERE uploaded_by=?)",
                (target_id, target_id))
    for alias in plan["aliases"]:
        con.execute("INSERT OR IGNORE INTO user_aliases (user_id, alias) VALUES (?,?)", (target_id, alias))
    password = dst["password_hash"] or src["password_hash"]
    subject = dst["subject"] or src["subject"]
    sso_from = dst if dst["subject"] else src  # the attributes belong to the TU Delft sign-in that is kept
    con.execute("UPDATE users SET subject=NULL WHERE id=?", (source_id,))  # (provider, subject) is unique
    con.execute("UPDATE users SET saml_attributes=?, saml_attributes_at=? WHERE id=?",
                (sso_from["saml_attributes"], sso_from["saml_attributes_at"], target_id))
    con.execute(
        "UPDATE users SET password_hash=?, subject=?, provider=?, email=COALESCE(email, ?),"
        " display_name=COALESCE(display_name, ?), default_project_id=COALESCE(default_project_id, ?),"
        " operator_id=COALESCE(operator_id, ?) WHERE id=?",
        (password, subject, "local" if password or not subject else "saml", src["email"], src["display_name"],
         src["default_project_id"], src["operator_id"], target_id))
    con.execute("DELETE FROM users WHERE id=?", (source_id,))
    assign_open_flights(con)
    qualifications.audit(con, target_id, g.user["id"], "account_merged", {
        "merged_user": plan["source"], "crew": plan["crew"], "paper_records": plan["paper_records"],
        "uploads": plan["uploads"], "qualifications": plan["qualifications"], "aliases": plan["aliases"]})


def public_plan(plan):
    return {k: v for k, v in plan.items() if not k.startswith("_")}


@app.get("/api/admin/users/<int:user_id>/merge")
def admin_merge_preview(user_id):
    admin_required()
    session_required()
    plan, error = account_merge_plan(conn(), user_id, request.args.get("into", type=int))
    return (jsonify(error=error), 400) if error else jsonify(public_plan(plan))


@app.post("/api/admin/users/<int:user_id>/merge")
def admin_merge_users(user_id):
    """Merge this account into ``into``; the request repeats what the preview showed."""
    admin_required()
    session_required()
    target_id = (request.get_json(silent=True) or {}).get("into")
    con = conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        plan, error = account_merge_plan(con, user_id, target_id)
        if error:
            return jsonify(error=error), 400
        merge_accounts(con, plan)
    return jsonify(ok=True, user_id=target_id)


@app.post("/api/admin/users/<int:user_id>/sso-move")
def admin_move_sso(user_id):
    """Move a wrongly matched TU Delft sign-in to another account (``to``) or to a new one (``to``: null with
    ``username`` and optional ``display_name``); ``clear_email`` / ``clear_display_name`` move those details too."""
    admin_required()
    session_required()
    body = request.get_json(silent=True) or {}
    con = conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        src = con.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if src is None:
            return jsonify(error="no such user"), 404
        if not src["subject"]:
            return jsonify(error="This account has no TU Delft sign-in."), 400
        email = src["email"] if body.get("clear_email") else None
        name = src["display_name"] if body.get("clear_display_name") else None
        if body.get("to") is None:
            username = (body.get("username") or "").strip()
            if not re.fullmatch(r"[A-Za-z0-9._-]{1,40}", username):
                return jsonify(error="username must be 1-40 letters, digits, . _ or -"), 400
            if con.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
                return jsonify(error="that username is taken"), 409
            con.execute("UPDATE users SET subject=NULL WHERE id=?", (user_id,))
            target_id = con.execute(
                "INSERT INTO users (username, display_name, email, password_hash, is_admin, provider, subject,"
                " created_at) VALUES (?,?,?,NULL,0,'saml',?,?)",
                (username, (body.get("display_name") or "").strip()[:80] or name, email, src["subject"], now())).lastrowid
        else:
            dst = con.execute("SELECT * FROM users WHERE id=?", (body.get("to"),)).fetchone()
            if dst is None or dst["id"] == user_id:
                return jsonify(error="Pick another account."), 400
            if dst["subject"]:
                return jsonify(error="That account already has a TU Delft sign-in."), 409
            if dst["is_external"] or not dst["is_active"]:
                return jsonify(error="External or disabled accounts cannot sign in."), 400
            target_id = dst["id"]
            con.execute("UPDATE users SET subject=NULL WHERE id=?", (user_id,))
            con.execute("UPDATE users SET subject=?, provider=?, email=COALESCE(email, ?),"
                        " display_name=COALESCE(display_name, ?) WHERE id=?",
                        (src["subject"], "local" if dst["password_hash"] else "saml", email, name, target_id))
        con.execute("UPDATE users SET saml_attributes=?, saml_attributes_at=? WHERE id=?",
                    (src["saml_attributes"], src["saml_attributes_at"], target_id))
        con.execute("UPDATE users SET provider='local', saml_attributes=NULL, saml_attributes_at=NULL,"
                    " email=CASE WHEN ? THEN NULL ELSE email END,"
                    " display_name=CASE WHEN ? THEN NULL ELSE display_name END WHERE id=?",
                    (bool(body.get("clear_email")), bool(body.get("clear_display_name")), user_id))
        qualifications.audit(con, target_id, g.user["id"], "sso_moved", {
            "from_user": dict(id=user_id, name=src["display_name"] or src["username"]),
            "moved_email": bool(email), "moved_display_name": bool(name)})
    return jsonify(ok=True, user_id=target_id)


@app.get("/api/admin/people")
def admin_people():
    """Users with their aliases, plus the names seen in logs that are not linked to any user yet."""
    admin_required()
    con = conn()
    with_logs = people_with_logs(con)
    users = []
    roles = {}  # module admin roles (LOGDB_SCOPES) per person, edited in Edit account
    for r in con.execute("SELECT user_id, scope FROM module_scopes ORDER BY scope"):
        if r["scope"] in MODULES.scopes:
            roles.setdefault(r["user_id"], []).append(r["scope"])
    for u in con.execute("SELECT * FROM users ORDER BY username"):
        prov = u["provider"] or "local"
        users.append(dict(
            id=u["id"], username=u["username"], display_name=u["display_name"], email=u["email"],
            is_admin=bool(u["is_admin"]), is_external=bool(u["is_external"]), has_password=bool(u["password_hash"]),
            password_until=u["password_until"], password_ended=password_ended(u), has_sso=bool(u["subject"]), sso_synced=sso_synced(u),
            is_active=bool(u["is_active"]), last_login=u["last_login"],
            provider=prov, pending=prov == "log", has_logs=u["id"] in with_logs,
            default_project_id=u["default_project_id"], operator_id=u["operator_id"],
            module_roles=roles.get(u["id"], []),
            aliases=[r["alias"] for r in con.execute(
                "SELECT alias FROM user_aliases WHERE user_id=? ORDER BY alias", (u["id"],))],
            qualifications=qualifications.qualifications_payload(con, g.user, u["id"])))
    resolve = person_resolver(con)
    unlinked = {}
    for a in con.execute("SELECT a.pic, a.pac, a.gcs FROM aircraft a JOIN logs l ON l.id = a.log_id"):
        for role in ROLES:
            name = (a[role] or "").strip()
            if name and resolve(role, name, None) is None:
                e = unlinked.setdefault(name.casefold(), {"name": name, "count": 0})
                e["count"] += 1
    projects = [dict(id=p["id"], name=p["name"]) for p in con.execute("SELECT id, name FROM projects ORDER BY name")]
    return jsonify(users=users, unlinked=sorted(unlinked.values(), key=lambda e: -e["count"]),
                   projects=projects, operators=operators.catalog(con),
                   module_roles=[dict(scope=k, module=v) for k, v in sorted(MODULES.scopes.items())])


def notify_new_admin(con, user_id, actor):
    """Security notice when an account becomes an administrator (mail.notify_security; cannot be turned off)."""
    u = con.execute("SELECT username, display_name, email FROM users WHERE id=?", (user_id,)).fetchone()
    who = (actor["display_name"] or actor["username"]) + f" ({actor['username']})" if actor else "the command line on the server"
    name = u["display_name"] or u["username"]
    mail.notify_security(con, f"Security notice: {name} is now an administrator",
                         f"{name} (username {u['username']}, email {u['email'] or '-'}) became an administrator of"
                         f" {branding.site_name()}.\nBy: {who}\nAt: {now()}\n\nIf this was not intended, remove the rights"
                         " on the People page and check the account's API keys.", f"/people/{user_id}", skip=user_id)


@app.put("/api/admin/users/<int:user_id>/admin")
def admin_set_admin(user_id):
    admin_required()
    session_required()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or type(body.get("is_admin")) is not bool:
        return jsonify(error="send is_admin as true or false"), 400
    enabled = body["is_admin"]
    if user_id == g.user["id"] and not enabled:
        return jsonify(error="Ask another administrator to remove your admin rights."), 400
    con = conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        user = con.execute("SELECT is_admin,is_active,is_external FROM users WHERE id=?", (user_id,)).fetchone()
        if user is None:
            return jsonify(error="no such user"), 404
        if enabled and (user["is_external"] or not user["is_active"]):
            return jsonify(error="Only active, non-external accounts can be administrators."), 400
        if not enabled and user["is_admin"] and not con.execute(
                "SELECT 1 FROM users WHERE id!=? AND is_admin=1 AND is_active=1 AND is_external=0 LIMIT 1",
                (user_id,)).fetchone():
            return jsonify(error="the last active administrator cannot be removed"), 400
        con.execute("UPDATE users SET is_admin=? WHERE id=?", (int(enabled), user_id))
        if enabled and not user["is_admin"]:
            notify_new_admin(con, user_id, g.user)
    return jsonify(ok=True)


@app.get("/api/admin/users/<int:user_id>/sso")
def admin_user_sso(user_id):
    """Everything TU Delft sent at the person's last SSO sign-in (administrators only; see login_saml_identity)."""
    admin_required()
    row = conn().execute("SELECT saml_attributes, saml_attributes_at FROM users WHERE id=?", (user_id,)).fetchone()
    if row is None:
        return jsonify(error="no such user"), 404
    return jsonify(attributes=json.loads(row["saml_attributes"]) if row["saml_attributes"] else None,
                   received_at=row["saml_attributes_at"])


@app.get("/api/admin/users/<int:user_id>/keys")
def admin_user_keys(user_id):
    admin_required()
    session_required()
    con = conn()
    if not con.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
        return jsonify(error="no such user"), 404
    rows = con.execute("SELECT id,name,prefix,created_at,last_used_at,read_only,expires_at,scopes FROM api_keys"
                       " WHERE user_id=? ORDER BY id DESC", (user_id,))
    return jsonify([key_json(row) for row in rows])


@app.put("/api/admin/users/<int:user_id>/keys/<int:key_id>")
def admin_narrow_user_key(user_id, key_id):
    """An administrator narrows someone's key, e.g. an old full key."""
    admin_required()
    session_required()
    con = conn()
    target = con.execute("SELECT is_admin FROM users WHERE id=?", (user_id,)).fetchone()
    if target is None:
        return jsonify(error="no such user"), 404
    return set_key_scopes(con, key_id, user_id, request.get_json(silent=True) or {}, bool(target["is_admin"]))


@app.delete("/api/admin/users/<int:user_id>/keys/<int:key_id>")
def admin_revoke_user_key(user_id, key_id):
    admin_required()
    session_required()
    con = conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        cur = con.execute("DELETE FROM api_keys WHERE id=? AND user_id=?", (key_id, user_id))
        if cur.rowcount == 0:
            return jsonify(error="no such key for this user"), 404
    return jsonify(ok=True)


@app.post("/api/admin/aliases")
def admin_add_alias():
    admin_required()
    body = request.get_json(silent=True) or {}
    alias = (body.get("alias") or "").strip()
    if not alias or len(alias) > 80:
        return jsonify(error="alias must be 1-80 characters"), 400
    con = conn()
    if not con.execute("SELECT 1 FROM users WHERE id=?", (body.get("user_id"),)).fetchone():
        return jsonify(error="no such user"), 404
    try:
        con.execute("INSERT INTO user_aliases (user_id, alias) VALUES (?,?)", (body["user_id"], alias))
        assign_open_flights(con)
        con.commit()
    except sqlite3.IntegrityError:
        return jsonify(error="alias is already linked to a user"), 409
    return jsonify(ok=True)


@app.post("/api/admin/people/external")
def admin_add_external():
    """Explicitly add an unlinked crew name as an external person: crew of another operator, without sign-in."""
    admin_required()
    session_required()
    body = request.get_json(silent=True) or {}
    name = body.get("name")
    name = name.strip() if isinstance(name, str) else ""
    if not name or len(name) > 80 or any(ord(c) < 32 or ord(c) == 127 for c in name):
        return jsonify(error="name must be 1-80 characters without control characters"), 400
    con = conn()
    operator_id = operators.parse_id(con, body.get("operator_id"))  # optional: the operator they fly for
    if operator_id is False:
        return jsonify(error="no such operator"), 400
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        names = qualifications.crew_keys(con)
        if name.casefold() in names:
            return jsonify(error="this name already matches a person" if names[name.casefold()]
                           else "this name matches more than one person; link it instead"), 409
        cur = con.execute(
            "INSERT INTO users (username, display_name, password_hash, is_external, operator_id, created_at)"
            " VALUES (?,?,NULL,1,?,?)",
            (unique_username(con, "".join(name.split())[:40] or "external"), name, operator_id, now()))
        assign_open_flights(con)
    return jsonify(id=cur.lastrowid), 201


@app.put("/api/admin/users/<int:user_id>/operator")
def admin_set_user_operator(user_id):
    """The operator a person flies for (external crew): their flights default to it (operators.py)."""
    admin_required()
    session_required()
    con = conn()
    if not con.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
        return jsonify(error="no such user"), 404
    operator_id = operators.parse_id(con, (request.get_json(silent=True) or {}).get("operator_id"))
    if operator_id is False:
        return jsonify(error="no such operator"), 400
    con.execute("UPDATE users SET operator_id=? WHERE id=?", (operator_id, user_id))
    con.commit()
    return jsonify(ok=True)


@app.put("/api/admin/users/<int:user_id>/external")
def admin_set_external(user_id):
    """Mark a person as external (no sign-in, no project access) or as a MAVLab person again."""
    admin_required()
    session_required()
    external = (request.get_json(silent=True) or {}).get("is_external")
    if not isinstance(external, bool):
        return jsonify(error="send is_external as true or false"), 400
    if user_id == g.user["id"]:
        return jsonify(error="you cannot mark your own account as external"), 400
    con = conn()
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT is_admin FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None:
            return jsonify(error="no such user"), 404
        if external and row["is_admin"]:
            return jsonify(error="administrators cannot be external"), 400
        con.execute("UPDATE users SET is_external=? WHERE id=?", (int(external), user_id))
        if external:
            con.execute("DELETE FROM project_members WHERE user_id=?", (user_id,))
            con.execute("UPDATE password_setup_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL",
                        (now(), user_id))
    return jsonify(ok=True)


@app.delete("/api/admin/aliases")
def admin_delete_alias():
    admin_required()
    alias = ((request.get_json(silent=True) or {}).get("alias") or "").strip()
    con = conn()
    con.execute("DELETE FROM user_aliases WHERE alias=?", (alias,))
    con.commit()
    return jsonify(ok=True)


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


def outdated_sql():
    """Match logs whose stored parser version is not the one that would parse them today."""
    return ("((COALESCE(parser_name,'') = ? AND COALESCE(parser_version,'') != ?)"
            " OR (COALESCE(parser_name,'') = ? AND COALESCE(parser_version,'') != ?)"
            " OR (COALESCE(parser_name,'') != ? AND COALESCE(parser_name,'') != ?"
            " AND COALESCE(parser_version,'') != ?))",
            (mav_parse.PARSER_NAME, mav_parse.PARSER_VERSION,
             mav_parse.BLACKBOX_PARSER_NAME, mav_parse.BLACKBOX_PARSER_VERSION,
             mav_parse.PARSER_NAME, mav_parse.BLACKBOX_PARSER_NAME, current_version() or ""))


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
    out = dt + timedelta(days=days)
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


def can_upload(con, project_id):
    if not con.execute("SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
        return False
    return role_on(con, project_id) in ADD_ROLES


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


def log_kept_until(con, log_id):
    """The last day a log must be kept (retention.py): RETENTION_YEARS after its latest real flight (not a ground run
    or a simulation) as dated in the logbook, or after the upload when the file clock has no calendar date. None when
    it has no real flight or the rule is off."""
    years = env_int("RETENTION_YEARS")
    log = con.execute("SELECT start_utc, date_override, uploaded_at FROM logs WHERE id=?", (log_id,)).fetchone()
    if years <= 0 or log is None:
        return None
    days = clock_shift_days(log["start_utc"], log["date_override"])
    latest = None
    for f in con.execute("SELECT f.takeoff_utc, a.simulation FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
                         " WHERE a.log_id=? AND COALESCE(f.verdict_override, f.verdict, 'flight') != 'ground'", (log_id,)):
        if f["simulation"] and (json.loads(f["simulation"]) or {}).get("detected"):
            continue
        takeoff = shift_iso(f["takeoff_utc"], days)
        if takeoff and not clock_implausible(takeoff):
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


@app.get("/logs")
def index():
    return send_from_directory(PAGES_DIR, "index.html")


@app.get("/")
@app.get("/logbook")
def logbook_page():
    return send_from_directory(PAGES_DIR, "logbook.html")


@app.get("/home")
def home_page():
    return send_from_directory(PAGES_DIR, "home.html")


def home_place_choices(con, rows):
    today = datetime.now(timezone.utc).date()
    choices = home.places(con, rows, g.user, today)
    stored = con.execute("SELECT home_place_id FROM users WHERE id=?", (g.user["id"],)).fetchone()[0]
    return choices, stored


@app.get("/api/home")
def home_data():
    """The Home page's read model for the current user; everything comes from what they can already see (the
    logbook rows, visible attachments, their own qualifications, logs and bookings). Trainings and admin queues
    are read by the page from their own endpoints."""
    con = conn()
    today = datetime.now(timezone.utc).date()
    rows = logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"))
    choices, stored = home_place_choices(con, rows)
    where, params = list_clause("l.")
    mine, mine_params = uploader_clause("l.")
    undated = con.execute(
        f"SELECT COUNT(*) FROM logs l WHERE {where} AND {mine} AND l.status='done' AND l.date_override IS NULL"
        " AND (l.start_utc IS NULL OR l.start_utc < ?)", (*params, *mine_params, f"{CLOCK_MIN_YEAR:04d}-01-01")).fetchone()[0]
    failed = con.execute(f"SELECT COUNT(*) FROM logs l WHERE {where} AND {mine} AND l.status='error'",
                         (*params, *mine_params)).fetchone()[0]
    return jsonify(
        user=dict(id=g.user["id"], display_name=g.user["display_name"] or g.user["username"],
                  is_admin=bool(g.user["is_admin"])),
        projects=[r["name"] for r in con.execute(
            "SELECT p.name FROM projects p JOIN project_members m ON m.project_id=p.id WHERE m.user_id=?"
            " ORDER BY p.name COLLATE NOCASE", (g.user["id"],))],
        flying=home.flying(rows, g.user["id"], today),
        all_flying=home.flying(rows, None, today),
        recent=home.recent(rows),
        media=home.media(con, g.user, attachments.visible),
        messages=welcome.home_messages(con, g.user),
        qualifications=home.qualification_alerts(con, g.user["id"], today),
        aircraft=home.my_aircraft(con, rows, g.user["id"]),
        cards=home_cards(con),
        logs=dict(undated=undated, failed=failed),
        review=len(review_queue().get_json()["cases"]),
        **MODULES.extend("home", con, g.user),  # e.g. the agenda's bookings
        places=[dict(id=p["id"], name=p["name"]) for p in choices],
        place_id=home.default_place(choices, stored), place_saved=stored if stored in {p["id"] for p in choices} else None,
        thumbnails=bool(app.config.get("ATTACHMENT_FFMPEG")))


@app.get("/api/home/weather")
def home_weather():
    """Forecast for the next hours at a place the user can pick on the Home page (browser session only: it may
    call the weather service)."""
    session_required()
    con = conn()
    place_id = request.args.get("place", "")
    choices, _ = home_place_choices(con, logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT")))
    if not place_id.isdigit() or int(place_id) not in {p["id"] for p in choices}:
        return jsonify(error="Choose one of your places."), 404
    row = con.execute("SELECT name, shape FROM places WHERE id=?", (int(place_id),)).fetchone()
    try:
        lat, lon = home.place_centre(row["shape"])
        return jsonify(place=row["name"], **weather.forecast(lat, lon))
    except weather.WeatherError as exc:
        return jsonify(error=str(exc)), exc.status
    except (KeyError, IndexError, TypeError, ValueError):
        return jsonify(error="The place has no usable position."), 400


# The cards of the Home page that each user may show, hide and order (Customize); the notices and Needs your attention
# stay at the top for everyone. By default only the original cards are on (Flying, Today, Recent flights, Latest
# media); the others are added with Customize. Flying has an Only mine tick box (flying_mine, default on), kept with
# the cards. Modules add their cards with the home_cards hook (the agenda: Coming up, with coming_mine).
HOME_CARDS = ("flying", "weather", "recent", "media", "qualifications", "training", "aircraft", "documents")
HOME_CARDS_OFF = ("qualifications", "training", "aircraft", "documents")
HOME_OPTIONS = {"flying_mine": True}


def home_card_set():
    """(cards, off by default, Only mine options): the base cards with those of modules after the card they name."""
    cards, off, options = list(HOME_CARDS), list(HOME_CARDS_OFF), dict(HOME_OPTIONS)
    for c in MODULES.collect("home_cards"):
        cards.insert(cards.index(c["after"]) + 1 if c.get("after") in cards else len(cards), c["key"])
        off += [c["key"]] if c.get("off") else []
        options.update(c.get("options") or {})
    return cards, off, options


def home_saved(con):
    raw = con.execute("SELECT home_cards FROM users WHERE id=?", (g.user["id"],)).fetchone()[0]
    try:
        saved = json.loads(raw) if raw else {}
    except ValueError:
        saved = {}
    return saved if isinstance(saved, dict) else {}


def home_cards(con):
    """The user's Home cards: {order, off, saved} and the Only mine choices; the default when none is saved. Cards
    added later are appended, off when they are off by default; cards no longer offered are dropped."""
    saved = home_saved(con)
    cards, default_off, defaults = home_card_set()
    options = {k: bool(saved.get(k, v)) for k, v in defaults.items()}
    if not isinstance(saved.get("order"), list):
        return dict(order=cards, off=default_off, saved=False, **options)
    order = [c for c in saved["order"] if c in cards]
    new = [c for c in cards if c not in order]
    off = [c for c in saved.get("off") or [] if c in cards] + [c for c in new if c in default_off]
    return dict(order=order + new, off=off, saved=True, **options)


@app.put("/api/home/cards")
def set_home_cards():
    """Save the current user's Home cards ({order, off}; {"default": true} goes back to the default cards) and/or an
    Only mine choice ({"flying_mine": bool} or {"coming_mine": bool}); what is not sent is kept."""
    session_required()
    body = request.get_json(silent=True) or {}
    con = conn()
    saved = home_saved(con)
    cards, _, options = home_card_set()
    if body.get("default"):
        saved.pop("order", None)
        saved.pop("off", None)
    elif "order" in body or "off" in body:
        order, off = body.get("order"), body.get("off")
        if not (isinstance(order, list) and isinstance(off, list) and all(c in cards for c in order + off)
                and len(set(order)) == len(order)):
            return jsonify(error="Unknown Home cards."), 400
        saved.update(order=order, off=sorted(set(off)))
    for key in options:
        if key in body:
            if not isinstance(body[key], bool):
                return jsonify(error=f"{key} must be true or false."), 400
            saved[key] = body[key]
    con.execute("UPDATE users SET home_cards=? WHERE id=?", (json.dumps(saved) if saved else None, g.user["id"]))
    con.commit()
    return jsonify(ok=True, cards=home_cards(con))


@app.put("/api/account/home")
def set_home_place():
    """The Home page's weather place for the current user; null goes back to the most-flown place."""
    session_required()
    con = conn()
    value = (request.get_json(silent=True) or {}).get("place_id")
    if value is not None:
        choices, _ = home_place_choices(con, logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT")))
        if type(value) is not int or value not in {p["id"] for p in choices}:
            return jsonify(error="Choose one of your outdoor places."), 400
    con.execute("UPDATE users SET home_place_id=? WHERE id=?", (value, g.user["id"]))
    con.commit()
    return jsonify(ok=True, place_id=value)


@app.get("/stats")
def stats_page():
    return send_from_directory(PAGES_DIR, "stats.html")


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


def merge_sources(flights, decisions=None):
    """Merge the same flight recorded by an onboard SD log and a ground station (GCS) log into one entry.

    Two flights are the same when they belong to the same aircraft and their takeoff-landing intervals overlap
    (with a small slack) and they come from different logs; two recordings of the same type must really overlap
    (_same_type_overlap). Each recording joins its best-matching partner.

    `decisions` maps frozenset({flight_id, flight_id}) to True (a person joined them) or False (split): joins are
    applied first, whatever the timing or names; a split pair never ends up in one group. The onboard log normally provides the flight data; the people and
    goal are taken from the first source that has them (GCS first, as the pre-flight messages are sent over the link).
    """
    # Score every compatible pair of recordings first and join the best-matching pairs first, so a source is not
    # taken by an earlier, worse partner just because that partner took off first.
    decisions = decisions or {}
    joined = {fid for pair, same in decisions.items() if same for fid in pair}
    items, ambiguous, groups = [], [], []
    for f in flights:
        f["log_type"] = _type_of(f)
        start = _ts(f["takeoff_utc"])
        end = _ts(f["landing_utc"]) or (start + (f["duration_s"] or 0) if start is not None else None)
        name = (f["aircraft"] or "").casefold()
        ident = {"name": name, "ac_id": f["ac_id"], "lat": f["takeoff_lat"], "lon": f["takeoff_lon"]}
        # An estimated date, or a takeoff on an unset clock (1980, no date entered), is meaningless for matching.
        if (f.get("date_estimated") or undated_takeoff(f)) and f["flight_id"] not in joined:
            groups.append({**ident, "start": start, "end": end, "logs": {f["log_id"]}, "flights": [f], "spans": []})
        elif f.get("aircraft_ambiguous") and f["drone_id"] is None and f["flight_id"] not in joined:
            ambiguous.append((f, start, end, ident))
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
                    or not _same_aircraft(other_ident, ident)):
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
        first = items[indexes[0]]
        groups.append({**first[3], "start": min(items[m][1] for m in indexes), "end": max(items[m][2] for m in indexes),
                       "logs": {items[m][0]["log_id"] for m in indexes}, "flights": [items[m][0] for m in indexes],
                       "spans": [(items[m][0]["log_type"], items[m][1], items[m][2]) for m in indexes]})

    for f, start, end, ident in ambiguous:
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
        overlapping = [candidate for candidate in candidates if not candidate[1][0]]
        if overlapping:
            candidates = overlapping
        if len(candidates) == 1:
            home = candidates[0][0]
            home["flights"].append(f)
            home["logs"].add(f["log_id"])
            home.setdefault("spans", []).append((f["log_type"], start, end))
        else:
            # Unresolved generic names must not acquire identity through another generic recording.
            groups.append({**ident, "start": start, "end": end, "logs": {f["log_id"]}, "flights": [f],
                           "spans": [(f["log_type"], start, end)] if start is not None else []})

    out = []
    for g in groups:
        # Prefer the longest onboard recording unless GCS has a clearly better, complete track.
        fl = sorted(sorted(g["flights"], key=lambda r: r["takeoff_utc"] or ""),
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
        if not main["landed"] and selected is None:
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


@app.get("/flight/<int:flight_id>")
def flight_page(flight_id):
    return send_from_directory(PAGES_DIR, "flight.html")


@app.get("/api/logbook")
def logbook():
    """Visible telemetry flights and paper records (including daily totals), newest first."""
    hidden = request.args.get("hidden") == "1"
    if hidden:
        session_required()
        if not g.user["is_admin"]:
            abort(403)
    hide_unlinked = env_bool("HIDE_UNLINKED_AIRCRAFT")
    compact, gz = request.args.get("compact") == "1", request.accept_encodings.best_match(("gzip", "identity")) == "gzip"
    key = logbook_key(hidden, hide_unlinked)
    body_key = key and key + ("body", compact, gz)
    body = logbook_cached(body_key)
    if body is not None:  # the finished response: serializing and compressing thousands of rows takes longest
        g.setdefault("server_timing", []).append(("logbook", "response cached", 0.0))
        response = Response(body, mimetype="application/json")
        response.vary.add("Accept-Encoding")
        if gz and body[:2] == b"\x1f\x8b":
            response.headers["Content-Encoding"] = "gzip"
    else:
        rows = logbook_rows(hidden=hidden, hide_unlinked=hide_unlinked)
        if compact:
            rows = [compact_logbook_row(row) for row in rows]
        response = gzip_json(jsonify(rows))
        logbook_store(body_key, response.get_data())
    response.headers["Cache-Control"] = "private, no-store"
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


LOGBOOK_OVERVIEW_KEYS = (
    "record_key", "source_type", "flight_id", "manual_id", "log_id", "flight_count",
    "record_kind", "reference", "takeoff_utc", "landing_utc", "duration_s",
    "distance_m", "from_takeoff_m", "max_from_takeoff_m", "aircraft", "aircraft_uid", "drone_id",
    "project_id", "project_name", "takeoff_place", "takeoff_place_id", "takeoff_lat", "takeoff_lon",
    "landing_place", "landing_place_id", "landing_lat", "landing_lon",
    "pic", "pac", "gcs", "goal", "comment", "verdict", "verdict_auto", "verdict_override", "indoor", "optitrack", "external_positioning", "link_warning",
    "date_ok", "date_override", "date_estimated", "hidden", "can_edit_record", "can_edit_crew",
    "source_selection_reason",
    "can_edit_project", "can_edit_date", "linked_records", "conflicts", "possible_duplicates",
    "operator_id", "operator_name", "operator_registration", "operator_own", "operator_source", "operator_check",
    "category", "category_label", "category_source", "category_check", "authorisation_id", "authorisation_name",
    "preflight", "preflight_by", "preflight_at", "preflight_special", "tags", "tags_hidden",
)


def compact_logbook_row(row):
    """Fields used by the web overview, including full-result CSV and edit operations."""
    out = {key: row[key] for key in LOGBOOK_OVERVIEW_KEYS if key in row}
    simulation = row.get("simulation")
    if "simulation" in row:
        out["simulation"] = {"detected": simulation["detected"]} if simulation is not None else None
    for role in ROLES:
        person = row.get(role + "_user")
        out[role + "_user"] = ({key: person[key] for key in ("id", "display_name", "source") if key in person}
                               if person is not None else None)
    out["sources"] = [{key: source[key] for key in ("flight_id", "log_id", "log_type")}
                      for source in row["sources"]]
    return out


@app.get("/historical/new")
@app.get("/historical/<int:record_id>")
def historical_page(record_id=None):
    return send_from_directory(PAGES_DIR, "historical.html")


@app.get("/api/historical/options")
def historical_options():
    con = conn()
    projects = [dict(r) for r in con.execute("SELECT id,name FROM projects ORDER BY name")
                if historical.can_edit(con, g.user, r["id"])]
    # These are reference catalogs, like the existing crew menus; no flight details are exposed.
    return jsonify(projects=projects,
                   aircraft=[dict(r) for r in con.execute("SELECT id,name,unique_id,status FROM drones ORDER BY name")],
                   people=[dict(r) for r in con.execute(
                       "SELECT id,username,COALESCE(display_name,username) AS name FROM users ORDER BY username")],
                   places=[dict(r) for r in con.execute("SELECT id,name,indoor FROM places ORDER BY name")],
                   operators=operators.catalog(con), authorisations=categories.catalog(con),
                   categories=categories.CATEGORIES)


@app.get("/api/historical/template")
def historical_template():
    admin_required()
    return Response(",".join(historical.COLUMNS) + "\n", mimetype="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="historical-flights.csv"'})


def set_record_tags(con, record_id, body):
    """The tags of a paper record from its form ({"tags": [names]}), when sent (tags.py)."""
    if isinstance(body, dict) and "tags" in body:
        try:
            tags.change(con, "flight_records", record_id, replace=tags.resolve(con, body["tags"], g.user["id"], now()))
        except tags.TagError as exc:
            raise historical.RecordError(str(exc), exc.status) from None


def check_record_choice(con, values, row=None):
    """A paper record's operator or category, when new or changed, must be one the editor and its PIC may choose."""
    choice = {}
    if row is None or values.get("operator_id") != row["operator_id"]:
        choice["operator_id"] = values.get("operator_id")
    if row is None or (values.get("category"), values.get("authorisation_id")) != (row["category"], row["authorisation_id"]):
        choice.update(category=values.get("category"), authorisation_id=values.get("authorisation_id"))
    try:
        choices.check(con, g.user, values.get("pic_user_id"), **choice)
    except choices.ChoiceError as exc:
        raise historical.RecordError(str(exc), exc.status) from None


@app.post("/api/historical")
def create_historical():
    # API keys may add paper records (scripted transcription of old logbooks); changing and deleting
    # them stays browser-only, like key and account management
    con = conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            values = historical.validate(con, g.user, request.get_json(silent=True))
            historical.require_preflight(con, values)
            check_record_choice(con, values)
            record_id = historical.store(con, values, g.user["id"], now())
            set_record_tags(con, record_id, request.get_json(silent=True))
            links.auto_link(con, now())
        return jsonify(id=record_id), 201
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@app.route("/api/historical/<int:record_id>", methods=["GET", "PUT", "DELETE"])
def historical_record(record_id):
    con = conn()
    try:
        row = historical.visible(con, g.user, record_id)
        editable = historical.can_edit(con, g.user, row["project_id"])
        if request.method in ("GET", "HEAD"):
            record = dict(row)
            record["project_name"] = con.execute("SELECT name FROM projects WHERE id=?", (row["project_id"],)).fetchone()["name"]
            names = tags.names(con)
            record["tags"] = sorted((names[i][0] for i in tags.ids_of(row["tags"]) if i in names), key=str.casefold)
            record["kept_until"] = retention.while_kept(retention.kept_until(row["date"], env_int("RETENTION_YEARS")))
            return jsonify(record=record, can_edit=editable, can_delete=historical.can_delete(con, g.user, row["project_id"]),
                           is_admin=bool(g.user["is_admin"]))
        session_required()
        with db.write_lock:
            with con:
                con.execute("BEGIN IMMEDIATE")
                row = historical.visible(con, g.user, record_id)
                if not historical.can_edit(con, g.user, row["project_id"]):
                    raise historical.RecordError("Edit access to the project is required to change this record.", 403)
                if request.method == "DELETE" and not historical.can_delete(con, g.user, row["project_id"]):
                    raise historical.RecordError("Full project access is required to delete this record.", 403)
                values = historical.validate(con, g.user, request.get_json(silent=True)) if request.method == "PUT" else None
                if request.method == "DELETE":
                    try:  # flight records are kept for RETENTION_YEARS (retention.py)
                        reason = retention.check_delete(retention.kept_until(row["date"], env_int("RETENTION_YEARS")),
                                                        g.user, request.get_json(silent=True))
                    except retention.RetentionError as exc:
                        return jsonify(error=str(exc), kept_until=exc.kept_until), exc.status
                    if reason:
                        retention.record_deletion(con, "paper", record_id, f"Paper record {record_id} ({row['date']})",
                                                  dict(row), reason, g.user, now())
                    con.execute("DELETE FROM flight_records WHERE id=?", (record_id,))
                else:
                    check_record_choice(con, values, row)
                    historical.store(con, values, g.user["id"], now(), record_id)
                    set_record_tags(con, record_id, request.get_json(silent=True))
                    links.auto_link(con, now())
            if request.method == "DELETE":
                attachments.prune(con, STORAGE_DIR)
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@app.post("/api/historical/import")
def import_historical():
    admin_required()  # also with an admin's API key, for scripted imports of old logbooks
    upload = request.files.get("file")
    if upload is None:
        return jsonify(error="Choose a CSV file."), 400
    raw = upload.stream.read(1_000_001)
    if len(raw) > 1_000_000:
        return jsonify(error="CSV must be at most 1 MB."), 400
    filename = (upload.filename or "paper-records.csv").replace("\\", "/").split("/")[-1]
    if not filename or len(filename) > 255 or any(ord(c) < 32 or ord(c) == 127 for c in filename):
        return jsonify(error="Supply a CSV filename of at most 255 characters without control characters."), 400
    con = conn()
    staged = final = None
    committed = False
    try:
        if request.form.get("preview") == "1":
            # What an import would do: run it, including the automatic linking to logs, then roll it all back.
            with db.write_lock:
                con.execute("BEGIN IMMEDIATE")
                try:
                    records = historical.parse_csv(con, g.user, raw.decode("utf-8-sig"))
                    existing = {r["line"]: r["record_id"] for r in records}
                    historical.save_import(con, records, g.user["id"], now())
                    links.auto_link(con, now())
                    rows = [dict({k: r[k] for k in ("line", "action", "hidden", "changes", "label")},
                                 record_id=existing[r["line"]],
                                 logs=links.record_matches(con, r["record_id"]) if r["record_id"] else None)
                            for r in records]
                finally:
                    con.rollback()
            return jsonify(preview=True, rows=rows)
        attachment_id = None
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            records = historical.parse_csv(con, g.user, raw.decode("utf-8-sig"))
            written = historical.save_import(con, records, g.user["id"], now())
            links.auto_link(con, now())
            if written:  # the source CSV is linked to every record it created or changed
                staged, compressed, size, stored, sha = storage.save_attachment(
                    io.BytesIO(raw), STORAGE_DIR / ".incoming-attachments", 1_000_000)
                relative = f"attachments/{uuid.uuid4().hex}" + (".gz" if compressed else ".bin")
                final = STORAGE_DIR / relative
                final.parent.mkdir(parents=True, exist_ok=True)
                os.replace(staged, final)
                attachment_id = con.execute(
                    "INSERT INTO attachments(filename,description,path,compressed,size_bytes,stored_bytes,sha256,"
                    " uploaded_by,uploaded_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (filename, "Original paper-record CSV import", relative, int(compressed), size, stored, sha,
                     g.user["id"], now())).lastrowid
                attachments.add_links(con, attachment_id, [dict(kind="paper", id=identity) for identity in written])
        committed = True
        by_action = {a: [r for r in records if r["action"] == a] for a in ("create", "update", "unchanged")}
        return jsonify(imported=len(by_action["create"]), updated=len(by_action["update"]),
                       unchanged=len(by_action["unchanged"]),
                       flights=sum(r["values"]["flight_count"] for r in by_action["create"]),
                       ids=[r["record_id"] for r in by_action["create"]],
                       updated_ids=[r["record_id"] for r in by_action["update"]],
                       unchanged_ids=[r["record_id"] for r in by_action["unchanged"]],
                       attachment_id=attachment_id), 201 if by_action["create"] else 200
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status
    except (UnicodeError, csv.Error) as exc:
        return jsonify(error=f"Invalid UTF-8 CSV: {exc}"), 400
    except OSError:
        app.logger.exception("Could not store the original paper-record import CSV")
        return jsonify(error="Could not store the source CSV. No records were imported; retry or contact an administrator."), 503
    finally:
        if staged:
            staged.unlink(missing_ok=True)
        if final and not committed:
            final.unlink(missing_ok=True)


MAIL_STATUS_SQL = {"sent": "m.sent_at IS NOT NULL", "waiting": f"m.sent_at IS NULL AND m.attempts<{mail.MAX_ATTEMPTS}",
                   "failed": f"m.sent_at IS NULL AND m.attempts>={mail.MAX_ATTEMPTS}"}


@app.get("/api/admin/mail")
def admin_mail_log():
    """The emails of the last 90 days for the Statistics page (admins), newest first; ?status=sent|waiting|failed."""
    admin_required()
    con = conn()
    status = request.args.get("status", "")
    where = MAIL_STATUS_SQL.get(status, "1")
    offset = max(0, request.args.get("offset", 0, type=int))
    limit = min(100, max(1, request.args.get("limit", 25, type=int)))
    total = con.execute(f"SELECT COUNT(*) FROM mail_outbox m WHERE {where}").fetchone()[0]
    rows = con.execute(
        "SELECT m.id, m.kind, m.subject, m.created_at, m.sent_at, m.attempts, m.error, m.digest, m.to_addr,"
        " COALESCE(u.display_name, u.username) AS name, u.email FROM mail_outbox m LEFT JOIN users u ON u.id=m.user_id"
        f" WHERE {where} ORDER BY m.id DESC LIMIT ? OFFSET ?", (limit, offset)).fetchall()
    return jsonify(enabled=mail.enabled(), total=total, offset=offset, limit=limit, kinds={**{k: v[0] for k, v in mail.KINDS.items()}, "access": "Training access request", "booking": "Outdoor operation booking request", "security": mail.SECURITY_LABEL},
                   mails=[{"id": r["id"], "kind": r["kind"], "subject": r["subject"], "created_at": r["created_at"],
                           "sent_at": r["sent_at"], "error": r["error"], "digest": bool(r["digest"]),
                           "to": r["to_addr"] or (f"{r['name']} <{r['email']}>" if r["email"] else r["name"]),
                           "status": "sent" if r["sent_at"] else "failed" if r["attempts"] >= mail.MAX_ATTEMPTS
                           else "waiting"} for r in rows])


@app.get("/api/admin/server")
def admin_server():
    """The Server tab of Statistics (admins): activity of the last 30 days and the background work."""
    admin_required()
    con = conn()
    since = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    one = lambda sql, *args: con.execute(sql, args).fetchone()[0]  # noqa: E731
    parse = dict(con.execute("SELECT status, COUNT(*) FROM logs WHERE status IN ('queued','parsing','error') GROUP BY status").fetchall())
    return jsonify(
        activity=dict(signed_in=one("SELECT COUNT(*) FROM users WHERE last_login>=?", since),
                      uploads=one("SELECT COUNT(*) FROM logs WHERE uploaded_at>=?", since),
                      api_keys=one("SELECT COUNT(*) FROM api_keys WHERE last_used_at>=?", since),
                      queued=parse.get("queued", 0) + parse.get("parsing", 0), parse_errors=parse.get("error", 0),
                      **activity_counts(con, since)),
        mail=dict(enabled=mail.enabled(), last_sent=one("SELECT MAX(sent_at) FROM mail_outbox"),
                  waiting=one(f"SELECT COUNT(*) FROM mail_outbox m WHERE {MAIL_STATUS_SQL['waiting']}"),
                  failed=one(f"SELECT COUNT(*) FROM mail_outbox m WHERE {MAIL_STATUS_SQL['failed']}")),
        **{"supersaas": None, **MODULES.extend("server", con)},  # e.g. the agenda's SuperSaaS worker
        cache=dict(local_cache.usage(), swept_at=local_cache.STATE["swept_at"], sweeping=local_cache.STATE["sweeping"],
                   sweep_seconds=local_cache.STATE["sweep_seconds"], error=local_cache.STATE["error"])
        if local_cache.STATE["on"] else None,
        requests=server_requests())


def activity_counts(con, since):
    """More of the Server tab's activity since `since` (UTC): flights, hours and PICs as in the logbook (all projects for
    an administrator), files uploaded, and what waits for approval now; modules add theirs (the agenda: bookings and
    planned flights made, and those waiting)."""
    one = lambda sql, *args: con.execute(sql, args).fetchone()  # noqa: E731
    # flights, hours and pilots as the logbook and Statistics count them (its read model: paired logs once, PICs
    # linked by name too), dated as there: the corrected or estimated date, else the takeoff
    recent = [f for f in logbook_rows()
              if (f.get("takeoff_utc") or f.get("date_override") or "" if f.get("date_ok") else f.get("date_override") or "")[:10]
              >= since[:10]]
    files = one("SELECT COUNT(*), COALESCE(SUM(size_bytes),0) FROM attachments WHERE uploaded_at>=?", since)
    extra = MODULES.extend("activity", con, since)
    return dict(
        **{"bookings": 0, "planned": 0, **{k: v for k, v in extra.items() if k != "waiting"}},
        flights=sum(f.get("flight_count") or 1 for f in recent),
        flight_seconds=round(sum(f.get("duration_s") or 0 for f in recent)),
        pilots=len({(f.get("pic_user") or {}).get("id") for f in recent} - {None}),
        files=files[0], file_bytes=files[1],
        waiting=dict({"bookings": 0, "plans": 0, **extra.get("waiting", {})},
                     qualifications=one("SELECT COUNT(*) FROM qualification_submissions WHERE status='pending'")[0]))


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


@app.get("/api/admin/mail/<int:mail_id>")
def admin_mail_body(mail_id):
    admin_required()
    row = conn().execute("SELECT subject, body, kind FROM mail_outbox WHERE id=?", (mail_id,)).fetchone()
    if row is None:
        return jsonify(error="no such email"), 404
    return jsonify(subject=row["subject"], body=row["body"] or "(not kept: it held a one-time sign-in link)")


@app.get("/api/admin/storage")
def storage_overview():
    """Disk use for the Statistics page (admins): the latest background scan of the log storage (storage_usage.py,
    at most every few hours; ?refresh=1 starts a new one), plus the original upload size, database and free space."""
    session_required()
    admin_required()
    scan = storage_usage.scanned(STORAGE_DIR, refresh=request.args.get("refresh") == "1")
    con = conn()
    original = con.execute("SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes),0) AS b FROM logs").fetchone()
    # attachments per category from the database (exact and current): stored and original bytes, in the order of
    # LOGDB_ATTACHMENT_CATEGORIES, other (no longer listed) categories after them and uncategorised last
    order = app.config.get("ATTACHMENT_CATEGORIES", [])
    attachments = sorted((dict(r) for r in con.execute(
        "SELECT category, COUNT(*) AS files, COALESCE(SUM(stored_bytes),0) AS stored_bytes,"
        " COALESCE(SUM(size_bytes),0) AS size_bytes FROM attachments GROUP BY category")),
        key=lambda r: (r["category"] is None, r["category"] not in order,
                       order.index(r["category"]) if r["category"] in order else 0, r["category"] or ""))
    return jsonify(
        scan={k: {"bytes": v[0], "files": v[1]} for k, v in (scan["result"] or {}).items()},
        measured_at=scan["measured_at"], measuring=scan["running"], scan_seconds=scan.get("seconds"),
        error=scan["error"], logs=original["n"], original_bytes=original["b"], attachments=attachments,
        database_bytes=storage_usage.file_size(DB_PATH, DB_PATH + "-wal"),
        cache=local_cache.usage(),  # local copies of paths and attachments (None when off)
        free={"logs": storage_usage.disk(STORAGE_DIR), "database": storage_usage.disk(DATA_DIR)})


@app.get("/api/logbook/files")
def logbook_files():
    """The current files (no earlier versions) of the flights (linked to the flight or to its log) and paper records
    this user may see, for the logbook's search and Files filter: {"flights": {flight id: [[name, category], ...]},
    "paper": {record id: [...]}, "categories": [...]}. Separate from /api/logbook, whose cache ignores attachments."""
    con = conn()
    where, params = flight_own_clause()
    flights, paper = {}, {}
    for r in con.execute(
            "SELECT DISTINCT f.id AS fid, a.id AS aid, a.filename, a.category FROM flights f"
            " JOIN aircraft ac ON ac.id=f.aircraft_id JOIN logs l ON l.id=ac.log_id"
            " JOIN attachment_links x ON (x.flight_id=f.id OR x.log_id=l.id) AND x.superseded_by IS NULL"
            f" JOIN attachments a ON a.id=x.attachment_id WHERE {where} ORDER BY f.id, a.filename", params):
        flights.setdefault(r["fid"], []).append([r["filename"], r["category"]])
    mine, mine_params = ("1=1", ()) if g.user["is_admin"] else (
        "r.project_id IN (SELECT project_id FROM project_members WHERE user_id=?)", (g.user["id"],))
    for r in con.execute(
            "SELECT DISTINCT r.id AS rid, a.id AS aid, a.filename, a.category FROM flight_records r"
            " JOIN attachment_links x ON x.record_id=r.id AND x.superseded_by IS NULL"
            f" JOIN attachments a ON a.id=x.attachment_id WHERE {mine} ORDER BY r.id, a.filename", mine_params):
        paper.setdefault(r["rid"], []).append([r["filename"], r["category"]])
    return jsonify(flights=flights, paper=paper, categories=app.config.get("ATTACHMENT_CATEGORIES", []))


@app.get("/api/stats")
def stats():
    """Flight hours by aircraft, project, PIC and PAC.

    Visibility matches the logbook (see flight_own_clause): admins get every flight; everyone else only
    flights on projects they belong to, plus logs they uploaded that are not in a project yet. An SD log
    and a GCS log of the same flight are counted once. Hours are only from those visible flights.
    """
    keys = ("aircraft", "aircraft_uid", "drone_id", "project_id", "project_name",
            "duration_s", "distance_m", "from_takeoff_m", "max_from_takeoff_m",
            "takeoff_utc", "date_ok", "date_override", "date_estimated", "verdict", "indoor", "simulation", "flight_count", "source_type",
            "pic", "pac", "pic_user", "pac_user", "operator_id", "operator_name", "operator_own",
            "category", "category_label", "authorisation_name", "tags", "tags_hidden")
    rows = logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"))
    logs = {s["log_id"]: s.get("size_bytes") for r in rows for s in r["sources"]}
    return jsonify(all=bool(g.user["is_admin"]),
                   logs=[{"id": identity, "size_bytes": size} for identity, size in logs.items()],
                   flights=[{**{k: r.get(k) for k in keys},
                             "log_ids": sorted({s["log_id"] for s in r["sources"]})} for r in rows])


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


def logbook_rows(hidden=False, hide_unlinked=False):
    """The logbook read model for this user (see build_logbook_rows), reused until anything in the database
    changes. Rows are shared between requests: callers copy what they change."""
    started = time.perf_counter()
    key = logbook_key(hidden, hide_unlinked)
    rows = logbook_cached(key)
    hit = rows is not None
    if not hit:
        rows = build_logbook_rows(hidden, hide_unlinked)
        logbook_store(key, rows)
    g.setdefault("server_timing", []).append(
        ("logbook", "cached" if hit else "built", (time.perf_counter() - started) * 1000))
    return [dict(r) for r in rows]


def build_logbook_rows(hidden=False, hide_unlinked=False):
    where, params = flight_list_clause()
    con = conn()
    rows = con.execute(
        "SELECT f.id AS flight_id, f.idx, f.takeoff_utc, f.landing_utc, f.duration_s, f.distance_m,"
        " f.from_takeoff_m, f.max_from_takeoff_m, f.landed, f.has_gps_position, f.track_quality,"
        " f.takeoff_lat, f.takeoff_lon, f.landing_lat, f.landing_lon, f.project_id, f.project_source,"
        " f.pic_user_id, f.pac_user_id, f.gcs_user_id, f.comment, f.operator_id, f.category, f.authorisation_id,"
        " a.id AS aircraft_pk, a.ac_id, a.simulation, COALESCE(d.name, a.name) AS aircraft, a.name AS aircraft_logged,"
        " d.unique_id AS aircraft_uid, a.drone_id, a.pic, a.pac, a.gcs, COALESCE(f.goal_override, a.goal) AS goal,"
        " a.goal AS goal_logged,"
        " EXISTS(SELECT 1 FROM ambiguous_drone_names n WHERE n.name=TRIM(a.name) COLLATE NOCASE) AS aircraft_ambiguous,"
        " COALESCE(f.verdict_override, f.verdict) AS verdict, f.verdict AS verdict_auto, f.verdict_override,"
        " f.assessment_json, f.takeoff_voltage_v, f.landing_voltage_v, f.num_points, f.takeoff_json, f.landing_json,"
        " f.preflight_by, f.preflight_at, f.preflight_special, f.tags, l.parser_name,"
        " COALESCE(a.preflight_checks, '[]') NOT IN ('', '[]') AS has_pfc,"
        # the last answer to the checklist item "special" (special conditions of the location, airspace or weather)
        " (SELECT json_extract(j.value, '$.text') FROM json_each(CASE WHEN json_valid(a.preflight_checks)"
        "  THEN a.preflight_checks ELSE '[]' END) j WHERE json_extract(j.value, '$.text') LIKE 'special:%'"
        "  ORDER BY CAST(j.key AS INTEGER) DESC LIMIT 1) AS pfc_special,"
        " f.link_json, l.id AS log_id, l.name AS log_name, l.size_bytes, l.log_type, l.uploaded_by, l.uploaded_at, l.sha256, l.log_path IS NOT NULL AS has_log,"
        " l.project_id AS log_project_id, l.start_utc AS log_start_utc, l.date_override, l.date_estimated,"
        " (SELECT username FROM users u WHERE u.id = l.uploaded_by) AS uploaded_by_name"
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id"
        " LEFT JOIN drones d ON d.id = a.drone_id"
        # a log waiting for (or in) a re-parse keeps its previous flights until the new ones replace them in one go
        f" WHERE {where} AND l.status IN ('done','queued','parsing') AND f.hidden=?"
        " ORDER BY COALESCE(f.takeoff_utc, l.start_utc) DESC, f.idx", (*params, int(hidden))).fetchall()
    names = {p["id"]: p["name"] for p in con.execute("SELECT id, name FROM projects")}
    prepared = []
    for r in rows:
        d = dict(r)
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
        if r["optitrack"] and not r["takeoff_place"]:
            r["takeoff_place"] = r["external_positioning"]
        pid = effective_flight_project(r)
        r["project_id"] = pid
        r["project_name"] = names.get(pid)
        r["can_edit_project"] = can_edit_flight_project(con, r)
        r["can_edit_crew"] = r["can_edit_project"]
        r["can_edit_comment"] = r["can_edit_project"]
        r["can_edit_date"] = r["can_edit_project"]
        r["date_ok"] = bool(r.get("date_override")) or not clock_implausible(r.get("log_start_utc"))
    out.extend(historical.rows(con, g.user, request.args.get("project"), hidden=hidden))
    out = links.combine(con, add_people(out, person_resolver(con)))
    booked = MODULES.extend("logbook", con, out)  # e.g. what an agenda slot chose for its flights (Plan flight)
    operators.apply(con, out, {r["flight_id"]: r["operator_id"] for r in prepared if r["operator_id"]}, booked)
    categories.apply(con, out, {r["flight_id"]: (r["category"], r["authorisation_id"]) for r in prepared if r["category"]},
                     booked)
    apply_preflight(con, out, source_rows)
    tags.apply(out, {fid: tags.ids_of(r["tags"]) for fid, r in source_rows.items()},
               {r["id"]: tags.ids_of(r["tags"]) for r in con.execute("SELECT id, tags FROM flight_records WHERE tags IS NOT NULL")},
               tags.names(con))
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
    rows = [r for r in logbook_rows() if r["source_type"] == "telemetry" and r.get("preflight") is None
            and r.get("can_edit_comment") and (r.get("takeoff_utc") or "") >= cutoff]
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


@app.get("/api/preflight/missing")
def preflight_missing_route():
    """The signed-in person's flights still without a pre-flight inspection (see preflight_missing); ?since= limits
    them to logs uploaded since then (the dialog after an upload)."""
    since = request.args.get("since") or None
    if since and not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", since):
        return jsonify(error="since must be a UTC time like 2026-01-31T12:00:00Z"), 400
    return jsonify(flights=preflight_missing(conn(), since), days=PREFLIGHT_REMIND_DAYS)


PREFLIGHT_REMIND_EVERY = 7  # days between reminders while flights stay open


def queue_preflight_reminders(con, today=None):
    """Daily (mail thread): remind each PIC and uploader of flights without a pre-flight inspection, the morning after
    the flight and then weekly while any stays open, one mail listing them all with a Confirm link each."""
    today = today or datetime.now(timezone.utc).date()
    users = {u["id"]: u for u in con.execute(
        "SELECT * FROM users WHERE is_active=1 AND is_external=0 AND COALESCE(email, '')!=''").fetchall()}

    def missing_for(user):
        with app.test_request_context("/"):
            g.user, g.via_key, g.key_scopes, g.real_user = user, False, None, None
            return preflight_missing(con)

    # one pass as an administrator finds the people concerned (PIC or uploader), then each one's own view decides
    admin = next((u for u in users.values() if u["is_admin"]), None)
    if admin is None:
        return
    with app.test_request_context("/"):
        g.user, g.via_key, g.key_scopes, g.real_user = admin, False, None, None
        cutoff = (datetime.now(timezone.utc) - timedelta(days=PREFLIGHT_REMIND_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
        open_rows = [r for r in logbook_rows() if r["source_type"] == "telemetry" and r.get("preflight") is None
                     and (r.get("takeoff_utc") or "") >= cutoff]
    concerned = {(r.get("pic_user") or {}).get("id") for r in open_rows}
    ids = [s["flight_id"] for r in open_rows for s in r["sources"]]
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        concerned |= {x[0] for x in con.execute(
            "SELECT l.uploaded_by FROM flights f JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
            f" WHERE f.id IN ({','.join('?' * len(chunk))})", chunk)}
    for uid in sorted(u for u in concerned if u in users):
        user = users[uid]
        if mail.mode_for(con, uid, "preflight") == "off":
            continue
        due = [e for e in missing_for(user) if (e["takeoff_utc"] or "")[:10] < today.isoformat()]
        if not due:
            continue
        new = [e for e in due if not con.execute("SELECT 1 FROM mail_sent_keys WHERE key=?",
                                                 (f"{user['id']}:preflight:f{e['flight_id']}",)).fetchone()]
        last = con.execute("SELECT MAX(created_at) FROM mail_sent_keys WHERE key LIKE ?",
                           (f"{user['id']}:preflight:day:%",)).fetchone()[0]
        weekly = last is None or last[:10] <= (today - timedelta(days=PREFLIGHT_REMIND_EVERY)).isoformat()
        if not new and not weekly:
            continue
        n = len(due)
        lines = "\n".join(
            f"- {(e['takeoff_utc'] or '')[:16].replace('T', ' ')} UTC · {e['aircraft'] or 'aircraft'}"
            f"{' · ' + e['place'] if e['place'] else ''} · as {e['role'].lower() if e['role'] != 'PIC' else 'PIC'}: [Confirm…]({mail.link('/?preflight=' + str(e['flight_id']))})"
            for e in due)
        text = (f"{'This flight has' if n == 1 else f'These {n} flights have'} no pre-flight inspection recorded. "
                f"Confirm {'it' if n == 1 else 'them'} in the logbook, with the last-minute risk assessment (LMRA): the risks of the location, "
                "airspace or weather that day and how you mitigated them.\n\n" + lines)
        if mail.notify(con, user["id"], "preflight", f"Pre-flight inspection not recorded: {n} flight{'s' * (n != 1)}",
                       text, "/?preflight=all", key=f"preflight:day:{today.isoformat()}"):
            for e in due:
                con.execute("INSERT OR IGNORE INTO mail_sent_keys(key, created_at) VALUES (?,?)",
                            (f"{user['id']}:preflight:f{e['flight_id']}", mail.now()))
    con.commit()


@app.route("/api/flights/<int:flight_id>/weather", methods=["GET", "POST"])
def flight_weather(flight_id):
    entry = next((r for r in logbook_rows() if any(s["flight_id"] == flight_id for s in r["sources"])), None)
    if entry is None:
        abort(404)
    if entry.get("takeoff_location_inferred"):
        return jsonify(error="Weather needs logged takeoff coordinates; the displayed location is inferred from landing."), 400
    try:
        return jsonify(weather=weather.lookup(conn(), entry, fetch=request.method == "POST"))
    except weather.WeatherError as exc:
        return jsonify(error=str(exc)), exc.status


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
            " l.paths_file, l.start_utc, l.date_override" + (", f.path_gz" if HAVE_PATH_GZ else "") +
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
            path=flight_path(r["paths_file"], r["path_idx"], days, r["path_gz"] if HAVE_PATH_GZ else None),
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


def flight_order_key(entry):
    """Takeoff time (else the set date, else the log's start), then the log file name in natural order and the flight
    number in the log: the order of the previous/next flight on the flight page, as in the logbook."""
    when = entry.get("takeoff_utc") or (entry["date_override"] + "T00:00:00Z" if entry.get("date_override") else "") \
        or entry.get("log_start_utc") or ""
    name = [int(part) if part.isdigit() else part.casefold() for part in re.split(r"(\d+)", entry.get("log_name") or "")]
    return when, [(isinstance(part, int), part) for part in name], entry.get("idx") or 0, entry["flight_id"]


def neighbour_flights(rows, entry):
    """(previous, next) flight id in the entry's project among the logbook rows the user may see; (None, None)
    without a project. Paper records are not flight pages."""
    if entry.get("project_id") is None:
        return None, None
    same = sorted((r for r in rows if r.get("project_id") == entry["project_id"] and not r.get("manual_id")
                   and r.get("flight_id") is not None), key=flight_order_key)
    at = next((i for i, r in enumerate(same) if r["flight_id"] == entry["flight_id"]), None)
    if at is None:
        return None, None
    return (same[at - 1]["flight_id"] if at > 0 else None), (same[at + 1]["flight_id"] if at + 1 < len(same) else None)


def overlapping_flights(rows, entry):
    """Other flights in the air at the same time as this entry (takeoff to landing), among the logbook rows the user
    may see: e.g. formation flights or docking. Paper records and flights without a trusted clock are left out."""
    def span(r):
        start = utc_epoch(r.get("takeoff_utc")) if r.get("date_ok") else None
        if start is None:
            return None
        end = utc_epoch(r.get("landing_utc"))
        return start, max(end if end is not None else start + (r.get("duration_s") or 0), start)
    mine = span(entry)
    if mine is None:
        return []
    out = []
    for r in rows:
        theirs = None if r.get("manual_id") or r.get("flight_id") is None or r is entry else span(r)
        if theirs is None or r["flight_id"] == entry["flight_id"] or theirs[0] >= mine[1] or theirs[1] <= mine[0]:
            continue
        out.append({k: r.get(k) for k in ("flight_id", "aircraft", "drone_id", "takeoff_utc", "landing_utc",
                                          "duration_s", "project_name", "simulation", "indoor")})
    return sorted(out, key=lambda r: (r["takeoff_utc"] or "", r["flight_id"]))


@app.get("/api/flights/<int:flight_id>/detail")
def flight_detail(flight_id):
    """Everything for the flight page: the logbook entry (merged sources), this log's path, flight plan,
    setting changes and messages."""
    rows = logbook_rows()
    entry = next((r for r in rows if any(s["flight_id"] == flight_id for s in r["sources"])), None)
    if entry is None:
        abort(404)
    previous_flight_id, next_flight_id = neighbour_flights(rows, entry)
    con = conn()
    row = con.execute(
        "SELECT f.takeoff_time_s, f.landing_time_s, f.takeoff_utc, f.path_idx, l.paths_file, a.id AS aircraft_pk, a.name, a.ac_id,"
        " a.autopilot_versions, a.info_messages, a.info_messages_gz, a.preflight_checks, a.config_gz, l.id AS log_id, l.log_type,"
        " l.name AS log_name, l.log_path, l.start_utc AS log_start_utc, l.start_utc, l.timing, l.date_override"
        + (", f.path_gz" if HAVE_PATH_GZ else "") +
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id WHERE f.id=?",
        (flight_id,)).fetchone()
    changes = [dict(r) for r in con.execute(
        "SELECT time_s, utc, idx, var, from_value, to_value, in_flight FROM setting_changes"
        " WHERE aircraft_id=? ORDER BY time_s", (row["aircraft_pk"],))]
    config = db.unpack(row["config_gz"]) or {}
    days = clock_shift_days(row["log_start_utc"], row["date_override"])
    path = flight_path(row["paths_file"], row["path_idx"], days, row["path_gz"] if HAVE_PATH_GZ else None)
    apply_clock_to_obj(changes, days)
    takeoff = utc_epoch(shift_iso(row["takeoff_utc"], days))
    own = dict(takeoff_time_s=row["takeoff_time_s"], landing_time_s=row["landing_time_s"],
               base=takeoff - row["takeoff_time_s"] if takeoff is not None and row["takeoff_time_s"] is not None else None)
    path, messages, changes, from_other = combine_other_logs(
        con, own, path, db.info_messages(row), changes,
        [s["flight_id"] for s in entry["sources"] if s["flight_id"] != flight_id])
    invalid_reports = config.get("invalid_setting_reports") or []
    apply_clock_to_obj(invalid_reports, days)
    versions, from_gcs = with_gcs_autopilot_fallback(json.loads(row["autopilot_versions"] or "[]"), row["log_path"])
    origin = None
    if has_local_track(path):  # no GPS, only a local position: drawn from a chosen location (Edit flight)
        origin = track_origin(con, flight_id)
        path = place_local_track(path, origin)
        origin = dict(origin or {}, places=origin_places(con, *origin_ids(con, flight_id)))
    return gzip_json(jsonify(
        track_origin=origin,
        entry=entry, flight_id=flight_id, log_id=row["log_id"], log_type=_type_of(dict(row)),
        **{"operation": None, "time_zone": local_zone().key, **MODULES.extend("flight", con, entry)},
        previous_flight_id=previous_flight_id, next_flight_id=next_flight_id,
        overlapping_flights=overlapping_flights(rows, entry),
        aircraft_model_3d=(con.execute("SELECT model_3d FROM drones WHERE id=?", (entry["drone_id"],)).fetchone()
                           or [None])[0] if entry.get("drone_id") else None,
        aircraft_pk=row["aircraft_pk"],
        timing=log_timing(row),
        takeoff_time_s=row["takeoff_time_s"], landing_time_s=row["landing_time_s"],
        path=path, flight_plan=config.get("flight_plan"),
        setting_changes=changes, invalid_setting_reports=invalid_reports,
        info_messages=messages, path_points_from_other_log=from_other,
        preflight_checks=json.loads(row["preflight_checks"] or "[]"),
        autopilot_versions=versions, autopilot_versions_from_gcs=from_gcs))


# ---------------------------------------------------------------------------------------------------------------------
# Overview pages for one person, aircraft, project or location
# ---------------------------------------------------------------------------------------------------------------------
DETAIL_KINDS = ("people", "aircraft", "projects", "locations")
DETAIL_FLIGHT_KEYS = (
    "flight_id", "takeoff_utc", "landing_utc", "duration_s", "distance_m", "max_from_takeoff_m", "landed",
    "aircraft", "aircraft_uid", "drone_id", "project_id", "project_name", "takeoff_lat", "takeoff_lon",
    "takeoff_place", "takeoff_place_id", "landing_place", "landing_place_id", "indoor", "verdict", "date_ok", "date_override", "date_estimated",
    "pic", "pac", "gcs", "pic_user", "pac_user", "gcs_user", "goal", "comment", "simulation",
    "takeoff_voltage_v", "landing_voltage_v", "manual_id", "source_type", "flight_count", "record_kind",
    "operator_id", "operator_name", "operator_registration", "operator_own", "operator_source",
    "category", "category_label", "category_source", "category_check", "authorisation_id", "authorisation_name",
    "tags", "tags_hidden")


@app.get("/people/<int:item_id>")
@app.get("/aircraft/<int:item_id>")
@app.get("/projects/<int:item_id>")
@app.get("/locations/<int:item_id>")
def detail_page(item_id):
    return send_from_directory(PAGES_DIR, "detail.html")


def my_project_ids(con, user_id):
    return {r["project_id"] for r in con.execute("SELECT project_id FROM project_members WHERE user_id=?", (user_id,))}


def flight_matches(kind, item_id, f):
    if kind == "people":
        return any((f.get(role + "_user") or {}).get("id") == item_id for role in ROLES)
    if kind == "aircraft":
        return f.get("drone_id") == item_id
    if kind == "projects":
        return f.get("project_id") == item_id
    return item_id in (f.get("takeoff_place_id"), f.get("landing_place_id"))


def detail_person(con, uid, admin, mine):
    u = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if u is None:
        return None
    projects = [dict(id=r["id"], name=r["name"], role=r["role"]) for r in con.execute(
        "SELECT p.id, p.name, m.role FROM project_members m JOIN projects p ON p.id = m.project_id"
        " WHERE m.user_id=? ORDER BY p.name", (uid,)) if admin or r["id"] in mine]
    default = con.execute("SELECT id, name FROM projects WHERE id=?", (u["default_project_id"],)).fetchone()
    aliases = [r["alias"] for r in con.execute(
        "SELECT alias FROM user_aliases WHERE user_id=? ORDER BY alias", (uid,))]
    names, seen_names = [], set()
    for extra in (u["display_name"], *aliases):
        if extra and extra.casefold() not in seen_names:
            names.append(extra)
            seen_names.add(extra.casefold())
    out = dict(id=uid, name=u["display_name"] or u["username"], username=u["username"], is_admin=bool(u["is_admin"]),
               is_active=bool(u["is_active"]), provider=u["provider"] or "local",
               has_sso=bool(u["subject"]),  # a TU Delft sign-in, also on an account made locally (as on People)
               sign_in=sign_in_label(u),
               pending=(u["provider"] or "") == "log", projects=projects,
               default_project=dict(default) if default and (admin or default["id"] in mine) else None,
               aliases=aliases, names=names)
    if admin or uid == g.user["id"]:
        out.update(email=u["email"], created_at=u["created_at"], last_login=u["last_login"])
    if qualifications.can_see_quals(con, g.user, uid):
        out["qualifications"] = qualifications.current_payload(con, g.user, uid)
        out["names"] = names
    out["responsible_for"] = responsible_for(con, uid, admin, mine)
    out["can_view_as"] = view_as_target(con, g.get("real_user") or g.user, uid) is not None
    return out


def responsible_for(con, uid, admin, mine):
    """The drones uid is the responsible person (manager) of, as far as the viewer may see them: all for admins
    and for the person themself, otherwise those of the viewer's projects (default or timeline project)."""
    rows = con.execute("SELECT id, name, unique_id, status, default_project_id FROM drones WHERE manager_id=?"
                       " ORDER BY name COLLATE NOCASE", (uid,)).fetchall()
    out = []
    for d in rows:
        if not (admin or uid == g.user["id"]):
            pids = {r[0] for r in con.execute("SELECT project_id FROM drone_projects WHERE drone_id=?", (d["id"],))}
            if not ({d["default_project_id"], *pids} & mine):
                continue
        out.append(dict(id=d["id"], name=d["name"], unique_id=d["unique_id"], status=d["status"]))
    return out


def detail_aircraft(con, drone_id, admin, mine):
    d = con.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if d is None:
        return None
    out = drone_payload(con, d)
    out.pop("log_count")
    out.pop("record_count")
    if not admin and d["default_project_id"] not in mine:
        out["default_project_id"] = out["default_project_name"] = None
    out["logged_names"] = sorted({r["name"] for r in con.execute(
        "SELECT a.name, l.name AS log_name FROM aircraft a JOIN logs l ON l.id=a.log_id"
        " WHERE a.drone_id=? AND a.name IS NOT NULL", (drone_id,)) if not is_file_name(r["name"], r["log_name"])})
    out["ac_ids"] = [r["ac_id"] for r in con.execute(
        "SELECT DISTINCT ac_id FROM aircraft WHERE drone_id=? AND ac_id IS NOT NULL ORDER BY ac_id", (drone_id,))]
    out["can_edit"] = can_edit_drone_details(con, d)  # Edit aircraft on the aircraft page
    return out


def detail_project(con, pid):
    p = con.execute("SELECT * FROM projects WHERE id=?", (pid,)).fetchone()
    if p is None:
        return None
    members = [dict(id=m["user_id"], name=m["display_name"] or m["username"], role=m["role"]) for m in con.execute(
        "SELECT m.user_id, m.role, u.username, u.display_name FROM project_members m JOIN users u ON u.id = m.user_id"
        " WHERE m.project_id=? ORDER BY COALESCE(u.display_name, u.username)", (pid,))]
    drones = [dict(r) for r in con.execute(
        "SELECT DISTINCT d.id, d.name, d.unique_id, d.status FROM drones d"
        " LEFT JOIN drone_projects dp ON dp.drone_id = d.id"
        " WHERE d.default_project_id=? OR dp.project_id=? ORDER BY d.name", (pid, pid))]
    return dict(id=pid, name=p["name"], created_at=p["created_at"], members=members, drones=drones,
                role=role_on(con, pid))


def detail_location(con, place_id, admin):
    """The location with what the Locations list shows of it (as /api/places), for its page's details and map."""
    r = con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone()
    if r is None:
        return None
    area = json.loads(r["flight_area"]) if r["flight_area"] else None
    return dict(id=place_id, name=r["name"], indoor=bool(r["indoor"]), shape=json.loads(r["shape"]),
                country=r["country"], country_name=countries.COUNTRIES.get(r["country"]),
                operator_id=r["operator_id"], category=r["category"], authorisation_id=r["authorisation_id"],
                bookable=bool(r["bookable"]), max_height_m=r["max_height_m"], flight_area=area,
                flight_area_inside=ground_risk.assess(area, r["max_height_m"], json.loads(r["shape"]))["inside"],
                operations=bool(MODULES.extend("me").get("operations")),
                **MODULES.extend("place", con, r, admin))  # e.g. the agenda's booking settings


def detail_logs(con, kind, item_id, log_ids):
    """Visible log files behind the flights, plus the files directly tied to this item."""
    where, params = own_clause("l.")
    extra = {"people": "(l.uploaded_by = ? OR l.id IN (SELECT log_id FROM log_uploaders WHERE user_id = ?))",
             "projects": "l.project_id = ?",
             "aircraft": "l.id IN (SELECT log_id FROM aircraft WHERE drone_id = ?)"}.get(kind)
    ids = sorted(log_ids)
    cond = f"l.id IN ({','.join('?' * len(ids))})" if ids else "0"
    args = list(ids)
    if extra:
        cond = f"({cond} OR {extra})"
        args.extend([item_id] * extra.count("?"))
    rows = con.execute(
        "SELECT l.*, p.name AS project_name,"
        " (SELECT COALESCE(display_name, username) FROM users u WHERE u.id = l.uploaded_by) AS uploaded_by_name,"
        " (SELECT group_concat(COALESCE(u.display_name, u.username), ', ') FROM log_uploaders x"
        " JOIN users u ON u.id = x.user_id WHERE x.log_id = l.id) AS co_uploaders,"
        " (SELECT group_concat(DISTINCT COALESCE(d.name, a.name, '?')) FROM aircraft a"
        " LEFT JOIN drones d ON d.id = a.drone_id WHERE a.log_id = l.id) AS aircraft_names,"
        " (SELECT COUNT(*) FROM flights f JOIN aircraft a ON a.id = f.aircraft_id WHERE a.log_id = l.id) AS num_flights"
        f" FROM logs l LEFT JOIN projects p ON p.id = l.project_id WHERE ({where}) AND {cond}"
        " ORDER BY COALESCE(l.start_utc, l.uploaded_at) DESC", (*params, *args)).fetchall()
    keep = ("id", "name", "log_type", "status", "size_bytes", "uploaded_at", "uploaded_by_name", "co_uploaders", "project_id",
            "project_name", "start_utc", "duration_s", "date_ok", "date_override", "date_estimated", "has_log", "aircraft_names", "num_flights")
    out = [{k: d.get(k) for k in keep} for d in map(log_dict, rows)]
    log_tags = tags.of_logs(con, [d["id"] for d in out])  # Flight filters hide a log without flights by its tags
    for d in out:
        d["tags"], d["tags_hidden"] = log_tags.get(d["id"], ([], []))
    return out


@app.get("/api/detail/<kind>/<int:item_id>")
def detail(kind, item_id):
    """Overview of one person, aircraft, project or location: its details, the flights and log files the
    current user may see (same rules as the logbook), from which the page builds the totals.

    Non-admins get 404 for items they have no access to: projects they are not in, and people, aircraft and
    locations that do not appear on any flight they can see (people sharing a project, aircraft whose default
    project they are in, and aircraft they are the responsible person of are also allowed)."""
    if kind not in DETAIL_KINDS:
        abort(404)
    con = conn()
    admin = bool(g.user["is_admin"])
    mine = my_project_ids(con, g.user["id"])
    if kind == "projects" and not admin and item_id not in mine:
        abort(404)
    item = {"people": lambda: detail_person(con, item_id, admin, mine),
            "aircraft": lambda: detail_aircraft(con, item_id, admin, mine),
            "projects": lambda: detail_project(con, item_id),
            "locations": lambda: detail_location(con, item_id, admin)}[kind]()
    if item is None:
        abort(404)
    flights = [f for f in logbook_rows(hide_unlinked=kind in ("people", "locations") and env_bool("HIDE_UNLINKED_AIRCRAFT"))
               if flight_matches(kind, item_id, f)]
    log_ids = {s["log_id"] for f in flights for s in f["sources"]}
    logs = detail_logs(con, kind, item_id, log_ids)
    if not admin and not flights:
        allowed = (kind == "projects" and item_id in mine) or (
            kind == "people" and (item_id == g.user["id"] or my_project_ids(con, item_id) & mine))
        if kind == "aircraft":
            drone_pids = {p["project_id"] for p in item.get("projects") or []}
            if item.get("default_project_id"):
                drone_pids.add(item["default_project_id"])
            allowed = bool(drone_pids & mine) or bool(logs) or item.get("manager_id") == g.user["id"]
        if not allowed:
            abort(404)
    out = []
    for f in flights:
        d = {k: f.get(k) for k in DETAIL_FLIGHT_KEYS}
        d["log_ids"] = sorted({s["log_id"] for s in f["sources"]})
        out.append(d)
    return jsonify(kind=kind, item=item, flights=out, logs=logs, all=admin)


@app.get("/api/status")
def status():
    con = conn()
    where, params = list_clause()
    counts = {r["status"]: r["n"] for r in
              con.execute(f"SELECT status, COUNT(*) n FROM logs WHERE {where} GROUP BY status", params)}
    od_sql, od_params = outdated_sql()
    outdated = con.execute(f"SELECT COUNT(*) FROM logs WHERE {where} AND status='done' AND {od_sql}",
                           (*params, *od_params)).fetchone()[0]
    date_unknown = con.execute(
        f"SELECT COUNT(*) FROM logs WHERE {where} AND status='done' AND date_override IS NULL"
        " AND (start_utc IS NULL OR start_utc < ?)", (*params, f"{CLOCK_MIN_YEAR:04d}-01-01")).fetchone()[0]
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
        (g.user["id"], cutoff, CO_UPLOADED + "%"))]
    return jsonify(parser_version=current_version(), path_rate_hz=PATH_RATE, queue=jobs.qsize(), counts=counts,
                   outdated=outdated, date_unknown=date_unknown, ingest=ingest_counts, ingest_waiting=ingest_waiting,
                   ingest_queue=ingest_jobs.qsize(), backlog=dict(backlog), co_uploaded=co_uploaded)


@app.get("/api/ingest/<int:ingest_id>")
def ingest_result(ingest_id):
    """Upload receipts remain accessible to their uploader after automatic project assignment."""
    row = conn().execute(
        "SELECT i.id,i.status,i.error,i.log_id,l.status AS log_status,l.error AS log_error"
        " FROM ingest i LEFT JOIN logs l ON l.id=i.log_id"
        " WHERE i.id=? AND (? OR i.uploaded_by=?)",
        (ingest_id, g.user["is_admin"], g.user["id"])).fetchone()
    if row is None:
        abort(404)
    out = dict(row)
    if row["log_status"] == "done":  # the flights found in the log, e.g. to download them right after the upload
        out["flight_ids"] = [r[0] for r in conn().execute(
            "SELECT f.id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE a.log_id=? ORDER BY f.id",
            (row["log_id"],))]
    return jsonify(out)


@app.get("/api/logs")
def list_logs():
    where, params = list_clause("l.")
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
        params = (*params, f"{CLOCK_MIN_YEAR:04d}-01-01")
    if request.args.get("mine") == "1":  # the upload dialog's "Your recent uploads"
        mine, mine_params = uploader_clause("l.")
        where += " AND " + mine
        params = (*params, *mine_params)
    if request.args.get("log", "").isdigit():  # /logs#log<id> opens that one log, wherever it is in the list
        where += " AND l.id=?"
        params = (*params, int(request.args["log"]))
    con = conn()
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
    logs = [{**log_dict(r), "row_type": "log", "can_delete": can_delete_log(con, r),
             "can_edit_date": can_edit_log_date(con, r)} for r in rows]
    for log in logs:
        log["kept_until"] = retention.while_kept(log_kept_until(con, log["id"])) if log["can_delete"] else None
    if page is not None:
        by_id = {r["id"]: r for r in logs}
        logs = [by_id[r["id"]] if r["row_type"] == "log" else receipts[r["id"]] for r in page]
    return jsonify(logs=logs, total=total, limit=limit, offset=offset)


@app.get("/api/logbook/logs-without-flights")
def logs_without_flights():
    """Parsed logs that produced no flight, for "Logs without flights" in the Logbook's flight filters: the logs this
    user may see on the Logs page (and ?project=), parsed without error, with no flight. Optional from/to (YYYY-MM-DD,
    on the log's date: the set date, else its start when that clock is plausible), unknown_dates=0 to leave out logs
    without a usable date, and q (in the log name, aircraft names or project name)."""
    dates = {}
    for key in ("from", "to"):
        value = request.args.get(key, "")
        if value:
            try:
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                    raise ValueError
                datetime.strptime(value, "%Y-%m-%d")
            except ValueError:
                return jsonify(error=f"Invalid {key} date; use YYYY-MM-DD."), 400
        dates[key] = value
    unknown_dates = request.args.get("unknown_dates") != "0"
    search = request.args.get("q", "").strip().lower()
    where, params = list_clause("l.")
    con = conn()
    rows = con.execute(
        "SELECT l.*, p.name AS project_name,"
        " (SELECT COALESCE(u.display_name, u.username) FROM users u WHERE u.id = l.uploaded_by) AS uploaded_by_name,"
        " (SELECT group_concat(DISTINCT COALESCE(d.name, a.name, '?')) FROM aircraft a"
        "  LEFT JOIN drones d ON d.id = a.drone_id WHERE a.log_id = l.id) AS aircraft_names"
        " FROM logs l LEFT JOIN projects p ON p.id = l.project_id WHERE (" + where + ") AND l.status='done'"
        " AND NOT EXISTS (SELECT 1 FROM flights f JOIN aircraft a ON a.id = f.aircraft_id WHERE a.log_id = l.id)"
        " ORDER BY l.id DESC", params).fetchall()
    out = []
    for r in rows:
        d = log_dict(r)
        day = ((d.get("start_utc") or d.get("date_override") or "") if d["date_ok"] else "")[:10]
        if day:
            if (dates["from"] and day < dates["from"]) or (dates["to"] and day > dates["to"]):
                continue
        elif not unknown_dates:
            continue
        if search and search not in " ".join(str(d.get(k) or "") for k in ("name", "aircraft_names", "project_name")).lower():
            continue
        out.append({k: d.get(k) for k in (
            "id", "name", "log_type", "project_id", "project_name", "start_utc", "end_utc", "duration_s", "date_ok",
            "date_override", "date_estimated", "uploaded_at", "uploaded_by_name", "aircraft_names", "has_log",
            "size_bytes", "outdated", "parser_version")}
            | {"can_edit_date": can_set_log_date(con, r), "can_edit_project": bool(g.user["is_admin"])})
    log_tags = tags.of_logs(con, [d["id"] for d in out])  # its upload tags (it has no flights): Flight filters hide it
    for d in out:
        d["tags"], d["tags_hidden"] = log_tags.get(d["id"], ([], []))
    return jsonify(logs=out)


@app.get("/api/logs/<int:log_id>")
def get_log(log_id):
    con = conn()
    row = visible_log(con, log_id)
    out = log_dict(row)
    out["can_delete"] = can_delete_log(con, row)
    out["kept_until"] = retention.while_kept(log_kept_until(con, log_id)) if out["can_delete"] else None
    out["can_edit_date"] = can_set_log_date(con, row)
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
    days = clock_shift_days(row["start_utc"], row["date_override"])
    out["project_name"] = con.execute("SELECT name FROM projects WHERE id=?", (row["project_id"],)).fetchone()
    out["project_name"] = out["project_name"]["name"] if out["project_name"] else None
    resolve = person_resolver(con)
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
        add_people([ad], resolve)
        ad["preflight_checks"] = json.loads(ad["preflight_checks"]) if ad["preflight_checks"] else []
        ad["simulation"] = json.loads(a["simulation"]) if a["simulation"] is not None else None
        ad["autopilot_versions"], ad["autopilot_versions_from_gcs"] = with_gcs_autopilot_fallback(
            json.loads(ad["autopilot_versions"]) if ad["autopilot_versions"] else [], row["log_path"])
        if days:
            ad["first_utc"] = shift_iso(ad.get("first_utc"), days)
            ad["last_utc"] = shift_iso(ad.get("last_utc"), days)
        flights = []
        for f in con.execute("SELECT * FROM flights WHERE aircraft_id=? ORDER BY idx", (a["id"],)):
            fd = {k: f[k] for k in f.keys() if k not in ("path_idx", "takeoff_json", "landing_json")}
            fd["takeoff"] = json.loads(f["takeoff_json"] or "null")
            fd["landing"] = json.loads(f["landing_json"] or "null")
            endpoint_location_fallback(fd)
            if days:
                fd["takeoff_utc"] = shift_iso(fd.get("takeoff_utc"), days)
                fd["landing_utc"] = shift_iso(fd.get("landing_utc"), days)
                apply_clock_to_obj(fd["takeoff"], days)
                apply_clock_to_obj(fd["landing"], days)
            pid = f["project_id"]
            pn = con.execute("SELECT name FROM projects WHERE id=?", (pid,)).fetchone() if pid else None
            fd["project_name"] = pn["name"] if pn else None
            flights.append(fd)
        ad["flights"] = flights
        ad["setting_changes"] = [dict(c) for c in con.execute(
            "SELECT time_s, utc, previous_report_s, idx, var, from_value, to_value, in_flight"
            " FROM setting_changes WHERE aircraft_id=? ORDER BY time_s", (a["id"],))]
        if days:
            apply_clock_to_obj(ad["setting_changes"], days)
        out["aircraft"].append(ad)
    return jsonify(out)


@app.get("/api/aircraft/<int:ac_pk>/config")
def get_config(ac_pk):
    where, params = own_clause("l.")
    row = conn().execute("SELECT a.config_gz FROM aircraft a JOIN logs l ON l.id = a.log_id"
                         f" WHERE a.id=? AND {where}", (ac_pk, *params)).fetchone()
    if row is None:
        abort(404)
    return jsonify(db.unpack(row["config_gz"]))


@app.get("/api/flights/<int:flight_id>/path")
def get_path(flight_id):
    where, params = own_clause("l.")
    row = conn().execute(
        "SELECT f.path_idx, l.paths_file, l.start_utc, l.date_override"
        + (", f.path_gz" if HAVE_PATH_GZ else "") +
        " FROM flights f JOIN aircraft a ON a.id = f.aircraft_id"
        f" JOIN logs l ON l.id = a.log_id WHERE f.id=? AND {where}", (flight_id, *params)).fetchone()
    if row is None:
        abort(404)
    path = flight_path(row["paths_file"], row["path_idx"], clock_shift_days(row["start_utc"], row["date_override"]),
                       row["path_gz"] if HAVE_PATH_GZ else None)
    if has_local_track(path):
        path = place_local_track(path, track_origin(conn(), flight_id))
    return gzip_json(jsonify(path))


# MATLAB export (matlab_export.py): browser users who may download the log request a .mat file, which is built in
# the background and reused for two weeks. API keys are refused: the export is meant for interactive downloads.
_export_jobs = None
_export_lock = threading.Lock()
MATLAB_SCOPES = ("flight", "flights", "log")


def export_jobs():
    global _export_jobs
    import matlab_export  # h5py is only needed here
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
MATLAB_BULK_MAX_LOGS = 200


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
    entries = {s["flight_id"]: r for r in logbook_rows() for s in r["sources"] if s["flight_id"] in wanted}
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
        import matlab_export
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


@app.post("/api/logs/<int:log_id>/matlab")
def request_matlab_export(log_id):
    """Export a log: one flight, its flights or the whole log (``scope`` flight, flights or log; a log without
    flights only has the whole log). ``{"check": true}`` (or form/query ``check=1``) only reports the job id and
    status, as for flights, so MATLAB's pprz_fetch('log', n) and ml.fetch(log=n) keep a local copy until it would
    change."""
    matlab_export = matlab_module()
    con = conn()
    row = visible_log(con, log_id, MATLAB_LOG_COLUMNS)
    body = request.get_json(silent=True) or {}
    scope = body.get("scope")
    if scope not in MATLAB_SCOPES:
        return jsonify(error="scope must be flight, flights or log"), 400
    if problem := matlab_unsupported(row):
        return jsonify(error=problem), 409
    flights = all_flights = matlab_flights(con, log_id)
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
        job = submit_log_export(matlab_export, con, row, scope, flights, all_flights, check=check)
    except matlab_export.ExportError as error:
        return jsonify(error=str(error)), 503
    return jsonify(dict(matlab_job_json(job), log_id=log_id)), 200 if check else 202


@app.post("/api/flights/<int:flight_id>/matlab")
def request_flight_matlab_export(flight_id):
    """Export one flight by its logbook number (``/flight/<id>``) from that recording's own log, for scripts such as
    MATLAB's pprz_fetch. ``{"check": true}`` (or form/query ``check=1``) only reports the job id and status, so a
    client can keep a local copy until the export would change."""
    matlab_export = matlab_module()
    con = conn()
    found = con.execute("SELECT a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?",
                        (flight_id,)).fetchone()
    if found is None:
        abort(404)
    row = visible_log(con, found["log_id"], MATLAB_LOG_COLUMNS)
    if problem := matlab_unsupported(row):
        return jsonify(error=problem), 409
    all_flights = matlab_flights(con, row["id"])
    flights = [f for f in all_flights if f["id"] == flight_id]
    if not flights:
        return jsonify(error="This flight has no takeoff time to export."), 409
    check = (request.get_json(silent=True) or {}).get("check") is True or request.values.get("check") == "1"
    try:
        job = submit_log_export(matlab_export, con, row, "flight", flights, all_flights, check=check)
    except matlab_export.ExportError as error:
        return jsonify(error=str(error)), 503
    out = dict(matlab_job_json(job), log_id=row["id"], flight_id=flight_id)
    return jsonify(out), 200 if check else 202


@app.post("/api/flights/matlab")
def request_flights_matlab_export():
    """Export flights by their logbook numbers, one file per log, for scripts such as MATLAB's pprz_fetch.
    ``flight_ids`` (a list, or "1,3,4" as a form field) and ``scope``: ``selected`` (default) the given flights of
    each log, ``all`` every flight of those logs (not those judged ground, except the ones asked for), ``log`` the
    whole log of each. ``check`` only reports the job ids and their status, as /api/flights/<id>/matlab."""
    matlab_export = matlab_module()
    body = request.get_json(silent=True) or request.values
    raw = body.get("flight_ids")
    try:
        raw = [raw] if isinstance(raw, int) else raw.split(",") if isinstance(raw, str) else raw or []
        ids = [int(x) for x in raw if str(x).strip()]
    except (TypeError, ValueError):
        return jsonify(error="flight_ids must be flight numbers"), 400
    ids = list(dict.fromkeys(ids))
    scope = body.get("scope") or "selected"
    if not ids or len(ids) > 1000 or scope not in ("selected", "all", "log"):
        return jsonify(error="send 1 to 1000 flight_ids and scope selected, all or log"), 400
    check = body.get("check") in (True, "1", "true")
    con = conn()
    by_log = {}
    for fid in ids:
        found = con.execute("SELECT a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?",
                            (fid,)).fetchone()
        if found is None:
            return jsonify(error=f"no flight {fid}"), 404
        by_log.setdefault(found["log_id"], []).append(fid)
    exports = []
    for log_id, wanted in by_log.items():
        row = visible_log(con, log_id, MATLAB_LOG_COLUMNS)  # 404 for a log this user may not see
        if problem := matlab_unsupported(row):
            return jsonify(error=f"flight {wanted[0]}: {problem}"), 409
        all_flights = matlab_flights(con, log_id)
        flights = [f for f in all_flights if f["id"] in wanted or scope == "all" and f["verdict"] != "ground"]
        if scope != "log" and not flights:
            return jsonify(error=f"flight {wanted[0]} has no takeoff time to export"), 409
        try:
            job = submit_log_export(matlab_export, con, row, "log" if scope == "log" else "flights", flights,
                                    all_flights, check=check)
        except matlab_export.ExportError as error:
            return jsonify(error=str(error)), 503
        exports.append(dict(matlab_job_json(job), log_id=log_id, flight_ids=wanted, scope=scope))
    return jsonify(exports=exports), 200 if check else 202


@app.post("/api/matlab-bulk")
def request_matlab_bulk():
    """A .zip with one .mat per log for logbook entries selected in the browser. ``entries`` lists, per logbook
    entry, the flight ids of its recordings; the SD recording is exported when there is one, else the GCS one.
    Each log is an ordinary export (reused when the same flights were exported before)."""
    session_required()
    matlab_export = matlab_module()
    entries = (request.get_json(silent=True) or {}).get("entries")
    if not isinstance(entries, list) or not entries or not all(
            isinstance(e, list) and all(isinstance(i, int) for i in e) for e in entries):
        return jsonify(error="entries must be a non-empty list of flight id lists"), 400
    ids = sorted({i for e in entries for i in e})
    if len(ids) > 20 * MATLAB_BULK_MAX_LOGS:
        return jsonify(error="Too many flights selected."), 400
    con = conn()
    where, params = own_clause("l.")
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
            row = con.execute(f"SELECT {MATLAB_LOG_COLUMNS} FROM logs WHERE id=?", (best["log_id"],)).fetchone()
            logs[best["log_id"]] = row if not matlab_unsupported(row) else None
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
            all_flights = matlab_flights(con, log_id)
            job = submit_log_export(matlab_export, con, logs[log_id], "flights",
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
    job = export_jobs().bundle(bundle_id, sorted(logs), safe_filename(f"logbook_{len(picks)}_flights.zip"), parts)
    return jsonify(dict(matlab_job_json(job), flights=len(picks), logs=len(logs), skipped=skipped)), 202


def visible_export(job_id):
    """The export job, after re-checking that the user may still see its log (404 otherwise)."""
    if not re.fullmatch(r"[0-9a-f]{32}", job_id):
        abort(404)
    job = export_jobs().status(job_id) or export_jobs().bundle_status(job_id)  # an export or a .zip of several
    if job is None:
        abort(404)
    log_ids = job["log_id"] if isinstance(job["log_id"], list) else [job["log_id"]]
    con = conn()
    for log_id in log_ids:
        visible_log(con, log_id, "id")
    return job


@app.get("/api/matlab-exports/<job_id>")
def matlab_export_status(job_id):
    return jsonify(matlab_job_json(visible_export(job_id)))


@app.get("/api/matlab-exports/<job_id>/download")
def matlab_export_download(job_id):
    job = visible_export(job_id)
    if job["status"] != "ready":
        return jsonify(error="The export is not ready yet."), 409
    if request.args.get("attachments") == "1":  # the .mat files with the attachments of ?logs=&flights=&records=
        _, files, links = download_selection(conn())
        unique = unique_names()
        parts = export_jobs().bundle_files(job_id) if job.get("bundle") else \
            [(export_jobs().path(job_id), job["filename"])]
        entries = [(unique(name), path, False, 0) for path, name in parts]
        try:
            entries += attachment_entries(files, links, unique)
        except UnavailableFile as error:
            return jsonify(error=str(error)), 503
        name = posixpath.splitext(job["filename"])[0] + "_attachments.zip"
        headers = {"Content-Disposition": f'attachment; filename="{safe_filename(name)}"',
                   "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}
        return Response(stream_with_context(zip_stream(entries)), mimetype="application/zip", headers=headers)
    if job.get("bundle"):
        import matlab_export
        files = export_jobs().bundle_files(job_id)
        headers = {"Content-Disposition": f'attachment; filename="{job["filename"]}"', "Cache-Control": "no-store",
                   "X-Content-Type-Options": "nosniff"}
        return Response(stream_with_context(matlab_export.zip_stream(files)), mimetype="application/zip",
                        headers=headers)
    return send_file(export_jobs().path(job_id), mimetype="application/octet-stream", as_attachment=True,
                     download_name=job["filename"], conditional=True, max_age=0)


@app.get("/api/flights/<int:flight_id>/files")
def flight_files(flight_id):
    """The log a flight was recorded in and its original files (as /api/logs/<log>/download/<kind> names them),
    for clients that keep a local copy: ``sha256`` is the hash of the data file."""
    con = conn()
    found = con.execute("SELECT a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?",
                        (flight_id,)).fetchone()
    if found is None:
        abort(404)
    row = visible_log(con, found["log_id"], "id, name, sha256, log_type, data_path, log_path, size_bytes")
    files = [dict(kind=kind, name=safe_filename(Path(rel).name[:-3] if rel.endswith(".gz") else Path(rel).name),
                  url=f"/api/logs/{row['id']}/download/{kind}")
             for kind, rel in (("data", row["data_path"]), ("log", row["log_path"])) if rel]
    return jsonify(flight_id=flight_id, log_id=row["id"], name=row["name"], sha256=row["sha256"],
                   log_type=row["log_type"], size_bytes=row["size_bytes"], files=files)


@app.get("/api/logs/<int:log_id>/download/<kind>")
def download(log_id, kind):
    row = visible_log(conn(), log_id, "data_path, log_path")
    rel = row["data_path"] if kind == "data" else row["log_path"] if kind == "log" else None
    if not rel:
        abort(404)
    if not rel.endswith(".gz"):
        return jsonify(error="Uncompressed legacy storage is unsupported; delete and re-upload this test log."), 409
    headers = {"Content-Disposition": f'attachment; filename="{safe_filename(Path(rel).name[:-3])}"',
               "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"}
    response = storage.send_stored(STORAGE_DIR / rel, True, "application/octet-stream")
    response.headers.update(headers)
    return response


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
    where, params = flight_own_clause()
    flight_rows = []
    for flight_id in flights:
        row = con.execute("SELECT f.id, a.log_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
                          f" JOIN logs l ON l.id=a.log_id WHERE f.id=? AND {where}", (flight_id, *params)).fetchone()
        if row is None:
            abort(404)
        flight_rows.append(row)
    log_rows = [visible_log(con, log_id, "id, name, size_bytes, data_path, log_path")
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
        path = local_cache.file_path(f["path"], STORAGE_DIR, copy=False)
        if problem := storage.stored_file_problem(path):
            app.logger.error("Missing attachment %s (%s): %s", f["id"], path, problem)
            raise UnavailableFile(f"{f['filename']}: {storage.UNAVAILABLE}")
        entries.append((name, path, bool(f["compressed"]), 0))
        out.writerow([name[len("attachments/"):], f["size_bytes"], f["category"] or "", f["description"],
                      "; ".join(links[f["id"]])])
    entries.append((unique("attachments/attachments.csv"), index.getvalue().encode(), False, 6))
    return entries


@app.get("/api/downloads")
def download_size():
    """Sizes of a ZIP download (see download_selection), for its buttons."""
    log_rows, files, _ = download_selection(conn())
    return jsonify(logs=len(log_rows), log_bytes=sum(r["size_bytes"] or 0 for r in log_rows),
                   attachments=len(files), attachment_bytes=sum(f["size_bytes"] for f in files))


@app.get("/api/downloads/zip")
def download_zip():
    """One ZIP with whole logs, and with ?attachments=1 also their attachments in attachments/ (with an index,
    attachments.csv), streamed from storage. One log keeps its files at the top, several get a folder each."""
    con = conn()
    log_rows, files, links = download_selection(con)
    if any(not rel.endswith(".gz") for r in log_rows for rel in (r["data_path"], r["log_path"]) if rel):
        return jsonify(error="Uncompressed legacy storage is unsupported; delete and re-upload this test log."), 409
    entries, unique = [], unique_names()
    for r in log_rows:
        stem = safe_filename(posixpath.splitext(posixpath.basename(r["name"]))[0])
        folder = "" if len(log_rows) == 1 else f"{r['id']}_{stem}/"
        entries += [(unique(folder + posixpath.basename(rel)[:-3]), STORAGE_DIR / rel, True, 1)
                    for rel in (r["data_path"], r["log_path"]) if rel]
    if request.args.get("attachments") == "1" and files:
        try:
            entries += attachment_entries(files, links, unique)
        except UnavailableFile as error:
            return jsonify(error=str(error)), 503
    if len(log_rows) == 1:
        stem = safe_filename(posixpath.splitext(posixpath.basename(log_rows[0]["name"]))[0])
    else:
        stem = f"logs-{len(log_rows)}" if log_rows else "attachments"
    headers = {"Content-Disposition": f'attachment; filename="{stem}.zip"', "Cache-Control": "private, no-store",
               "X-Content-Type-Options": "nosniff"}
    return Response(stream_with_context(zip_stream(entries)), mimetype="application/zip", headers=headers)


@app.get("/api/logs/<int:log_id>/download")
def download_both(log_id):
    """Zip with the .data and .log file of a log."""
    row = visible_log(conn(), log_id, "name, data_path, log_path")
    if any(not rel.endswith(".gz") for rel in (row["data_path"], row["log_path"]) if rel):
        return jsonify(error="Uncompressed legacy storage is unsupported; delete and re-upload this test log."), 409
    files = [(posixpath.basename(rel)[:-3], STORAGE_DIR / rel, True, 1)
             for rel in (row["data_path"], row["log_path"]) if rel]
    if len(files) == 1:
        return download(log_id, "data")
    stem = posixpath.splitext(posixpath.basename(row["name"]))[0]
    headers = {"Content-Disposition": f'attachment; filename="{safe_filename(stem)}.zip"'}
    return Response(stream_with_context(zip_stream(files)), mimetype="application/zip", headers=headers)


# ---------------------------------------------------------------------------------------------------------------------
# Maintenance
# ---------------------------------------------------------------------------------------------------------------------
@app.post("/api/logs/<int:log_id>/reparse")
def reparse(log_id):
    con = conn()
    visible_log(con, log_id, "id")

    def queue_one():
        n = con.execute("UPDATE logs SET status='queued' WHERE id=? AND status IN ('done','error')", (log_id,)).rowcount
        con.commit()
        return n

    if db.retry_locked(queue_one, con):
        jobs.put(log_id)
        return jsonify(queued=[log_id])
    return jsonify(queued=[])


@app.post("/api/reparse-unknown-dates")
def reparse_unknown_dates():
    """Retry completed logs whose effective calendar date is still unknown."""
    admin_required()
    con = conn()
    where, params = list_clause()

    def queue_unknown():
        ids = []
        for row in con.execute(
                f"SELECT id, start_utc FROM logs WHERE {where} AND status='done'"
                " AND (date_override IS NULL OR date_override='')", params).fetchall():
            if clock_implausible(row["start_utc"]):
                changed = con.execute(
                    "UPDATE logs SET status='queued' WHERE id=? AND status='done'", (row["id"],)).rowcount
                if changed:
                    ids.append(row["id"])
        con.commit()
        return ids

    ids = db.retry_locked(queue_unknown, con)
    for log_id in ids:
        jobs.put(log_id)
    return jsonify(queued=ids)


@app.post("/api/reparse-outdated")
def reparse_outdated():
    """Queue every log parsed by another parser version than the installed one, and failed ones."""
    admin_required()
    version = parser_version()
    app.config["PARSER_VERSION"] = version
    con = conn()
    where, params = list_clause()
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
        jobs.put(i)
    return jsonify(queued=ids, parser_version=version)


@app.delete("/api/logs/<int:log_id>")
def delete_log(log_id):
    con = conn()
    row = visible_log(con, log_id, "sha256, status, project_id, uploaded_by")
    if not can_delete_log(con, row):
        return jsonify(error="you cannot delete logs in this project"), 403
    if row["status"] == "parsing":
        return jsonify(error="log is being parsed"), 409
    with db.write_lock:
        with con:
            con.execute("BEGIN IMMEDIATE")
            current = visible_log(con, log_id)
            if not can_delete_log(con, current):
                return jsonify(error="you cannot delete logs in this project"), 403
            if current["status"] == "parsing":
                return jsonify(error="log is being parsed"), 409
            try:  # flight records are kept for RETENTION_YEARS (retention.py)
                reason = retention.check_delete(log_kept_until(con, log_id), g.user, request.get_json(silent=True))
            except retention.RetentionError as exc:
                return jsonify(error=str(exc), kept_until=exc.kept_until), exc.status
            if reason:
                retention.record_deletion(con, "log", log_id, current["name"], deleted_log_snapshot(con, log_id),
                                          reason, g.user, now())
            con.execute("DELETE FROM logs WHERE id=?", (log_id,))
        attachments.prune(con, STORAGE_DIR)
    shutil.rmtree(STORAGE_DIR / row["sha256"][:2] / row["sha256"], ignore_errors=True)
    with contextlib.suppress(OSError):
        (STORAGE_DIR / row["sha256"][:2]).rmdir()  # only when empty
    return jsonify(deleted=log_id)


@app.get("/audit")
def audit_page():
    """Audit log (administrators): admin changes, deletions and qualification events; emails; module logs."""
    return send_from_directory(PAGES_DIR, "audit.html")


@app.get("/api/admin/audit")
def admin_audit_list():
    admin_required()
    a = request.args
    area = a.get("area", "")
    if area and area not in audit.AREAS:
        return jsonify(error="unknown area"), 400
    period = a.get("period", "90d")
    if period not in audit.PERIOD_DAYS:
        return jsonify(error="period must be 30d, 90d, year or all"), 400
    try:
        person = int(a["person"]) if a.get("person") else None
        offset = max(0, int(a.get("offset", 0)))
        limit = min(audit.PAGE_MAX, max(1, int(a.get("limit", 50))))
    except ValueError:
        return jsonify(error="person, offset and limit are numbers"), 400
    con = conn()
    result = audit.entries(con, area=area, person=person, query=(a.get("q") or "").strip()[:100], period=period,
                           offset=offset, limit=limit)
    people = [dict(r) for r in con.execute(
        "SELECT DISTINCT u.id, COALESCE(u.display_name,u.username) AS name FROM users u WHERE u.id IN"
        " (SELECT actor_id FROM admin_audit UNION SELECT deleted_by FROM deleted_records"
        " UNION SELECT actor_id FROM qualification_audit) ORDER BY name COLLATE NOCASE")]
    return jsonify(**result, people=people, areas=[dict(key=k, label=audit.AREA_LABEL[k]) for k in audit.AREAS])


@app.get("/api/admin/deleted-records")
def admin_deleted_records():
    """Logs and paper records an administrator deleted within the retention period: reason, who, when, snapshot."""
    admin_required()
    return jsonify(records=retention.deleted(conn()), retention_years=env_int("RETENTION_YEARS"))


attachments.register(app, lambda: conn(), STORAGE_DIR, session_required, now, env_int("ATTACHMENT_MAX_BYTES"),
                     office=env("OFFICE"), categories=parse_categories(env("ATTACHMENT_CATEGORIES")),
                     same_day=same_day_flights, flights_on=flights_on_dates, thumbs=DATA_DIR / "thumbs",
                     ffmpeg=env("FFMPEG"), staging=DATA_DIR / "incoming-attachments",
                     min_free=env_int("LOCAL_MIN_FREE_BYTES"))
qualifications.register(app, lambda: conn(), STORAGE_DIR, session_required,
                        history_items=lambda con, start: MODULES.collect("approval_history", con, start),
                        queue_items=lambda con, user: MODULES.collect("approval_queue", con, user))
tags.register(app, lambda: conn(), db.write_lock, admin_required)
training.register(app, lambda: conn(), DATA_DIR, session_required)
profiles.register(app, lambda: conn(), session_required, now, PAGES_DIR)
welcome.register(app, lambda: conn(), session_required, now, PAGES_DIR)
documents.register(app, lambda: conn(), STORAGE_DIR, PAGES_DIR)
safety.register(app, lambda: conn(), STORAGE_DIR, PAGES_DIR, session_required)
uas_zones.register(app, lambda: conn(), admin_required)
audit.register(app, lambda: conn(), now)  # after the sign-in hook (require_login): g.user is known
# Modules (LOGDB_MODULES, modules/): registered after the built-in routes, so they cannot take their paths
if config.retired()[0]:
    sys.exit("; ".join(config.retired()[0]))
modules.add_path(env("MODULES_PATH"))
MODULES = modules.Registry().load(app, modules.configured(env("MODULES")), PUBLIC_ENDPOINTS, conn=lambda: conn(),
                                  write_lock=db.write_lock, now=now, require_session=session_required,
                                  require_admin=admin_required, logbook_rows=lambda: logbook_rows(),
                                  logbook_unrelated=db.LOGBOOK_UNRELATED.update)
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
