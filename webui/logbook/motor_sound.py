"""Media sync: does the motor sound of an onboard video fit the motor power in the log at another time?

Trimmed exports of some cameras keep the start time of the whole recording, so they play minutes out of step. Their
sound tells: the loudness of the video is compared with the motor power of the flights it is linked to, at every
possible start. The result is only a suggestion in the Sync dialog; no time is changed here.

One background thread does this, one video at a time: the sound of a video is read once (ffmpeg at low priority, the
loudness kept in `attachment_sound`), and compared again only when its flights or their clock change.
"""
import gzip
import json
import logging
import math
import re
import shutil
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from core import db, local_cache, storage
from logbook import media

log = logging.getLogger(__name__)

STEP_S = 0.5            # loudness and power are compared in steps of this length
RATE = 8000             # the sound is read in mono at this sample rate
FLOOR_DB = -100.0       # digital silence
MIN_OVERLAP_S = 60      # at least this much of the video must lie in the log (and half of the shorter of the two)
MIN_SCORE = 0.7         # a match is clear from this correlation, ...
MIN_LEAD = 2            # ... when every start further away than NEAR_S leaves this many times more unexplained (1 - r)
NEAR_S = 15
MIN_SOUND_DB = 0.5      # an overlap where the sound (standard deviation) ...
MIN_POWER = 0.03        # ... or the power (log10: 7%) hardly changes proves nothing
GAP_S = 5               # gaps in the power up to this long are bridged
SHIFT_S = 3             # a suggestion is made when it moves the video by more than this
MAX_AUDIO_S = 6 * 3600
READ_TIMEOUT_S = 3600
MAX_COMPRESSED = 200 * 2**20  # a gzip-stored video is unpacked to a temporary copy first; skip bigger ones
EVERY_S = 300           # look for new videos, also without wake()
CHUNK = 4 << 20

# Where the motor power is found in a Paparazzi log, best first: (message, fields to multiply, command). A field can
# have more names (older and newer pprzlink). Units do not matter: the power is compared relative to its own maximum.
# A command is counted from its lowest value.
SOURCES = (
    ("ENERGY", (("power",),), False),
    ("ENERGY", (("voltage", "bat"), ("current", "amps")), False),
    ("BAT", (("voltage",), ("amps",)), False),
    ("ESC_TELEMETRY", (("voltage",), ("current",)), False),
    ("ESC", (("power",),), False),
    ("ESC", (("bat_volts", "motor_volts"), ("amps",)), False),
    ("ESC_TELEMETRY", (("rpm",),), False),
    ("ESC", (("rpm",),), False),
    ("ROTORCRAFT_CMD", (("cmd_thrust",),), True),
    ("ACTUATORS", (("values",),), True),
)

_wake = threading.Event()


class NoAudio(ValueError):
    """The video has no sound."""


def wake():
    """A video may be new: look now instead of at the next round."""
    _wake.set()


# ---- The sound
def loudness(source, ffmpeg):
    """The loudness [dB] of a video's first audio track per STEP_S. Raises NoAudio or ValueError."""
    import numpy as np
    nice = shutil.which("nice")
    # the first channel only: 360° cameras write layouts ffmpeg cannot mix down
    command = [*([nice, "-n", "19"] if nice else []), ffmpeg, "-nostdin", "-v", "error", "-threads", "1",
               "-protocol_whitelist", "file", "-i", str(source), "-map", "0:a:0", "-vn", "-sn", "-dn",
               "-t", str(MAX_AUDIO_S), "-af", "pan=mono|c0=c0", "-ar", str(RATE), "-f", "s16le", "pipe:1"]
    size = int(RATE * STEP_S) * 2
    levels = []
    with tempfile.TemporaryFile() as errors:
        try:
            run = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=errors)
        except OSError as exc:
            raise ValueError("ffmpeg could not be started") from exc
        timer = threading.Timer(READ_TIMEOUT_S, run.kill)
        timer.start()
        try:
            with run.stdout:
                while len(block := run.stdout.read(size)) == size:
                    rms = math.sqrt(float(np.mean(np.square(np.frombuffer(block, "<i2") / 32768.0))))
                    levels.append(max(FLOOR_DB, 20 * math.log10(rms)) if rms > 0 else FLOOR_DB)
            code = run.wait()
        finally:
            timer.cancel()
            if run.poll() is None:
                run.kill()
                run.wait()
        if code:
            errors.seek(0)
            if b"matches no streams" in errors.read(1 << 16):
                raise NoAudio("no sound in the video")
            raise ValueError("ffmpeg could not read the sound")
    return np.array(levels)


