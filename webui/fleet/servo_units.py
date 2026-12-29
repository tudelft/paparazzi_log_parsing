"""Servo values of Paparazzi airframes in pprz units (-9600 to 9600), for the 3D model's moving parts and the replay.

ACTUATORS holds the commands in pprz units since June 2024; before that it held the values sent to the servos (such as
1100 to 1900 µs), which newer firmware logs as ACTUATORS_RAW. An airframe's <servo> gives min, neutral and max in servo
values: pprz -9600, 0 and 9600."""
import functools
import gzip
import json
import math
import re
import zlib

from core import db
import web

MAX_PPRZ = 9600
CURVE_MAX = 20  # points, as fleet.PART_CURVE_MAX
MIGRATION = "model_parts_in_pprz"

# as db.ATTRIBUTE: never searched again from every character
SERVO_TAG = re.compile(r"<servo\b([^<>]*)>", re.I)
XML_ATTRIBUTE = re.compile(r'(?<![A-Za-z_])([A-Za-z_]+)\s*=\s*"([^"]*)"')
ACTUATORS_MESSAGE = re.compile(rb'<message\s[^<>]*\bname\s*=\s*"(ACTUATORS(?:_RAW)?)"', re.I)


def airframe_servos(xml):
    """The servos of a Paparazzi airframe in ACTUATORS order: name and min, neutral, max in servo values (None when
    not numbers)."""
    out = []
    for match in SERVO_TAG.finditer(xml or ""):
        attrs = dict(XML_ATTRIBUTE.findall(match.group(1)))
        if not attrs.get("name"):
            continue
        out.append(dict(name=attrs["name"], **{key: _finite(attrs.get(key)) for key in ("min", "neutral", "max")}))
    return out


def _finite(text):
    try:
        value = float(text)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def has_limits(servo):
    return None not in (servo["min"], servo["neutral"], servo["max"]) and servo["min"] != servo["max"]


def servos_of(config_gz):
    return airframe_servos(((db.unpack(config_gz) or {}).get("xml") or {}).get("airframe")) if config_gz else []


def to_pprz(value, servo):
    """A servo value in pprz units: the reverse of actuator_set in Paparazzi. min may be the higher one (reversed)."""
    low, neutral, high = servo["min"], servo["neutral"], servo["max"]
    is_up = (value - neutral) * (high - low) >= 0
    travel = high - neutral if is_up else neutral - low
    return (value - neutral) / travel * MAX_PPRZ if travel else 0.0


def pprz_limits(servo):
    """The servo with its limits in pprz units. A motor that rests at its lowest value goes from 0."""
    if not has_limits(servo):
        return dict(name=servo["name"], min=None, neutral=None, max=None)
    return dict(name=servo["name"], neutral=0, min=0 if servo["min"] == servo["neutral"] else -MAX_PPRZ,
                max=0 if servo["max"] == servo["neutral"] else MAX_PPRZ)


# ---- Logs from before June 2024

@functools.lru_cache(maxsize=1024)
def logs_servo_values(log_rel):
    """Whether ACTUATORS of this log has servo values: the messages in its .log file have no ACTUATORS_RAW. A stored
    file never changes."""
    opener = gzip.open if log_rel.endswith(".gz") else open
    with opener(web.STORAGE_DIR / log_rel, "rb") as file:
        names = {name.upper() for name in ACTUATORS_MESSAGE.findall(file.read())}
    return b"ACTUATORS" in names and b"ACTUATORS_RAW" not in names


def path_in_pprz(path, log_rel, config_gz):
    """The flight path with its actuators in pprz units. Those of an old log are converted with its own airframe, in
    new points (paths are cached); without that airframe or the .log file they stay as logged."""
    if not log_rel or not config_gz or not any(point.get("actuators") for point in path):
        return path
    try:
        if not logs_servo_values(log_rel):
            return path
    except (OSError, EOFError, zlib.error):
        return path
    servos = {servo["name"]: servo for servo in servos_of(config_gz) if has_limits(servo)}

    def converted(name, value):
        if name not in servos or not isinstance(value, (int, float)):
            return value
        return round(max(-MAX_PPRZ, min(MAX_PPRZ, to_pprz(value, servos[name]))))

    return [dict(point, actuators={name: converted(name, value) for name, value in point["actuators"].items()})
            if isinstance(point.get("actuators"), dict) else point for point in path]


