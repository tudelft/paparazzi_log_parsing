"""Usage statistics per person for administrators (People, a person's Usage tab; Statistics, Usage tab).

Counts per week or month (UTC) come from two kinds of data:

- what the database already keeps with a person and a time (logs uploaded, paper records entered, files, qualification
  submissions, trainings passed, safety reports, approvals decided; modules add theirs with the "usage" hook), so these
  go back as far as the data does;
- `user_activity`, one row per person and UTC day they used the Web UI (sign-ins, pages opened, browser API requests
  and API-key requests that day), recorded by `note()` from the first deploy of this feature on.

`note()` counts in memory and writes at most once a minute per process (and at once for a person's first request of a
day in this process), so a request does not write the database; a restart loses at most the last minute's counts.
"""
import threading
from time import monotonic  # bound here: a test that mocks time.monotonic for one request keeps its values
from datetime import date, datetime, timedelta, timezone

FIELDS = ("sign_ins", "pages", "requests", "key_requests")
FLUSH_S = 60

_lock = threading.Lock()
_buffer = {}      # (user_id, day) -> [sign_ins, pages, requests, key_requests]
_written = set()  # (user_id, day) this process has written at least once
_last_flush = [0.0]

# Metrics from the database: (key, label, help, SQL selecting (user_id, UTC time or day, count) with ? ? = start, end
# as YYYY-MM-DD; the time is compared as text, so a day or a full timestamp both work.
ACTIVITY = "SELECT user_id, day, {col} FROM user_activity WHERE {col}>0 AND day>=? AND day<?"
SQL_METRICS = [
    ("active_days", "Active days", "Days the person used the Web UI (signed in, opened a page or used an API key)",
     "SELECT user_id, day, 1 FROM user_activity WHERE day>=? AND day<?"),
    ("sign_ins", "Sign-ins", "Sign-ins with TU Delft or a password (a browser session lasts days)",
     ACTIVITY.format(col="sign_ins")),
    ("pages", "Pages opened", "Pages of the Web UI opened in a browser", ACTIVITY.format(col="pages")),
    ("key_requests", "Script requests", "Requests with an API key (Python package, MATLAB, upload scripts)",
     ACTIVITY.format(col="key_requests")),
    ("uploads", "Logs uploaded", "Log files uploaded, including a file someone else had uploaded before",
     "SELECT uploaded_by, uploaded_at, 1 FROM logs WHERE uploaded_by IS NOT NULL AND uploaded_at>=? AND uploaded_at<?"
     " UNION ALL SELECT user_id, uploaded_at, 1 FROM log_uploaders WHERE uploaded_at>=? AND uploaded_at<?"),
    ("paper_records", "Paper records", "Paper records entered",
     "SELECT created_by, created_at, 1 FROM flight_records WHERE created_by IS NOT NULL AND created_at>=? AND created_at<?"),
    ("files", "Files", "Files attached to flights, logs, aircraft, projects or locations",
     "SELECT uploaded_by, uploaded_at, 1 FROM attachments WHERE uploaded_by IS NOT NULL"
     " AND uploaded_at>=? AND uploaded_at<?"),
    ("qualifications", "Qualifications", "Licences and qualifications submitted (by the person or for them)",
     "SELECT COALESCE(submitted_by, user_id), submitted_at, 1 FROM qualification_submissions"
     " WHERE submitted_at>=? AND submitted_at<?"),
    ("trainings", "Trainings passed", "Trainings passed (the latest pass of each training)",
     "SELECT user_id, passed_at, 1 FROM training_progress WHERE passed_at>=? AND passed_at<?"),
    ("safety_reports", "Safety reports", "Danger, incident and accident reports filed",
     "SELECT reporter_id, created_at, 1 FROM safety_reports WHERE reporter_id IS NOT NULL"
     " AND created_at>=? AND created_at<?"),
    ("approvals", "Approvals decided", "Qualifications and training extensions approved or rejected",
     "SELECT reviewed_by, reviewed_at, 1 FROM qualification_submissions WHERE reviewed_by IS NOT NULL"
     " AND reviewed_at>=? AND reviewed_at<?"
     " UNION ALL SELECT decided_by, decided_at, 1 FROM training_extensions WHERE decided_by IS NOT NULL"
     " AND decided_at>=? AND decided_at<?"),
]
FLIGHT_METRICS = [("flights", "Flights as PIC", "Flights as PIC, as the logbook counts them (paper records too)"),
                  ("flight_hours", "Flight hours as PIC", "Flight time as PIC, in hours")]


# --- recording
def note(user_id, field, connect, day=None):
    """Count one `field` (FIELDS) for a person today and write the counts when due (see the module docstring).
    `connect()` gives the database connection; a busy database keeps the counts for the next write."""
    day = day or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    key = (user_id, day)
    with _lock:
        counts = _buffer.setdefault(key, [0, 0, 0, 0])
        counts[FIELDS.index(field)] += 1
        due = key not in _written or monotonic() - _last_flush[0] >= FLUSH_S
    if due:
        flush(connect())