def read_loudness(source, compressed, size_bytes, ffmpeg):
    """loudness() of one stored video."""
    if not compressed:
        return loudness(source, ffmpeg)
    if size_bytes > MAX_COMPRESSED:
        raise ValueError("stored compressed and too large to read")
    with tempfile.TemporaryDirectory(prefix="logdb-sound-") as tmp:
        copy = Path(tmp) / "source"
        with open(copy, "wb") as out:
            for chunk in storage.chunks(source, compressed=True):
                out.write(chunk)
        return loudness(copy, ffmpeg)


def pack(levels):
    """Loudness as one byte per step (half dB below full scale)."""
    import numpy as np
    return np.round(np.clip(levels, FLOOR_DB, 0) * -2).astype("uint8").tobytes()


def unpack(blob):
    import numpy as np
    return np.frombuffer(blob, "uint8") / -2.0


# ---- The motor power
def _open(path):
    return gzip.open(path, "rb") if str(path).endswith(".gz") else open(path, "rb")


def _numbers(token):
    """A logged value: one number, or an array (1,2,3)."""
    return [float(v) for v in token.split(b",") if v]


def log_fields(log_path):
    """{message: [field names]} of the messages in SOURCES, from the protocol in the .log file ({} without one)."""
    from logbook import matlab_export
    with _open(log_path) as f:
        text = f.read().decode("utf-8", "replace")
    try:
        messages, _ = matlab_export.parse_protocol(text)
    except matlab_export.ExportError:
        return {}
    return {name: [f["name"] for f in messages[name]["fields"]] for name in {s[0] for s in SOURCES} if name in messages}


def log_power(data_path, log_path, ac_id):
    """The motor power of one aircraft in a Paparazzi log: (time of the first step [s, log time], log10 of the power
    per STEP_S with NaN where unknown, message), or None when the log has no motor data that says anything."""
    fields = log_fields(log_path)
    wanted = {}  # message -> [(source number, columns)], with the column of `age` for stale ESC values
    for number, (name, factors, _) in enumerate(SOURCES):
        columns = [next((fields[name].index(f) for f in names if f in fields[name]), None) for names in factors] \
            if name in fields else [None]
        if None not in columns:
            wanted.setdefault(name.encode(), []).append((number, columns))
    if not wanted:
        return None
    age = fields["ESC_TELEMETRY"].index("age") if "age" in fields.get("ESC_TELEMETRY", ()) else None
    line = re.compile(rb"^([0-9.]+) %d (%s) ([^\r\n]*)" % (int(ac_id), b"|".join(wanted)), re.M)
    sums = [{} for _ in SOURCES]  # source -> {step: [sum, count]}: the mean over a step, and over the motors

    def read(block):
        for found in line.finditer(block):
            values = found[3].split()
            try:
                step = int(float(found[1]) / STEP_S)
                old = {i for i, a in enumerate(_numbers(values[age])) if a >= 255} \
                    if age is not None and found[2] == b"ESC_TELEMETRY" else ()
                for number, columns in wanted[found[2]]:
                    for i, parts in enumerate(zip(*(_numbers(values[c]) for c in columns))):
                        value = math.prod(parts)
                        if i not in old and math.isfinite(value):
                            entry = sums[number].setdefault(step, [0.0, 0])
                            entry[0] += value
                            entry[1] += 1
            except (ValueError, IndexError):
                continue  # a damaged line

    rest = b""
    with _open(data_path) as f:
        while chunk := f.read(CHUNK):
            end = chunk.rfind(b"\n") + 1
            if not end:
                rest += chunk
                continue
            read(rest + chunk[:end])
            rest = chunk[end:]
            time.sleep(0.005)  # web requests first
    read(rest)
    for (name, _, command), found in zip(SOURCES, sums):
        series = power_series({k: total / n for k, (total, n) in found.items()}, command)
        if series:
            return (*series, name)
    return None