# ---- Moving parts from before this used pprz units

def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _curve_of(part):
    curve = part.get("curve")
    is_curve = isinstance(curve, list) and len(curve) >= 2 and all(
        isinstance(point, list) and len(point) == 2 and all(map(_is_number, point)) for point in curve)
    return sorted(curve) if is_curve and part.get("motion") != "spin" else None


def _has_servo_values(values, servo):
    """Whether a part's values are servo values: its ends are the servo's limits, or they lie around the range of a
    servo that has no 0 in it (1100 to 1900), where a range in pprz units would not be."""
    low, high = sorted((servo["min"], servo["max"]))
    if {min(values), max(values)} == {low, high}:
        return True
    margin = (high - low) / 2
    return low > 0 and all(low - margin <= value <= high + margin for value in values)


def part_in_pprz(part, servo):
    """The moving part with its values in pprz units; the same part when they already are, or when that is unknown."""
    curve = _curve_of(part)
    values = [value for value, _ in curve] if curve else [part.get("min"), part.get("max")]
    if not all(map(_is_number, values)) or not has_limits(servo) or not _has_servo_values(values, servo):
        return part
    pprz = lambda value: round(to_pprz(value, servo), 1)  # noqa: E731
    if curve:
        points = {pprz(value): angle for value, angle in _with_neutral(curve, servo["neutral"])}
        if len(points) < 2:
            return part
        curve = [list(point) for point in sorted(points.items())]
        return dict(part, curve=curve, min=curve[0][0], neutral=None, max=curve[-1][0])
    out = dict(part, min=pprz(part["min"]), max=pprz(part["max"]))
    if part.get("motion") == "spin":
        out["min"] = max(out["min"], 0) if out["max"] > 0 else out["min"]  # a motor stands still at 0
        return out if out["min"] != out["max"] else part
    neutral = part.get("neutral")
    out["neutral"] = pprz(neutral if _is_number(neutral) else (part["min"] + part["max"]) / 2)
    return out


def _with_neutral(curve, neutral):
    """The curve with a point at the servo's neutral value, where the scale of pprz units can change."""
    if len(curve) >= CURVE_MAX or any(value == neutral for value, _ in curve):
        return curve
    for (x0, a0), (x1, a1) in zip(curve, curve[1:]):
        if x0 < neutral < x1:
            return sorted([*curve, [neutral, round(a0 + (a1 - a0) * (neutral - x0) / (x1 - x0), 2)]])
    return curve


def airframes_of(con, drone_id):
    """The servos by name of each different airframe in the aircraft's logs, newest first."""
    rows = con.execute(
        "SELECT a.config_gz, MAX(COALESCE(l.start_utc, l.uploaded_at)) AS newest FROM aircraft a"
        " JOIN logs l ON l.id = a.log_id WHERE a.drone_id=? AND a.config_gz IS NOT NULL"
        " GROUP BY COALESCE(a.airframe_hash, a.id) ORDER BY newest DESC", (drone_id,))
    return [{servo["name"]: servo for servo in servos} for row in rows if (servos := servos_of(row["config_gz"]))]


def parts_in_pprz(parts, airframes):
    """The parts with their values in pprz units, each by the newest airframe whose servo values it has."""
    def corrected(part):
        if not isinstance(part, dict) or not isinstance(part.get("actuator"), str):
            return part
        for servos in airframes:
            servo = servos.get(part["actuator"])
            if servo and (out := part_in_pprz(part, servo)) is not part:
                return out
        return part
    return [corrected(part) for part in parts]


def correct_saved_parts(con):
    """Once per database: the saved moving parts with servo values get pprz units. Returns the number of aircraft
    changed."""
    if con.execute("SELECT 1 FROM data_migrations WHERE name=?", (MIGRATION,)).fetchone():
        return 0
    changed = 0
    for drone in con.execute("SELECT id, model_parts FROM drones WHERE model_parts IS NOT NULL").fetchall():
        parts = json.loads(drone["model_parts"])
        new = parts_in_pprz(parts, airframes_of(con, drone["id"]))
        if new != parts:
            con.execute("UPDATE drones SET model_parts=? WHERE id=?", (json.dumps(new), drone["id"]))
            changed += 1
    con.execute("INSERT INTO data_migrations(name, done_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
                (MIGRATION,))
    con.commit()
    return changed
