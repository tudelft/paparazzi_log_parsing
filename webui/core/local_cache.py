"""Local copies of files on the log storage, which is often a slow network share.

Every flight path file is copied (they are small), and attachments with their PDF previews up to a size limit
(LOGDB_CACHE_GB): first the files of flights of the last LOGDB_CACHE_DAYS days, newest first (only those up to
LOGDB_CACHE_PREFILL_MAX_GB: a few long videos would fill it), and files opened or uploaded lately.
The share stays the real storage: files are written there as before and only copied here, so backups and a rebuilt
server need nothing from this cache. A stored file never changes (a new parse or upload gets a new name), so a copy
never goes stale; copies of files that are gone are removed by the sweep.

A copy's modification time is its rank: the flight's date when it was copied for a recent flight, the time it was
last opened otherwise. When the cache is full, the lowest rank goes first. The cache is only on when the log storage
is on another disk than WEB_DATA (on the same disk it would only take space).
"""
import os
import queue
import shutil
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

PATHS, FILES = "paths", "files"
SWEEP_EVERY_S = 6 * 3600
TOUCH_AFTER_S = 3600  # an opened copy's rank is raised at most once an hour
STATE = {"on": False, "share": None, "dir": None, "limit": 0, "days": 365, "min_free": 0, "prefill_max": 10**9,
         "swept_at": None, "sweep_seconds": None, "error": None, "sweeping": False}
_lock = threading.Lock()   # the size bookkeeping of FILES
_wanted = queue.Queue()    # attachment files opened from the share: copy them for the next time
_started = False


def configure(share, local_dir, limit_bytes, days, min_free=0, prefill_max=10**9, force=False):
    """Set up the cache; on only when the share is on another device than local_dir (or with force, for tests)."""
    share, local_dir = Path(share), Path(local_dir)
    on = force
    if not on:
        try:
            on = os.stat(share).st_dev != os.stat(local_dir.parent).st_dev
        except OSError:
            on = False
    if on:
        try:
            local_dir.mkdir(parents=True, exist_ok=True)  # the free-space check before each copy needs it
        except OSError:
            on = False
    STATE.update(on=on, share=share, dir=local_dir, limit=max(0, int(limit_bytes)), days=max(0, int(days)),
                 min_free=max(0, int(min_free)), prefill_max=max(0, int(prefill_max)))
    return on


def _local(area, rel):
    return STATE["dir"] / area / rel


def _room(size):
    """Whether the local disk keeps its headroom after writing `size` bytes."""
    try:
        return shutil.disk_usage(STATE["dir"]).free - size > STATE["min_free"]
    except OSError:
        return False


def _write(target, data=None, source=None, rank=None):
    """Write a copy atomically (from bytes or a file), with modification time `rank` (epoch seconds) when given."""
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        if source is not None:
            shutil.copyfile(source, tmp)
        else:
            tmp.write_bytes(data)
        if rank is not None:
            os.utime(tmp, (rank, rank))
        os.replace(tmp, target)
    finally:
        tmp.unlink(missing_ok=True)


# Flight paths: every file, no limit.
def read_paths(rel, share=None):
    """The bytes of a flight path file: the local copy, else from the share (and copied for the next time)."""
    if STATE["on"]:
        try:
            return _local(PATHS, rel).read_bytes()
        except OSError:
            pass
    data = (Path(share or STATE["share"]) / rel).read_bytes()
    if STATE["on"] and _room(len(data)):
        try:
            _write(_local(PATHS, rel), data)
        except OSError:
            pass
    return data


def put_paths(rel, data):
    """A path file just written to the share: keep the local copy straight away."""
    if STATE["on"] and _room(len(data)):
        try:
            _write(_local(PATHS, rel), data)
        except OSError:
            pass


def drop_paths(rel):
    if STATE["on"] and rel:
        _local(PATHS, rel).unlink(missing_ok=True)