def power_series(means, command=False):
    """{step: power} as (time of the first step, log10 of the power per step; gaps up to GAP_S bridged, longer ones
    NaN), or None when it is too short or never changes."""
    import numpy as np
    if len(means) < 2:
        return None
    steps = np.array(sorted(means))
    values = np.array([means[k] for k in steps])
    if steps[-1] - steps[0] > 7 * 86400 / STEP_S:
        return None  # a broken clock
    if command:
        values = values - np.percentile(values, 1)
    top = np.percentile(values, 99)
    if not top > 0:
        return None
    values = np.log10(np.maximum(values / top, 0.01))  # below 1% of full power the motors are off
    grid = np.arange(steps[0], steps[-1] + 1)
    series = np.interp(grid, steps, values)
    for a, b in zip(steps[:-1], steps[1:]):
        if b - a > GAP_S / STEP_S:
            series[a + 1 - steps[0]:b - steps[0]] = np.nan
    known = series[~np.isnan(series)]
    if len(known) * STEP_S < MIN_OVERLAP_S or np.std(known) < MIN_POWER:
        return None
    return float(steps[0] * STEP_S), series


# ---- The comparison
def correlation(levels, power):
    """The correlation of loudness and power for every start of the video on the power's steps: (first start, array),
    NaN where they overlap too little or one hardly changes there."""
    import numpy as np
    known = ~np.isnan(power)
    n, m = len(levels), int(known.sum())
    a = levels - levels.mean()
    b = np.where(known, power - power[known].mean(), 0.0)
    ones, mask = np.ones(n), known.astype(float)

    def total(x, y):  # sum of x (of the power) times y (of the sound) for each start
        return np.correlate(x, y, "full")
    count = np.maximum(total(mask, ones), 1e-9)
    mean_a, mean_b = total(mask, a) / count, total(b, ones) / count
    var_a = total(mask, a * a) / count - mean_a ** 2
    var_b = total(b * b, ones) / count - mean_b ** 2
    enough = ((count >= max(MIN_OVERLAP_S / STEP_S, 0.5 * min(n, m)) - 0.5)
              & (var_a > MIN_SOUND_DB ** 2)
              & (var_b > MIN_POWER ** 2))
    r = np.full(len(count), np.nan)
    r[enough] = ((total(b, a) / count - mean_a * mean_b)[enough] / np.sqrt(var_a[enough] * var_b[enough]))
    return -(n - 1), r


def match(levels, powers):
    """The best start of a video over the power of its flights' logs, powers: [(start UTC [s], series)]:
    dict(start, score, next), `next` the best score more than NEAR_S away in any of them; None when nothing can be
    compared."""
    import numpy as np
    if len(levels) * STEP_S < MIN_OVERLAP_S or np.std(levels) < MIN_SOUND_DB:
        return None
    starts, scores = [], []
    for start, power in powers:
        first, r = correlation(levels, power)
        starts.append(start + (first + np.arange(len(r))) * STEP_S)
        scores.append(r)
    if not starts:
        return None
    starts, scores = np.concatenate(starts), np.concatenate(scores)
    if np.isnan(scores).all():
        return None
    best = int(np.nanargmax(scores))
    far = scores[(np.abs(starts - starts[best]) > NEAR_S) & ~np.isnan(scores)]
    return dict(start=float(starts[best]), score=float(scores[best]), next=float(far.max()) if len(far) else 0.0)


def clear(found):
    """High, and clearly better than elsewhere. Not a fixed lead: motors going on and off give a broad peak, so next
    to 0.99 a start 20 s away can still score 0.88, while next to 0.75 a 0.6 is a real rival."""
    score, rival = found["score"], max(found["next"], 0)
    return score >= MIN_SCORE and score - rival >= 0.05 and 1 - rival >= MIN_LEAD * (1 - score)


# ---- The background work
def linked_flights(con, attachment_id):
    """The flights a video is linked to, itself or by their log (current versions only), with what their clock
    depends on."""
    return [list(r) for r in con.execute(
        "SELECT DISTINCT f.id, l.start_utc, l.date_override, l.parser_version FROM attachment_links x"
        " JOIN flights f ON f.id=x.flight_id OR f.aircraft_id IN (SELECT id FROM aircraft WHERE log_id=x.log_id)"
        " JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
        " WHERE x.attachment_id=? AND x.superseded_by IS NULL ORDER BY f.id", (attachment_id,))]


def waiting(con):
    """[(attachment row, its flights as JSON)] of the onboard videos not compared yet with the flights they have now,
    newest first. Not those synced by hand, without sound or that could not be read."""
    rows = con.execute(
        "SELECT a.id, a.path, a.compressed, a.size_bytes, s.levels, s.flights, s.result FROM attachment_media m"
        " JOIN attachments a ON a.id=m.attachment_id LEFT JOIN attachment_sound s ON s.attachment_id=a.id"
        " WHERE m.kind IN ('video','video360') AND m.origin='onboard' AND m.synced_by IS NULL"
        " AND m.probe_error IS NULL AND COALESCE(s.result, '') <> 'no-audio' ORDER BY a.id DESC").fetchall()
    found = []
    for row in rows:
        flights = linked_flights(con, row["id"])
        key = json.dumps(flights)
        if flights and key != row["flights"]:
            found.append((row, key))
    return found


