"""Media sync: at what start does the motor sound of a video fit the log?

Trimmed exports of some cameras keep the start time of the whole recording, so they play minutes out of step, and the
clock of a phone is a second or two off. The sound tells. Where the log has the speed of the motors, the pitch of the
propellers is compared with it: that is exact to about 0.05 s, also for a phone on the ground. Else the loudness of an
onboard video is compared with the motor power, which is exact to about a second. The result is only a suggestion in
the Sync dialog; no time is changed here.

One background thread does this, one video at a time: the sound of a video is read once (ffmpeg at low priority; the
loudness and the strongest tones are kept in `attachment_sound`), and compared again only when its flights or their
clock change.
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
import zlib
from array import array
from datetime import datetime, timezone
from pathlib import Path

from core import db, local_cache, storage
from logbook import media

log = logging.getLogger(__name__)

FINE_S = 0.1            # loudness and tones are kept per step of this length
STEP_S = 0.5            # loudness and power are compared in steps of this length, then shifted by FINE_S
RATE = 8000             # the sound is read in mono at this sample rate
FLOOR_DB = -100.0       # digital silence
MIN_OVERLAP_S = 60      # at least this much of the video must lie in the log (and half of the shorter of the two)
MIN_SCORE = 0.7         # a match is clear from this correlation, ...
MIN_LEAD = 2            # ... when every start further away than NEAR_S leaves this many times more unexplained (1 - r)
NEAR_S = 15
LOUD_CLEAR_S = 240      # in a shorter video one takeoff or landing is as loud as another: never clear
MAYBE = (0.6, 1.5)      # not clear, but worth a look in the Sync dialog, from this correlation and lead
MIN_SOUND_DB = 0.5      # an overlap where the sound (standard deviation) ...
MIN_POWER = 0.03        # ... or the power (log10: 7%) hardly changes proves nothing
GAP_S = 5               # gaps in the power up to this long are bridged
SHIFT_S = {"pitch": 0.1, "loudness": 0.5}  # a suggestion moves the video by more than this, and than 2x its own error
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

# The tones (pitch). Window of the spectrum, its range, and how many peaks are kept per FINE_S.
WINDOW = 2048
TONE_HZ = RATE / WINDOW
TONE_BINS = (12, 512)   # 47 to 2000 Hz
TONES = 20
TONE_LEVEL = 0.3        # a peak is this much (ln) above the spectrum around it
# Where the speed of the motors is found: (message, its fields, field with the motor number). Arrays have all motors.
SPEED_FIELDS = re.compile(r"rpm|rpm_obs_\w+|esc_\d+_rpm")
SPEED_SOURCES = ("ESC_TELEMETRY", "ESC", "BEBOP_ACTUATORS", "ACTUATORS_T4_IN")
BLACKBOX_SPEED = re.compile(r"^(omega|eRPM)\[(\d+)\]$")  # Blackbox: rad/s, 100 electrical rpm
BLACKBOX_STEP_S = 0.01  # its speeds are kept this often (logged at up to some kHz)
SPEED_GAP_S = 3         # the speed is interpolated over gaps up to this long
# The logged speed can be in rpm, 10 or 100 rpm, or electrical rpm (7 pole pairs), and the propellers can have 2 to 6
# blades: the combination that gives the tones that are there counts, when it is in the range of propellers.
SPEED_UNITS = (1, 10, 100, 1 / 7)
BLADES = (2, 3, 4, 5, 6)
BLADE_HZ = (40, 700)
HARMONICS = (1, 2, 3, 4)
SOUND_MS = 340.0        # speed of sound [m/s]
OWN_S = 10              # the time of a ground video is looked for this near its own time
PITCH_FINE_S = 0.025
PART_S = 20             # the video is cut in parts of about this length (PARTS at least and at most) ...
PARTS = (3, 12)
PART_SPAN_S = 3         # ... that each look for their own best start this near the one found, ...
PART_NEAR_S = 0.15      # ... and agree with it when theirs is this near
PART_SHARE = 0.75       # a match is clear when this share of the parts agree (MIN_PARTS at least) ...
MIN_PARTS = 3
PITCH_LEAD = 1.5        # ... and it stands out from the usual score this many times more than every start ...
PITCH_NEAR_S = 1        # ... further away than this
PITCH_SCORE = 0.04      # ... and this share of the expected tones is there, above chance
PITCH_MAYBE = (0.5, 1.2, 0.02)  # worth a look in the Sync dialog from this share of the parts, lead and score

_wake = threading.Event()
_asked = set()          # attachments somebody waits for in the Sync dialog: compared first
_busy = None            # the attachment that is compared now


class NoAudio(ValueError):
    """The video has no sound."""


def wake():
    """A video may be new: look now instead of at the next round."""
    _wake.set()


# ---- The sound
def tones(samples):
    """The strongest peaks in the spectrum per FINE_S of sound (mono, -1 to 1): uint16 array (steps, TONES) of bins of
    TONE_HZ, 0 for none. Step i is the sound around i * FINE_S + WINDOW / 2 / RATE."""
    import numpy as np
    hop = int(RATE * FINE_S)
    count = max(0, (len(samples) - WINDOW) // hop + 1)
    found = np.zeros((count, TONES), "uint16")
    if not count:
        return found
    low, high = TONE_BINS
    frames = np.lib.stride_tricks.sliding_window_view(samples, WINDOW)[::hop][:count] * np.hanning(WINDOW)
    level = np.log(np.abs(np.fft.rfft(frames, axis=1))[:, max(0, low - 21):high + 21] + 1e-6)
    level = np.pad(level, ((0, 0), (max(0, 21 - low), 0)), "edge")
    total = np.cumsum(np.pad(level, ((0, 0), (1, 0))), axis=1)
    level = level[:, 20:-20] - (total[:, 41:] - total[:, :-41]) / 41  # above the 41 bins around it
    peak = (level[:, 1:-1] > level[:, :-2]) & (level[:, 1:-1] >= level[:, 2:]) & (level[:, 1:-1] > TONE_LEVEL)
    strength = np.where(peak, level[:, 1:-1], 0)
    best = np.argpartition(-strength, TONES, axis=1)[:, :TONES]
    found[:] = np.where(np.take_along_axis(strength, best, axis=1) > 0, best + low, 0)
    return np.sort(found, axis=1)


def sound(source, ffmpeg):
    """(loudness [dB] per FINE_S, tones()) of a video's first audio track. Raises NoAudio or ValueError."""
    import numpy as np
    nice = shutil.which("nice")
    # The first channel only: 360° cameras write layouts ffmpeg cannot mix down. A track that starts later than the
    # picture, or has gaps, is filled with silence: the sound then has the time of the picture.
    command = [*([nice, "-n", "19"] if nice else []), ffmpeg, "-nostdin", "-v", "error", "-threads", "1",
               "-protocol_whitelist", "file", "-i", str(source), "-map", "0:a:0", "-vn", "-sn", "-dn",
               "-t", str(MAX_AUDIO_S), "-af", f"pan=mono|c0=c0,aresample={RATE}:async=1:first_pts=0",
               "-f", "s16le", "pipe:1"]
    hop = int(RATE * FINE_S)
    block = 100 * hop
    levels, peaks = [], []
    with tempfile.TemporaryFile() as errors:
        try:
            run = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=errors)
        except OSError as exc:
            raise ValueError("ffmpeg could not be started") from exc
        timer = threading.Timer(READ_TIMEOUT_S, run.kill)
        timer.start()
        try:
            with run.stdout:
                rest = np.zeros(0, "float32")  # the end of the last block, for the windows that run on
                while data := run.stdout.read(2 * block):
                    new = np.frombuffer(data[:len(data) // 2 * 2], "<i2").astype("float32") / 32768
                    whole = new[:len(new) // hop * hop].reshape(-1, hop)
                    rms = np.sqrt(np.mean(np.square(whole), axis=1))
                    levels.append(np.maximum(FLOOR_DB, 20 * np.log10(np.maximum(rms, 1e-9))))
                    rest = np.concatenate([rest, new])
                    peaks.append(tones(rest))
                    rest = rest[len(peaks[-1]) * hop:]
                    time.sleep(0.002)  # web requests first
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
    if not levels:
        raise NoAudio("no sound in the video")
    return np.concatenate(levels), np.concatenate(peaks)


def read_sound(source, compressed, size_bytes, ffmpeg):
    """sound() of one stored video."""
    if not compressed:
        return sound(source, ffmpeg)
    if size_bytes > MAX_COMPRESSED:
        raise ValueError("stored compressed and too large to read")
    with tempfile.TemporaryDirectory(prefix="logdb-sound-") as tmp:
        copy = Path(tmp) / "source"
        with open(copy, "wb") as out:
            for chunk in storage.chunks(source, compressed=True):
                out.write(chunk)
        return sound(copy, ffmpeg)


def pack(levels, peaks):
    """(loudness as a byte per step, half dB below full scale; tones compressed) for `attachment_sound`."""
    import numpy as np
    return (np.round(np.clip(levels, FLOOR_DB, 0) * -2).astype("uint8").tobytes(),
            zlib.compress(np.asarray(peaks, "<u2").T.tobytes(), 6))


def unpack(levels, peaks):
    import numpy as np
    return (np.frombuffer(levels, "uint8") / -2.0,
            np.frombuffer(zlib.decompress(peaks), "<u2").reshape(TONES, -1).T)


# ---- The motors in the log
def _open(path):
    return gzip.open(path, "rb") if str(path).endswith(".gz") else open(path, "rb")


def _numbers(token):
    """A logged value: one number, or an array (1,2,3)."""
    return [float(v) for v in token.split(b",") if v]


def log_fields(log_path):
    """{message: [field names]} of the messages in SOURCES and SPEED_SOURCES, from the protocol in the .log file
    ({} without one)."""
    from logbook import matlab_export
    with _open(log_path) as f:
        text = f.read().decode("utf-8", "replace")
    try:
        messages, _ = matlab_export.parse_protocol(text)
    except matlab_export.ExportError:
        return {}
    return {name: [f["name"] for f in messages[name]["fields"]]
            for name in {s[0] for s in SOURCES} | set(SPEED_SOURCES) if name in messages}


def log_motors(data_path, log_path, ac_id):
    """The motors of one aircraft in a Paparazzi log, in log time: dict(power, power_source, speeds, speed_source).
    `power`: {step of FINE_S: mean power} of the best source that says anything, `speeds`: [(times, speeds)] per motor;
    None where the log does not have it."""
    fields = log_fields(log_path)
    wanted = {}  # message -> [(source number, columns)], with the column of `age` for stale ESC values
    for number, (name, factors, _) in enumerate(SOURCES):
        columns = [next((fields[name].index(f) for f in names if f in fields[name]), None) for names in factors] \
            if name in fields else [None]
        if None not in columns:
            wanted.setdefault(name.encode(), []).append((number, columns))
    turning = {}  # message -> columns of the motor speed
    for name in SPEED_SOURCES:
        columns = [i for i, f in enumerate(fields.get(name, ())) if SPEED_FIELDS.fullmatch(f)]
        if columns:
            turning[name.encode()] = columns
    if not wanted and not turning:
        return dict(power=None, power_source=None, speeds=None, speed_source=None)
    age = fields["ESC_TELEMETRY"].index("age") if "age" in fields.get("ESC_TELEMETRY", ()) else None
    motor = fields["ESC"].index("motor_id") if "motor_id" in fields.get("ESC", ()) else None
    line = re.compile(rb"^([0-9.]+) %d (%s) ([^\r\n]*)" % (int(ac_id), b"|".join({**wanted, **turning})), re.M)
    sums = [{} for _ in SOURCES]  # source -> {step: [sum, count]}: the mean over a step, and over the motors
    speeds = {name: {} for name in turning}  # message -> {motor: ([times], [speeds])}

    def read(block):
        for found in line.finditer(block):
            values = found[3].split()
            try:
                t = float(found[1])
                step = int(t / FINE_S)
                ages = _numbers(values[age]) if age is not None and found[2] == b"ESC_TELEMETRY" else ()
                old = {i for i, a in enumerate(ages) if a >= 255}
                for number, columns in wanted.get(found[2], ()):
                    for i, parts in enumerate(zip(*(_numbers(values[c]) for c in columns))):
                        value = math.prod(parts)
                        if i not in old and math.isfinite(value):
                            entry = sums[number].setdefault(step, [0.0, 0])
                            entry[0] += value
                            entry[1] += 1
                if found[2] in turning:
                    first = int(values[motor]) if motor is not None and found[2] == b"ESC" else 0
                    for i, value in enumerate(v for c in turning[found[2]] for v in _numbers(values[c])):
                        if i in old or not math.isfinite(value):
                            continue
                        times, series = speeds[found[2]].setdefault(first + i, (array("d"), array("f")))
                        measured = t - (ages[i] / 100 if i < len(ages) else 0)
                        if not times or measured - times[-1] >= FINE_S / 2:  # often enough
                            times.append(measured)
                            series.append(abs(value))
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
    result = dict(power=None, power_source=None, speeds=None, speed_source=None)
    for (name, _, command), found in zip(SOURCES, sums):
        means = {k: total / n for k, (total, n) in found.items()}
        if command and means:  # counted from its lowest value
            import numpy as np
            lowest = float(np.percentile(list(means.values()), 1))
            means = {k: v - lowest for k, v in means.items()}
        if power_series(means):
            result.update(power=means, power_source=name)
            break
    for name, motors in speeds.items():
        found = [(times, series) for times, series in motors.values() if len(times) > 1 and max(series) > 0]
        if found:
            result.update(speeds=found, speed_source=name.decode())
            break
    return result


class _Speed:
    """The Blackbox columns with the motor speed: INDIFlight's omega[i], Betaflight's eRPM[i]."""
    def __contains__(self, name):
        return BLACKBOX_SPEED.match(name) is not None or name == "time"


def blackbox_motors(data_path, base, decoder):
    """The motor speeds of a Betaflight/INDIFlight Blackbox log (.gz), as log_motors() gives them (speeds only), in
    rpm: INDIFlight's omega (rad/s) or Betaflight's eRPM (100 electrical rpm, `motor_poles`). Of the log in the file
    whose clock starts at `base` (a whole number of days off when the date was set by hand), or the only one."""
    from logbook import mav_parse
    result = dict(power=None, power_source=None, speeds=None, speed_source=None)
    found = []  # (start epoch, source, {motor: ([times], [rpm])})
    with tempfile.TemporaryDirectory(prefix="motor-sound-") as tmp:
        path = Path(tmp) / "log.bfl"
        with gzip.open(data_path, "rb") as src, open(path, "wb") as out:
            shutil.copyfileobj(src, out)
        for headers, rows in mav_parse._blackbox_row_streams(path, decoder, _Speed()):
            poles = float(headers.get("motor_poles") or 14)
            motors, t0, last = {}, None, None
            for n, row in enumerate(rows):
                if n % 20000 == 0:
                    time.sleep(0.005)  # web requests first
                try:
                    t = float(row["time"]) / 1e6
                except (KeyError, ValueError):
                    continue
                t0 = t if t0 is None else t0
                if last is not None and t - last < BLACKBOX_STEP_S:
                    continue
                last = t
                for name, value in row.items():
                    match = BLACKBOX_SPEED.match(name)
                    if not match or value in ("", None):
                        continue
                    scale = 60 / (2 * math.pi) if match[1] == "omega" else 100 / (poles / 2)
                    times, speeds = motors.setdefault((match[1], int(match[2])), ([], []))
                    times.append(t - t0)
                    speeds.append(float(value) * scale)
            for source in ("omega", "eRPM"):
                series = [v for (name, _), v in sorted(motors.items()) if name == source]
                series = [(times, speeds) for times, speeds in series if len(times) > 1 and max(speeds) > 0]
                if series:
                    found.append((mav_parse._blackbox_epoch(headers), source, series))
                    break
    for epoch, source, series in found:
        apart = (epoch - base) % 86400 if epoch is not None else None
        if len(found) == 1 or apart is not None and min(apart, 86400 - apart) < 1:
            result.update(speeds=series, speed_source=source)
            break
    return result


def power_series(means, step=STEP_S):
    """{step of FINE_S: power} as (time of the first step, log10 of the power per `step` seconds; gaps up to GAP_S
    bridged, longer ones NaN), or None when it is too short or never changes."""
    import numpy as np
    if step != FINE_S:
        steps = {}
        for k, v in means.items():
            steps.setdefault(int(k * FINE_S / step + 1e-6), []).append(v)
        means = {k: sum(v) / len(v) for k, v in steps.items()}
    if len(means) < 2:
        return None
    steps = np.array(sorted(means))
    values = np.array([means[k] for k in steps])
    if steps[-1] - steps[0] > 7 * 86400 / step:
        return None  # a broken clock
    top = np.percentile(values, 99)
    if not top > 0:
        return None
    values = np.log10(np.maximum(values / top, 0.01))  # below 1% of full power the motors are off
    grid = np.arange(steps[0], steps[-1] + 1)
    series = np.interp(grid, steps, values)
    for a, b in zip(steps[:-1], steps[1:]):
        if b - a > GAP_S / step:
            series[a + 1 - steps[0]:b - steps[0]] = np.nan
    known = series[~np.isnan(series)]
    if len(known) * step < MIN_OVERLAP_S or np.std(known) < MIN_POWER:
        return None
    return float(steps[0] * step), series


# ---- The comparison of loudness and power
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


def coarse(levels):
    """The loudness per STEP_S."""
    import numpy as np
    n = round(STEP_S / FINE_S)
    return 10 * np.log10(np.mean(10 ** (levels[:len(levels) // n * n].reshape(-1, n) / 10), axis=1))


def refine(levels, start, power):
    """(start, error) of a match() in steps of FINE_S: `levels` per FINE_S, `power` the (start UTC, series) per FINE_S
    of that log. The error is how far parts of the video are from it."""
    import numpy as np
    smooth = np.convolve(levels, np.ones(5) / 5, "same")
    first = round((start - power[0]) / FINE_S)

    def best(a, b, near, span):
        scores = {}
        for shift in range(near - span, near + span + 1):
            at = np.arange(a, b) + first + shift
            ok = (at >= 0) & (at < len(power[1]))
            x, y = smooth[a:b][ok], power[1][at[ok]]
            known = ~np.isnan(y)
            if known.sum() >= 0.8 * (b - a) and np.std(x[known]) > MIN_SOUND_DB and np.std(y[known]) > MIN_POWER:
                scores[shift] = np.corrcoef(x[known], y[known])[0, 1]
        return max(scores, key=scores.get) if scores else None
    n, span = len(levels), round(2 / FINE_S)
    inside = max(0, -first), min(n, len(power[1]) - first)
    whole = best(*inside, 0, span)
    if whole is None:
        return start, 2.0
    edges = np.linspace(*inside, max(2, min(6, int((inside[1] - inside[0]) * FINE_S / MIN_OVERLAP_S))) + 1).astype(int)
    parts = [v - whole for v in (best(a, b, whole, span) for a, b in zip(edges[:-1], edges[1:])) if v is not None]
    return (power[0] + (first + whole) * FINE_S,
            max(0.25, float(np.mean(np.abs(parts))) * FINE_S) if len(parts) > 1 else 1.0)


def match(levels, powers):
    """The best start of a video over the power of its flights' logs, powers: [(start UTC [s], series)]:
    dict(start, score, next, log), `next` the best score more than NEAR_S away in any of them, `log` the number of the
    one it fits; None when nothing can be compared."""
    import numpy as np
    if len(levels) * STEP_S < MIN_OVERLAP_S or np.std(levels) < MIN_SOUND_DB:
        return None
    starts, scores, logs = [], [], []
    for start, power in powers:
        first, r = correlation(levels, power)
        starts.append(start + (first + np.arange(len(r))) * STEP_S)
        scores.append(r)
        logs.append(np.full(len(r), len(logs)))
    if not starts:
        return None
    starts, scores, logs = np.concatenate(starts), np.concatenate(scores), np.concatenate(logs)
    if np.isnan(scores).all():
        return None
    best = int(np.nanargmax(scores))
    far = scores[(np.abs(starts - starts[best]) > NEAR_S) & ~np.isnan(scores)]
    return dict(start=float(starts[best]), score=float(scores[best]), next=float(far.max()) if len(far) else 0.0,
                log=int(logs[best]))


def clear(found):
    """High, and clearly better than elsewhere. Not a fixed lead: motors going on and off give a broad peak, so next
    to 0.99 a start 20 s away can still score 0.88, while next to 0.75 a 0.6 is a real rival."""
    score, rival = found["score"], max(found["next"], 0)
    return score >= MIN_SCORE and score - rival >= 0.05 and 1 - rival >= MIN_LEAD * (1 - score)


def maybe_loud(found):
    return found["score"] >= MAYBE[0] and 1 - max(found["next"], 0) >= MAYBE[1] * (1 - found["score"])


# ---- The comparison of pitch and motor speed
def heard(speeds, track=None, place=None):
    """The motor speeds as heard at `place` (lat, lon, height or None) on the ground: (time of the first step, array
    (motors, steps of FINE_S), NaN where unknown). `track`: the aircraft's [(log time, lat, lon, height)]. The sound is
    late by the distance (0.3 s per 100 m) and its pitch changes with the approach (Doppler). Onboard: no `track`."""
    import numpy as np
    first = min(times[0] for times, _ in speeds)
    grid = np.arange(first, max(times[-1] for times, _ in speeds) + 1, FINE_S)
    sent, doppler = grid, 1.0
    if track:
        t, lat, lon, height = np.array([[v if v is not None else np.nan for v in p] for p in track], float).T
        low = height[0] if place[2] is None else place[2]
        up = np.nan_to_num(height - low)
        away = np.sqrt(((lat - place[0]) * 111195) ** 2
                       + ((lon - place[1]) * 111195 * math.cos(math.radians(place[0]))) ** 2 + up ** 2)
        away = np.interp(grid, t, away)
        away = np.convolve(np.pad(away, 10, "edge"), np.ones(21) / 21, "valid")  # over 2 s: GPS steps are no speed
        sent = np.interp(grid, grid + away / SOUND_MS, grid)
        doppler = 1 + np.interp(sent, grid, np.gradient(away, FINE_S)) / SOUND_MS
    result = np.empty((len(speeds), len(grid)), "float32")
    for row, (times, values) in zip(result, speeds):
        times, values = np.asarray(times), np.asarray(values, float)
        after = np.searchsorted(times, sent).clip(1, len(times) - 1)
        row[:] = np.interp(sent, times, values, np.nan, np.nan) / doppler
        row[(times[after] - times[after - 1] > SPEED_GAP_S) | (row <= 0)] = np.nan
    return first, result


def blade_factors(speeds):
    """The possible blade frequencies [Hz] per unit of the logged speed."""
    import numpy as np
    running = speeds[np.isfinite(speeds)]
    if not len(running):
        return []
    usual = np.median(running[running > 0.3 * np.percentile(running, 95)])
    return [f for f in sorted({unit * blades / 60 for unit in SPEED_UNITS for blades in BLADES})
            if BLADE_HZ[0] <= usual * f <= BLADE_HZ[1]]


class Pitch:
    """The tones of one video against the motor speeds of one log (first, speeds of heard(), in UTC)."""

    def __init__(self, peaks):
        import numpy as np
        self.count = len(peaks)
        step, _ = np.nonzero(peaks)
        tone = peaks[peaks > 0].astype(int)
        present = np.zeros((self.count, TONE_BINS[1] + 2), "float32")  # 1 at a peak, less next to it
        for shift, weight in ((-1, 0.6), (1, 0.6), (0, 1.0)):
            present[step, tone + shift] = np.maximum(present[step, tone + shift], weight)
        self.present = present - present.mean(axis=0)  # a steady tone says nothing about the time

    def everywhere(self, first, speeds, factor, own=None):
        """(starts UTC, scores) for every start (near `own`) in steps of FINE_S: the mean of `present` where the motors
        say there is a tone; NaN where video and running motors overlap too little. One FFT per tone."""
        import numpy as np
        steps, total = speeds.shape[1], self.count + speeds.shape[1]
        size = 1 << math.ceil(math.log2(total))
        when, tone = self.lines(speeds, factor)
        order = np.argsort(tone, kind="stable")
        when, tone = when[order], tone[order]
        edges = np.searchsorted(tone, np.arange(TONE_BINS[1] + 2))
        spectrum = np.zeros(size // 2 + 1, complex)
        for k in range(*TONE_BINS):
            if edges[k + 1] > edges[k]:
                expected = np.bincount(when[edges[k]:edges[k + 1]], minlength=steps)
                spectrum += np.fft.rfft(expected, size) * np.conj(np.fft.rfft(self.present[:, k], size))
                time.sleep(0.0005)  # web requests first
        shifts = np.arange(-(self.count - 1), steps)
        sums = np.fft.irfft(spectrum, size)[shifts]
        lines = np.concatenate([[0], np.cumsum(np.bincount(when, minlength=steps))])
        counts = lines[np.clip(shifts + self.count, 0, steps)] - lines[np.clip(shifts, 0, steps)]
        starts = first + shifts * FINE_S - WINDOW / 2 / RATE
        if own is not None:
            near = np.abs(starts - own) <= OWN_S
            starts, sums, counts = starts[near], sums[near], counts[near]
        enough = counts >= max(1, 0.3 * counts.max(initial=0))
        return starts, np.where(enough, sums / np.maximum(counts, 1), np.nan)

    @staticmethod
    def lines(speeds, factor):
        """(step, tone) of every tone the motors make."""
        import numpy as np
        when, tone = [], []
        for row in speeds:
            for harmonic in HARMONICS:
                at = row * (factor * harmonic / TONE_HZ)
                step = np.flatnonzero((at > TONE_BINS[0]) & (at < TONE_BINS[1] - 1))
                when.append(step)
                tone.append(np.round(at[step]).astype(int))
        return np.concatenate(when), np.concatenate(tone)

    def near(self, first, speeds, factor, starts, steps):
        """Sum and number of the tones of the given steps of the video, for each of `starts`: array (starts, 2)."""
        import numpy as np
        rows, result = speeds * (factor / TONE_HZ), np.zeros((len(starts), 2))
        for k, start in enumerate(starts):
            at = (start + steps * FINE_S + WINDOW / 2 / RATE - first) / FINE_S
            low = np.floor(at).astype(int)
            ok = (low >= 0) & (low < rows.shape[1] - 1)
            part, low = (at - low)[ok], low[ok]
            base = rows[:, low] * (1 - part) + rows[:, low + 1] * part
            for harmonic in HARMONICS:
                tone = base * harmonic
                use = (tone > TONE_BINS[0]) & (tone < TONE_BINS[1] - 1)
                step = np.broadcast_to(steps[ok], tone.shape)[use]
                tone = tone[use]
                below = tone.astype(int)
                more = tone - below
                result[k] += (np.sum(self.present[step, below] * (1 - more) + self.present[step, below + 1] * more),
                              len(step))
        return result


def _score(sums):
    import numpy as np
    return sums[:, 0] / np.maximum(sums[:, 1], 1)


def match_pitch(peaks, logs, own=None):
    """The best start of a video by the pitch of the motors. logs: [(first step UTC, speeds)] of heard(). `own`: only
    within OWN_S of this start. dict(start, score, next, lead, agree, parts, error, log), or None when nothing can be
    compared: `score` and `next` are the share of expected tones that are there, above chance; `agree` of the `parts`
    of the video find the same start; `error` is how far they are from it."""
    import numpy as np
    if len(peaks) < 2 * MIN_PARTS / FINE_S:
        return None
    pitch, best = Pitch(peaks), None
    for number, (first, speeds) in enumerate(logs):
        for factor in blade_factors(speeds):
            starts, scores = pitch.everywhere(first, speeds, factor, own)
            known = ~np.isnan(scores)
            if known.sum() < 3 * PITCH_NEAR_S / FINE_S:
                continue
            usual = float(np.median(scores[known]))
            top = int(np.nanargmax(scores))
            far = scores[known & (np.abs(starts - starts[top]) > PITCH_NEAR_S)]
            found = dict(start=float(starts[top]), score=float(scores[top]) - usual, log=number, factor=factor,
                         next=max(float(far.max()) - usual, 1e-6) if len(far) else 1e-6)
            if best is None or found["score"] > best["score"]:
                best = found
    if best is None or best["score"] <= 0:
        return None
    first, speeds = logs[best["log"]]
    factor = best.pop("factor")
    best["lead"] = best["score"] / best["next"]
    every = np.arange(0, pitch.count, max(1, pitch.count // 12000))  # enough of a long video
    fine = best["start"] + np.arange(-8, 9) * PITCH_FINE_S
    best["start"] = float(fine[np.argmax(_score(pitch.near(first, speeds, factor, fine, every)))])
    # each part on its own: only the part of the video where the motors run counts
    heard_at = np.round((best["start"] + every * FINE_S + WINDOW / 2 / RATE - first) / FINE_S).astype(int)
    ok = (heard_at >= 0) & (heard_at < speeds.shape[1])
    ok[ok] = np.isfinite(speeds[:, heard_at[ok]]).any(axis=0)
    every = every[ok]
    amount = len(every) * FINE_S * max(1, pitch.count // 12000)
    offsets = np.arange(-PART_SPAN_S, PART_SPAN_S + 1e-6, 2 * PITCH_FINE_S)
    parts = []
    for steps in np.array_split(every, min(PARTS[1], max(PARTS[0], int(amount / PART_S)))):
        if len(steps) >= 2 / FINE_S:
            parts.append(offsets[np.argmax(_score(pitch.near(first, speeds, factor, best["start"] + offsets, steps)))])
        time.sleep(0.002)
    close = [abs(p) for p in parts if abs(p) <= PART_NEAR_S]
    best.update(parts=len(parts), agree=len(close), error=max(PITCH_FINE_S, float(np.mean(close))) if close else 1.0)
    return best


def clear_pitch(found):
    """The parts of the video agree, no other start fits nearly as well, and the motors are really heard: in a short
    video far away, three parts can agree by chance."""
    return (found["agree"] >= max(MIN_PARTS, PART_SHARE * found["parts"]) and found["lead"] >= PITCH_LEAD
            and found["score"] >= PITCH_SCORE)


def maybe_pitch(found):
    """Not clear, but more often right than wrong when the video is of this flight: for the user to judge by eye."""
    share, lead, score = PITCH_MAYBE
    return found["agree"] >= max(2, share * found["parts"]) and found["lead"] >= lead and found["score"] >= score


# ---- The background work
def linked_flights(con, attachment_id):
    """The flights a video is linked to, itself or by their log (current versions only), with what their clock
    depends on."""
    return [list(r) for r in con.execute(
        "SELECT DISTINCT f.id, l.start_utc, l.date_override, l.parser_version FROM attachment_links x"
        " JOIN flights f ON f.id=x.flight_id OR f.aircraft_id IN (SELECT id FROM aircraft WHERE log_id=x.log_id)"
        " JOIN aircraft a ON a.id=f.aircraft_id JOIN logs l ON l.id=a.log_id"
        " WHERE x.attachment_id=? AND x.superseded_by IS NULL ORDER BY f.id", (attachment_id,))]


def compared_with(con, m, origin):
    """What a video (its attachment_media row) is compared with, as JSON: its flights, and for a ground video also
    ["ground", its own start, lat, lon]. None without flights, and for a ground video without a time."""
    compared = linked_flights(con, m["attachment_id"])
    if not compared:
        return None
    if origin == "ground":
        start, offset = media.epoch(m["meta_start_utc"]), m["offset_s"] or 0
        if start is None and not offset:
            return None
        if start is not None and m["by_sound"] == 1:
            offset = 0  # what the sound found is not where the next search starts
        compared.append(["ground", (start or 0) + offset, m["lat"], m["lon"]])
    return json.dumps(compared)


def waiting(con, asked=()):
    """[(attachment row, compared_with())] of the videos not compared yet with the flights they have now: those asked
    for (also when that failed before), then the newest first, those synced by hand last. Not those without sound or
    that could not be read."""
    rows = con.execute(
        "SELECT a.id, a.path, a.compressed, a.size_bytes, s.levels, s.tones, s.flights, s.result, m.attachment_id,"
        " m.origin, m.lat, m.lon, m.meta_start_utc, m.offset_s, m.by_sound FROM attachment_media m"
        " JOIN attachments a ON a.id=m.attachment_id LEFT JOIN attachment_sound s ON s.attachment_id=a.id"
        " WHERE m.kind IN ('video','video360') AND m.origin IN ('onboard','ground')"
        " AND m.probe_error IS NULL AND COALESCE(s.result, '') <> 'no-audio'"
        " ORDER BY m.synced_by IS NOT NULL, a.id DESC").fetchall()
    found = []
    for row in rows:
        key = compared_with(con, row, row["origin"])
        if key and (key != row["flights"] or row["result"] == "error" and row["id"] in asked):
            found.append((row, key))
    return sorted(found, key=lambda item: item[0]["id"] not in asked)


def fit(m, start_utc):
    """The offset_s that puts a video (its attachment_media row) at the start the motor sound found."""
    return round(media.epoch(start_utc) - (media.epoch(m["meta_start_utc"]) or 0), 3)


def follow(con, attachment_id=None):
    """Put videos (or this one) at the time of a clear match by pitch, unless that was set by hand or reset. A later
    match, after the log's clock moved, moves them along; without a clear one they stay. Returns their ids."""
    moved = []
    for m in con.execute(
            "SELECT m.*, s.start_utc, s.flights FROM attachment_media m JOIN attachment_sound s"
            " ON s.attachment_id=m.attachment_id WHERE m.kind IN ('video','video360') AND m.synced_at IS NULL"
            " AND COALESCE(m.by_sound, 1) <> 0 AND s.result='match' AND s.method='pitch' AND s.start_utc IS NOT NULL"
            " AND (? IS NULL OR m.attachment_id=?)", (attachment_id, attachment_id)).fetchall():
        offset = fit(m, m["start_utc"])
        if m["by_sound"] == 1 and m["offset_s"] == offset or m["flights"] != compared_with(con, m, m["origin"]):
            continue
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            if con.execute("UPDATE attachment_media SET offset_s=?, by_sound=1 WHERE attachment_id=? AND synced_at IS NULL"
                           " AND COALESCE(by_sound, 1) <> 0", (offset, m["attachment_id"])).rowcount:
                moved.append(m["attachment_id"])
                log.info("attachment %s: time set by its motor sound, offset %s s (was %s s)",
                         m["attachment_id"], offset, m["offset_s"])
    return moved


def is_fit(con, m, offset):
    """Is this offset_s, saved in the Sync dialog, the clear match by pitch (Use this)? Then the video follows it."""
    row = con.execute("SELECT start_utc FROM attachment_sound WHERE attachment_id=? AND result='match' AND method='pitch'"
                      " AND start_utc IS NOT NULL", (m["attachment_id"],)).fetchone()
    return (row is not None and (m["origin"] == "onboard" or m["meta_start_utc"] is not None)
            and abs(fit(m, row["start_utc"]) - offset) < 0.0015)


def read_motors(flights):
    """[(flight, log_motors())] of motor_log dicts, each log once."""
    result, read = [], set()
    for f in flights:
        key = (f["data"], f["ac_id"])
        found = dict(power=None, power_source=None, speeds=None, speed_source=None)
        if f["log"]:
            if key in read:
                continue  # another flight of a log that is in already
            read.add(key)
            found = log_motors(f["data"], f["log"], f["ac_id"])
        elif f.get("blackbox"):
            key = (f["data"], round(f["base"]))  # a file can hold several logs, each with its own clock
            if key in read:
                continue
            read.add(key)
            found = blackbox_motors(f["data"], f["base"], f["blackbox"])
        if found["power"] is None and f["power"]:  # other formats: battery power on the flight's path
            means = {}
            for t, value in f["power"]:
                means.setdefault(int(t / FINE_S), []).append(value)
            means = {k: sum(v) / len(v) for k, v in means.items()}
            if power_series(means):
                found.update(power=means, power_source="battery")
        result.append((f, found))
    return result


def compare(sound_of_video, motors, flights, ground=None):
    """dict(result, method, start, score, next, error, source) of a video, (levels, tones), with read_motors() of its
    flights. `ground`: (own start, lat, lon) of a video from the ground. A match must touch a flight. Not clear: the
    start only when it is worth a look."""
    levels, peaks = sound_of_video
    best = dict(result="no-motor", method=None, start=None, score=None, next=None, error=None, source=None)

    def judge(found, good, maybe, method, source):
        end = found["start"] + len(levels) * FINE_S
        touches = any(found["start"] < f["end"] and end > f["start"] for f in flights)
        return dict(result="match" if good and touches else "unclear", method=method,
                    start=found["start"] if (good or maybe) and touches else None,
                    score=found["score"], next=found["next"], error=found["error"], source=source)
    turning = [(f, m) for f, m in motors if m["speeds"]]
    if turning:
        best["result"] = "unclear"
        logs = []
        for f, m in turning:
            track, place = None, None
            if ground:
                track = [p for p in f.get("track") or () if p[1] is not None]
                if track:  # without a position of its own the phone is taken to be where the aircraft took off
                    place = (*ground[1:], None) if None not in ground[1:] else track[0][1:]
            first, speeds = heard(m["speeds"], track, place)
            logs.append((f["base"] + first, speeds))
        found = match_pitch(peaks, logs, ground and ground[0])
        if found:
            best = judge(found, clear_pitch(found), maybe_pitch(found), "pitch",
                         turning[found["log"]][1]["speed_source"])
    if ground or best["result"] == "match":
        return best
    powered = [(f, m) for f, m in motors if m["power"]]
    if not powered:
        return best
    best["result"] = "unclear"
    rough = [power_series(m["power"]) for _, m in powered]
    found = match(coarse(levels), [(f["base"] + first, series) for (f, _), (first, series) in zip(powered, rough)])
    if not found:
        return best
    f, m = powered[found["log"]]
    good, maybe = clear(found), maybe_loud(found)
    if good or maybe:
        first, series = power_series(m["power"], FINE_S)
        found["start"], found["error"] = refine(levels, found["start"], (f["base"] + first, series))
    long = len(levels) * FINE_S >= LOUD_CLEAR_S
    by_power = judge({"error": None, **found}, good and long, good or maybe, "loudness", m["power_source"])
    return by_power if by_power["result"] == "match" or best["start"] is None else best


def check(con, row, key, root, ffmpeg, motor_log, stamp):
    """Compare one video and keep the result, also an unclear or failed one. False when a file could not be reached
    (perhaps a share that is away for a moment): tried again later."""
    path = local_cache.file_path(row["path"], root, copy=False)
    if row["tones"] is None and storage.stored_file_problem(path):
        return False
    levels, peaks, found, error = row["levels"], row["tones"], dict(result="no-motor"), None
    compared = json.loads(key)
    ground = compared.pop()[1:] if compared[-1][0] == "ground" else None
    try:
        flights = [f for f in (motor_log(con, fid) for fid, *_ in compared) if f]
        if any(f["log"] and storage.stored_file_problem(p) for f in flights for p in (f["data"], f["log"])):
            return False
        motors = read_motors(flights)
        # the sound takes longer to read: only for a video it can say something about
        if any(m["speeds"] or (m["power"] and not ground) for _, m in motors):
            if peaks is None:
                levels, peaks = pack(*read_sound(path, row["compressed"], row["size_bytes"], ffmpeg))
            found = compare(unpack(levels, peaks), motors, flights, ground)
    except NoAudio:
        found = dict(result="no-audio")
    except Exception as exc:  # kept, so one odd file is not read again at every round
        log.exception("comparing the motor sound of attachment %s failed", row["id"])
        found, error = dict(result="error"), str(exc)[:200]
    start = media.iso(datetime.fromtimestamp(found["start"], timezone.utc)) if found.get("start") is not None else None
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        con.execute("INSERT OR REPLACE INTO attachment_sound(attachment_id,levels,tones,flights,result,method,"
                    "start_utc,error_s,score,next_score,source,error,checked_at)"
                    " SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM attachments WHERE id=?)",
                    (row["id"], levels, peaks, key, found["result"], found.get("method"), start, found.get("error"),
                     found.get("score"), found.get("next"), found.get("source"), error, stamp(), row["id"]))
    follow(con, row["id"])
    return True


def state(con, m, origin, start):
    """What the Sync dialog says about the motor sound of a video (its attachment_media row, onboard/ground, effective
    start); None for a photo or a video without a flight. `state`:
    match, unclear (worth a look): `offset_s` fits, `method`, `error_s`; a time nearer than `near_s` is in step. `mark`:
      the ♪ in the Video menu, only for a match that differs from a time not set by hand or by this match;
    waiting: not compared yet with what it is linked to now; `busy`: somebody asked for it, or it is being compared;
    none: with the `reason`."""
    if m["kind"] == "photo":
        return None
    key = compared_with(con, m, origin)
    if key is None:
        return dict(state="none", reason="no-time") if linked_flights(con, m["attachment_id"]) else None
    row = con.execute("SELECT result, start_utc, flights, method, error_s FROM attachment_sound WHERE attachment_id=?",
                      (m["attachment_id"],)).fetchone()
    if row and row["result"] == "no-audio":
        return dict(state="none", reason="no-audio")
    if m["probe_error"]:
        return dict(state="none", reason="unreadable")
    busy = m["attachment_id"] in _asked or _busy == m["attachment_id"]
    if row is None or row["flights"] != key or busy:
        return dict(state="waiting", busy=busy)
    if row["start_utc"] is None:
        return dict(state="none", reason={"unclear": "nothing-fits"}.get(row["result"], row["result"]))
    fits, near = media.epoch(row["start_utc"]), max(SHIFT_S[row["method"]], 2 * row["error_s"])
    return dict(state=row["result"], offset_s=fit(m, row["start_utc"]),
                method=row["method"], error_s=round(row["error_s"], 2), near_s=round(near, 3),
                mark=(row["result"] == "match" and m["synced_by"] is None and m["by_sound"] != 1
                      and (start is None or abs(fits - start) > near)))


def ask(attachment_id):
    """Compare this video first; state() is `busy` until that is done."""
    _asked.add(attachment_id)
    wake()


def work(con, root, ffmpeg, motor_log, stamp, pause=1):
    """Compare the videos that wait for it, one at a time; what is asked for meanwhile comes next."""
    global _busy
    follow(con)  # compared before, and not followed yet
    tried, again = set(), True
    while again:
        again, asked = False, set(_asked)
        todo = waiting(con, asked)
        _asked.difference_update(asked - {row["id"] for row, _ in todo})  # done already, or impossible
        for row, key in todo:
            if row["id"] in tried and row["id"] not in asked:
                continue
            tried.add(row["id"])
            _busy = row["id"]
            db.activity.what = f"comparing the motor sound of attachment {_busy}"
            try:
                check(con, row, key, root, ffmpeg, motor_log, stamp)
            finally:
                _busy = None
                _asked.discard(row["id"])
            if _asked - asked:
                again = True
                break
            time.sleep(pause)


def start(connection, root, ffmpeg, motor_log, stamp):
    """The background thread; `motor_log(con, flight_id)`: where a flight's log is and how its clock runs."""
    if not ffmpeg:
        return

    def loop():
        while True:
            _wake.clear()
            try:
                work(connection(), Path(root), ffmpeg, motor_log, stamp)
            except Exception:
                log.exception("comparing motor sound failed")
            finally:
                db.activity.what = None
            _wake.wait(EVERY_S)
    threading.Thread(target=loop, daemon=True, name="motor-sound").start()