# Attachments and PDF previews: up to the limit.
def file_path(rel, share, copy=True):
    """The path to read an attachment or preview from: its local copy (its rank raised, as it was opened now), else
    the one on `share`, and then (with copy) it is copied in the background for the next time."""
    if not STATE["on"] or not STATE["limit"]:
        return Path(share) / rel
    local = _local(FILES, rel)
    try:
        st = local.stat()
        if time.time() - st.st_mtime > TOUCH_AFTER_S:
            os.utime(local)
        return local
    except OSError:
        if copy:
            _wanted.put(rel)
        return Path(share) / rel


def put_file(rel):
    """A file just stored on the share (an upload or a new preview): copy it in the background."""
    if STATE["on"] and STATE["limit"]:
        _wanted.put(rel)


def adopt(rel, local):
    """A file just stored on the share whose identical local copy (the staged upload) is at hand: move it into the
    cache instead of copying it back from the share. The local file is gone afterwards in any case."""
    local = Path(local)
    try:
        if STATE["on"] and STATE["limit"] and local.stat().st_size <= STATE["limit"]:
            target = _local(FILES, rel)
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.replace(local, target)  # same disk: a rename
            except OSError:
                _write(target, source=local)
            os.utime(target)  # ranked as opened now
            _trim()
    except OSError:
        pass
    finally:
        local.unlink(missing_ok=True)


def drop_file(rel):
    if STATE["on"] and rel:
        _local(FILES, rel).unlink(missing_ok=True)


def _copy_file(rel, rank=None, trim=True):
    """Copy one attachment or preview from the share, then (with trim) trim the cache to its limit. False when it does
    not fit."""
    source = STATE["share"] / rel
    try:
        size = source.stat().st_size
    except OSError:
        return False
    if size > STATE["limit"] or not _room(size):
        return False
    try:
        _write(_local(FILES, rel), source=source, rank=rank)
    except OSError:
        return False
    if trim:
        _trim()
    return True


def _files():
    """[(rank, size, path)] of the copies in FILES."""
    out = []
    root = STATE["dir"] / FILES
    for folder, _, names in os.walk(root):
        for name in names:
            p = Path(folder) / name
            if name.startswith("."):  # an interrupted copy
                if time.time() - p.stat().st_mtime > 3600:
                    p.unlink(missing_ok=True)
                continue
            try:
                st = p.stat()
            except OSError:
                continue
            out.append((st.st_mtime, st.st_size, p))
    return out


def _trim():
    """Remove the lowest-ranked copies until the cache is within its limit."""
    with _lock:
        files = sorted(_files(), key=lambda f: f[0])
        total = sum(f[1] for f in files)
        for _, size, p in files:
            if total <= STATE["limit"]:
                break
            p.unlink(missing_ok=True)
            total -= size


def usage():
    """{paths: {files, bytes}, files: {files, bytes, limit}} of the local copies, or None when the cache is off."""
    if not STATE["on"]:
        return None
    out = {}
    for area in (PATHS, FILES):
        n = b = 0
        for folder, _, names in os.walk(STATE["dir"] / area):
            for name in names:
                if not name.startswith("."):
                    try:
                        b += (Path(folder) / name).stat().st_size
                        n += 1
                    except OSError:
                        pass
        out[area] = {"files": n, "bytes": b}
    out[FILES]["limit"] = STATE["limit"]
    out["days"] = STATE["days"]
    return out