def compare(levels, flights):
    """(result, match or None, message) of a video with the flights' motor_log dicts. A match must touch a flight."""
    powers, sources, read = [], [], {}
    for f in flights:
        found, key = None, (f["data"], f["ac_id"])
        if f["log"]:
            if read.get(key):
                continue  # another flight of a log that is in already
            if key not in read:
                read[key] = log_power(f["data"], f["log"], f["ac_id"])
            found = read[key]
        if found is None and f["power"]:  # other formats: battery power on the flight's path
            means = {}
            for t, value in f["power"]:
                means.setdefault(int(t / STEP_S), []).append(value)
            series = power_series({k: sum(v) / len(v) for k, v in means.items()})
            found = (*series, "battery") if series else None
        if found:
            powers.append((f["base"] + found[0], found[1]))
            sources.append(found[2])
    if not powers:
        return "no-motor", None, None
    found = match(levels, powers)
    if not found:
        return "unclear", None, sources[0]
    end = found["start"] + len(levels) * STEP_S
    touches = any(found["start"] < f["end"] and end > f["start"] for f in flights)
    return "match" if clear(found) and touches else "unclear", found, sources[0]


def check(con, row, key, root, ffmpeg, motor_log, stamp):
    """Compare one video and keep the result, also an unclear or failed one. False when a file could not be reached
    (perhaps a share that is away for a moment): tried again later."""
    path = local_cache.file_path(row["path"], root, copy=False)
    if row["levels"] is None and storage.stored_file_problem(path):
        return False
    levels, found, source, error = row["levels"], None, None, None
    try:
        flights = [f for f in (motor_log(con, fid) for fid, *_ in json.loads(key)) if f]
        if any(f["log"] and storage.stored_file_problem(p) for f in flights for p in (f["data"], f["log"])):
            return False  # before the sound is read, which takes a while
        if levels is None:
            levels = pack(read_loudness(path, row["compressed"], row["size_bytes"], ffmpeg))
        result, found, source = compare(unpack(levels), flights)
    except NoAudio:
        result = "no-audio"
    except Exception as exc:  # kept, so one odd file is not read again at every round
        log.exception("comparing the motor sound of attachment %s failed", row["id"])
        result, error = "error", str(exc)[:200]
    start = media.iso(datetime.fromtimestamp(found["start"], timezone.utc)) if found else None
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        con.execute("INSERT OR REPLACE INTO attachment_sound(attachment_id,levels,flights,result,start_utc,score,"
                    "next_score,source,error,checked_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS"
                    " (SELECT 1 FROM attachments WHERE id=?)",
                    (row["id"], levels, key, result, start, found and found["score"], found and found["next"], source,
                     error, stamp(), row["id"]))
    return True


def suggestion(con, m, origin, start):
    """What flight_media says about a video (its attachment_media row, onboard/ground, effective start): the offset
    that fits its motor sound and how far that moves it (None without a time now); None without a suggestion."""
    if m["kind"] == "photo" or origin != "onboard" or m["synced_by"] is not None:
        return None
    row = con.execute("SELECT result, start_utc FROM attachment_sound WHERE attachment_id=?",
                      (m["attachment_id"],)).fetchone()
    fits = media.epoch(row["start_utc"]) if row is not None and row["result"] == "match" else None
    if fits is None or (start is not None and abs(fits - start) <= SHIFT_S):
        return None
    return dict(offset_s=round(fits - (media.epoch(m["meta_start_utc"]) or 0), 3),
                shift_s=round(fits - start, 3) if start is not None else None)


def start(connection, root, ffmpeg, motor_log, stamp):
    """The background thread; `motor_log(con, flight_id)`: where a flight's log is and how its clock runs."""
    if not ffmpeg:
        return

    def loop():
        while True:
            _wake.clear()
            try:
                con = connection()
                for row, key in waiting(con):
                    db.activity.what = f"comparing the motor sound of attachment {row['id']}"
                    check(con, row, key, Path(root), ffmpeg, motor_log, stamp)
                    time.sleep(1)
            except Exception:
                log.exception("comparing motor sound failed")
            finally:
                db.activity.what = None
            _wake.wait(EVERY_S)
    threading.Thread(target=loop, daemon=True, name="motor-sound").start()