def flush(con):
    """Write the counted activity (added to what other processes wrote)."""
    with _lock:
        rows = list(_buffer.items())
        _buffer.clear()
        _last_flush[0] = monotonic()
    if not rows:
        return
    try:
        con.executemany(
            "INSERT INTO user_activity (user_id, day, sign_ins, pages, requests, key_requests) VALUES (?,?,?,?,?,?)"
            " ON CONFLICT(user_id, day) DO UPDATE SET sign_ins=sign_ins+excluded.sign_ins, pages=pages+excluded.pages,"
            " requests=requests+excluded.requests, key_requests=key_requests+excluded.key_requests",
            [(uid, day, *counts) for (uid, day), counts in rows
             if con.execute("SELECT 1 FROM users WHERE id=?", (uid,)).fetchone()])  # not a just-deleted account
        con.commit()
    except Exception:  # busy or locked: keep the counts for the next write
        con.rollback()
        with _lock:
            for key, counts in rows:
                kept = _buffer.setdefault(key, [0, 0, 0, 0])
                for i, n in enumerate(counts):
                    kept[i] += n
        return
    with _lock:
        _written.update(key for key, _ in rows)
        if len(_written) > 50_000:  # old days are never asked again
            today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
            _written.intersection_update({k for k in _written if k[1] == today})


def merge(con, source_id, target_id):
    """Add a merged account's activity to the account it is merged into (app.merge_accounts)."""
    con.execute(
        "INSERT INTO user_activity (user_id, day, sign_ins, pages, requests, key_requests)"
        " SELECT ?, day, sign_ins, pages, requests, key_requests FROM user_activity WHERE user_id=?"
        " ON CONFLICT(user_id, day) DO UPDATE SET sign_ins=sign_ins+excluded.sign_ins, pages=pages+excluded.pages,"
        " requests=requests+excluded.requests, key_requests=key_requests+excluded.key_requests",
        (target_id, source_id))
    con.execute("DELETE FROM user_activity WHERE user_id=?", (source_id,))


# --- periods
PERIODS = {"week": 104, "month": 60}  # most periods one answer covers


def bucket(day, period):
    """The period a YYYY-MM-DD day falls in: its month (YYYY-MM) or the Monday of its ISO week (YYYY-MM-DD)."""
    if period == "month":
        return day[:7]
    d = date.fromisoformat(day[:10])
    return (d - timedelta(days=d.weekday())).isoformat()


def periods(period, count, today=None):
    """The last `count` periods up to the current one, oldest first, and the [start, end) days they cover."""
    today = today or datetime.now(timezone.utc).date()
    if period == "month":
        keys = []
        y, m = today.year, today.month
        for _ in range(count):
            keys.append(f"{y:04d}-{m:02d}")
            y, m = (y - 1, 12) if m == 1 else (y, m - 1)
        keys.reverse()
        y, m = today.year, today.month
        end = date(y + 1, 1, 1) if m == 12 else date(y, m + 1, 1)
        return keys, keys[0] + "-01", end.isoformat()
    monday = today - timedelta(days=today.weekday())
    keys = [(monday - timedelta(weeks=i)).isoformat() for i in range(count - 1, -1, -1)]
    return keys, keys[0], (monday + timedelta(weeks=1)).isoformat()


# --- counting
def metrics(module_metrics=()):
    """[{key, label, help}] in display order: activity, flights, then the other actions (modules' after them)."""
    sql = [dict(key=k, label=lbl, help=h) for k, lbl, h, _ in SQL_METRICS]
    mods = [dict(key=m["key"], label=m["label"], help=m.get("help", "")) for m in module_metrics]
    return sql[:4] + [dict(key=k, label=lbl, help=h) for k, lbl, h in FLIGHT_METRICS] + sql[4:] + mods


def count(con, period, start, end, flight_rows, module_metrics=(), user_id=None):
    """{metric key: {user_id: {period: n}}} for [start, end). `flight_rows`: logbook entries (app.logbook_rows) with
    their day (`day`), PIC account id (`pic`), flight count and seconds; `module_metrics`: dicts of the "usage" hook."""
    out = {}
    sources = [(k, sql) for k, _, _, sql in SQL_METRICS] + [(m["key"], m["sql"]) for m in module_metrics]
    for key, sql in sources:
        per = out.setdefault(key, {})
        for uid, at, n in con.execute(sql, (start, end) * (sql.count("?") // 2)):
            if uid is None or (user_id is not None and uid != user_id) or not at:
                continue
            p = bucket(at, period)
            cell = per.setdefault(uid, {})
            cell[p] = cell.get(p, 0) + (n or 0)
    flights, hours = out.setdefault("flights", {}), out.setdefault("flight_hours", {})
    for f in flight_rows:
        uid, day = f["pic"], f["day"]
        if uid is None or not (start <= day < end) or (user_id is not None and uid != user_id):
            continue
        p = bucket(day, period)
        flights.setdefault(uid, {})[p] = flights.setdefault(uid, {}).get(p, 0) + f["flights"]
        hours.setdefault(uid, {})[p] = hours.setdefault(uid, {}).get(p, 0) + f["seconds"] / 3600
    for uid, cells in hours.items():
        for p in cells:
            cells[p] = round(cells[p], 1)
    return out


def recorded_since(con):
    """The first day of recorded activity (user_activity), or None before anything was recorded."""
    return con.execute("SELECT MIN(day) FROM user_activity").fetchone()[0]