def _epoch(text):
    try:
        return datetime.strptime(text[:19].replace(" ", "T"), "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp()
    except (TypeError, ValueError):
        try:
            return datetime.strptime(text[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp()
        except (TypeError, ValueError):
            return None


def sweep(con):
    """Copy the missing path files (newest logs first) and remove copies of path files that are gone; then fill the
    attachment cache with the files of recent flights (newest first) and the files opened lately, within the limit,
    and remove copies of files that are gone."""
    # Paths
    wanted = [r[0] for r in con.execute(
        "SELECT paths_file FROM logs WHERE paths_file IS NOT NULL"
        " ORDER BY COALESCE(date_override, start_utc, uploaded_at) DESC")]
    keep = set(wanted)
    for rel in wanted:
        if not _local(PATHS, rel).is_file():
            try:
                read_paths(rel)
            except OSError:
                pass
    for folder, _, names in os.walk(STATE["dir"] / PATHS):
        for name in names:
            p = Path(folder) / name
            if p.relative_to(STATE["dir"] / PATHS).as_posix() not in keep and not name.startswith("."):
                p.unlink(missing_ok=True)
    if not STATE["limit"]:
        shutil.rmtree(STATE["dir"] / FILES, ignore_errors=True)
        return
    # Attachments: the date of each file is its newest linked flight, log or paper record, else its upload
    since = (datetime.now(timezone.utc) - timedelta(days=STATE["days"])).strftime("%Y-%m-%d")
    rows = con.execute(
        "SELECT a.path, a.sha256, a.filename, a.stored_bytes, a.uploaded_at,"
        " COALESCE(MAX(COALESCE(f.takeoff_utc, l.date_override, l.start_utc, r.date)), a.uploaded_at) AS day"
        " FROM attachments a JOIN attachment_links k ON k.attachment_id=a.id AND k.superseded_by IS NULL"
        " LEFT JOIN flights f ON f.id=k.flight_id LEFT JOIN logs l ON l.id=k.log_id"
        " LEFT JOIN flight_records r ON r.id=k.record_id GROUP BY a.id").fetchall()
    known = {r["path"] for r in con.execute("SELECT path FROM attachments")}
    known |= {f"previews/{r['sha256']}.pdf" for r in con.execute("SELECT DISTINCT sha256 FROM attachments")}
    have = {p.relative_to(STATE["dir"] / FILES).as_posix(): (rank, size, p) for rank, size, p in _files()}
    uploaded = {r["path"]: _epoch(r["uploaded_at"]) or 0 for r in rows}
    for rel, (rank, size, p) in list(have.items()):
        # gone; or a large file copied ahead of time (ranked by its flight, so before its upload) and never opened
        if rel not in known or (size > STATE["prefill_max"] and rank < uploaded.get(rel, 0)):
            p.unlink(missing_ok=True)
            del have[rel]
    # rank everything (copies by their rank, recent files not copied yet by their date) and keep the best that fit
    candidates = [(rank, size, rel, True) for rel, (rank, size, _) in have.items()]
    for r in rows:
        if (r["day"] or "") < since:
            continue
        rank = _epoch(r["day"]) or 0
        if r["path"] not in have and (r["stored_bytes"] or 0) <= STATE["prefill_max"]:
            candidates.append((rank, r["stored_bytes"] or 0, r["path"], False))
        if r["filename"].lower().endswith(".docx"):
            rel = f"previews/{r['sha256']}.pdf"
            if rel not in have:
                try:
                    candidates.append((rank, (STATE["share"] / rel).stat().st_size, rel, False))
                except OSError:
                    pass
    total = 0
    for rank, size, rel, present in sorted(candidates, key=lambda c: -c[0]):
        if total + size <= STATE["limit"]:
            if present or _copy_file(rel, rank, trim=False):  # the sweep keeps its own total
                total += size
        elif present:
            _local(FILES, rel).unlink(missing_ok=True)


def start(connect):
    """The cache thread: a sweep a minute after start and every few hours, and copies of the files opened from the
    share in between."""
    global _started
    if _started or not STATE["on"]:
        return
    _started = True

    def loop():
        import logging
        next_sweep = time.time() + 60
        while True:
            try:
                rel = _wanted.get(timeout=max(1, next_sweep - time.time()))
                if not _local(FILES, rel).is_file():
                    _copy_file(rel)
                continue
            except queue.Empty:
                pass
            except Exception:  # noqa: BLE001 - one bad copy must not stop the thread
                logging.getLogger(__name__).exception("local cache copy failed")
                continue
            con = None
            t0 = time.time()
            STATE["sweeping"] = True
            try:
                con = connect()
                sweep(con)
                STATE.update(error=None)
            except Exception as exc:  # noqa: BLE001
                STATE.update(error=str(exc)[:200])
                logging.getLogger(__name__).exception("local cache sweep failed")
            finally:
                if con is not None:
                    con.close()
                STATE.update(sweeping=False, swept_at=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                             sweep_seconds=round(time.time() - t0, 1))
                next_sweep = time.time() + SWEEP_EVERY_S

    threading.Thread(target=loop, daemon=True, name="local-cache").start()
