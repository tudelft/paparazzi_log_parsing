"""Values of any message in a Paparazzi log, for the charts of the flight page.

The raw log is the only source: a message is read from it when a chart asks for it, thinned to RATE_HZ and kept in
WEB_DATA/series, from where it can always be removed and read again. The first read of a log also lists its messages.
Charts that are zoomed in ask for a part of the flight: the first time, the message is read again and kept with every
value (<message>.npz), and the part comes from there.
plots.json has the ready-made plots: a message's field, or the product of a few, from the first source the log has.
With a filter (value_filters.py), the values come from <message>.npz too. attitude.py adds the angles of quaternions.

app.py adds the routes (web.Routes).
"""
from concurrent.futures import ThreadPoolExecutor
import functools
import gzip
import json
import logging
import math
import os
from pathlib import Path
import shutil
import tempfile
import threading
import time
import uuid
import zipfile

from flask import abort, jsonify, request

import web
from core.config import env_int
from logbook import attitude, flight_plots, spectrum, value_filters

routes = web.Routes()

RATE_HZ = 5  # as the flight path
REVISION = 2  # raise it when the stored values change: older files are then read again
MAX_POINTS = 4000  # of a line in a part of the flight: a part with more values is thinned
MARGIN_S = 10  # before takeoff and after landing
FAILED_S = 60  # a failed read is not tried again for this long
MAX_IDS = 32  # more different values than this are not the numbers of motors or sensors
MAX_ELEMENTS = 16  # of an array field; the others are left out
STALE_AGE = 255  # of an ESC or servo (1/100 s): it stopped reporting
ID_FIELDS = ("motor_id", "sensor_id", "id")  # one row per motor or sensor: a line for each
EVERY_VALUE = ".npz"  # after the name of a message: with every value instead of RATE_HZ
PLOTS = json.loads((Path(__file__).parent / "plots.json").read_text(encoding="utf-8"))


def standard_messages():
    """The messages of the ready-made plots: read together with the list of messages. Not those with a filter, which
    are large and read when a chart shows them."""
    return {source["message"] for plot in PLOTS if "filter" not in plot for source in plot["sources"]}


# ---------------------------------------------------------------------------------------------------------------------
# From decoded columns to lines
# ---------------------------------------------------------------------------------------------------------------------
def unit_of(field):
    return (field["alt_unit"] if field["alt_unit_coef"] != 1 else field["unit"]) or ""


def value_fields(definition):
    """The fields of a message that can be drawn: numbers, without the ones that tell which motor or how old, and the
    angles of quaternions."""
    fields = definition["fields"]
    names = {f["name"] for f in fields}
    hidden = {"idx", "age"} if is_indexed(definition) else {next((n for n in ID_FIELDS if n in names), None)}
    angles = attitude.FIELDS if attitude.has_quaternions(definition["name"], names) else ()
    return [f for f in fields if f["kind"] != "text" and f["name"] not in hidden] + [
        dict(name=name, kind="float", unit=attitude.UNIT, alt_unit="", alt_unit_coef=1) for name in angles]


def is_indexed(definition):
    """ESC_TELEMETRY and SERVO_TELEMETRY: an array per field, and idx says which actuator each element is."""
    return any(f["name"] == "idx" and f["kind"] == "array" for f in definition["fields"])


def thin(times, rate):
    """The rows to keep of rising times: the last one of every step of 1 / rate."""
    import numpy as np
    if not len(times):
        return np.zeros(0, dtype=int)
    steps = np.floor(times * rate)
    return np.flatnonzero(np.append(steps[1:] != steps[:-1], True))


def as_list(values):
    """Numbers for JSON: 8 significant digits of the largest, None for what is not a number."""
    import numpy as np
    values = values.astype(float)
    finite = values[np.isfinite(values)]
    largest = float(np.max(np.abs(finite))) if finite.size else 0
    decimals = 7 - int(np.floor(np.log10(largest))) if largest else 0
    rounded = np.round(values, min(max(decimals, 0), 12))
    return [None if v != v or v in (np.inf, -np.inf) else int(v) if v == int(v) else v for v in rounded.tolist()]


def read_columns(folder, stream, widths, definition):
    """(times, {field name: rows × elements}) of one message of one aircraft, in the converted unit."""
    import numpy as np
    rows = stream["rows"]
    stem = folder / f"s{stream['id']}"
    scalars = [f for f in definition["fields"] if f["kind"] not in ("array", "text")]
    table = np.fromfile(f"{stem}.f64").reshape(rows, 1 + len(scalars))
    columns = {f["name"]: table[:, [i]] * f["alt_unit_coef"] for i, f in enumerate(scalars, start=1)}
    for i, field in enumerate(definition["fields"]):
        width = widths.get((stream["id"], i), 0)
        if field["kind"] != "array" or not width:
            continue
        lengths = np.fromfile(f"{stem}_a{i}.len", dtype=np.uint32).astype(int)
        block = np.full((rows, width), np.nan)
        block[np.arange(width) < lengths[:, None]] = np.fromfile(f"{stem}_a{i}.f64")
        raw = field["name"] in ("idx", "age")
        columns[field["name"]] = block if raw else block * field["alt_unit_coef"]
    return table[:, 0], columns


def group(ident, times, columns, names):
    """Every value of one motor or sensor (ident None: of the whole message), in time order: {id, t, fields: {name:
    rows × elements}}."""
    import numpy as np
    order = np.argsort(times, kind="stable")
    fields = {name: columns[name][order, :MAX_ELEMENTS] for name in names if name in columns}
    return dict(id=ident, t=times[order], fields=fields)


def for_json(one, rate):
    """A group as lists, with at most rate values a second (None: all of them)."""
    keep = thin(one["t"], rate) if rate else slice(None)
    fields = {name: [as_list(element) for element in values[keep].T] for name, values in one["fields"].items()}
    return dict(id=one["id"], t=[round(t, 4) for t in one["t"][keep].tolist()], fields=fields)


def groups_of(definition, times, columns):
    """[group()]: one for each motor or sensor in the message."""
    import numpy as np
    names = [f["name"] for f in value_fields(definition)]
    if is_indexed(definition):
        return indexed_groups(times, columns, names)
    ident = next((columns[name][:, 0] for name in ID_FIELDS if name in columns and columns[name].shape[1] == 1), None)
    ids = np.unique(ident) if ident is not None else ()
    if not 0 < len(ids) <= MAX_IDS:
        return [group(None, times, columns, names)]
    return [group(label, times[rows], {n: columns[n][rows] for n in names if n in columns}, names)
            for i in ids for label, rows in by_node(int(i), ident == i, columns)]


def by_node(ident, rows, columns):
    """[(id, rows)]: the rows of a motor, apart for each node when several report the same motor number."""
    import numpy as np
    nodes = columns["node_id"][:, 0] if "node_id" in columns else None
    found = np.unique(nodes[rows]) if nodes is not None else ()
    if not 1 < len(found) <= MAX_IDS:
        return [(ident, rows)]
    return [(f"{ident} (node {int(node)})", rows & (nodes == node)) for node in found]


def indexed_groups(times, columns, names):
    import numpy as np
    index = columns.get("idx")
    if index is None:
        return []
    age = columns.get("age")
    if age is None or age.shape != index.shape:
        age = np.zeros(index.shape)
    out = []
    for i in np.unique(index[np.isfinite(index)])[:MAX_IDS]:
        rows, elements = np.nonzero((index == i) & ~(age >= STALE_AGE))
        if not len(rows):
            continue
        measured = times[rows] - np.nan_to_num(age[rows, elements]) / 100
        own = {n: columns[n][rows, elements][:, None] for n in names
               if n in columns and columns[n].shape == index.shape}
        out.append(group(int(i), measured, own, names))
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Reading logs and keeping the result
# ---------------------------------------------------------------------------------------------------------------------
class EveryValue:
    """The file with every value of a message: the times and fields of each group as arrays, opened one by one."""

    def __init__(self, path):
        import numpy as np
        self.file = np.load(path, allow_pickle=False)
        self.groups = json.loads(str(self.file["groups"]))  # {aircraft id: [[id, name of its arrays, fields]]}

    @staticmethod
    def write(path, data):
        import numpy as np
        arrays, index = {}, {}
        for aircraft, groups in data.items():
            for one in groups:
                name = f"g{len(arrays)}"
                arrays[name] = one["t"]
                arrays.update({f"{name}.{field}": small(values) for field, values in one["fields"].items()})
                index.setdefault(aircraft, []).append([one["id"], name, list(one["fields"])])
        with open(path, "wb") as file:
            np.savez(file, groups=np.array(json.dumps(index)), **arrays)

    def part(self, aircraft, start, end, names):
        """The groups of an aircraft with only these fields, from start to end."""
        import numpy as np
        out = []
        with self.file as file:
            for ident, name, fields in self.groups.get(aircraft, []):
                times = file[name]
                rows = slice(np.searchsorted(times, start), np.searchsorted(times, end, side="right"))
                if rows.start < rows.stop:
                    out.append(dict(id=ident, t=times[rows],
                                    fields={f: file[f"{name}.{f}"][rows] for f in fields if f in names}))
        return out


def small(values):
    """In 4 bytes a value instead of 8, unless that is seen when zoomed in (coordinates, for example)."""
    import numpy as np
    finite = values[np.isfinite(values)]
    if not finite.size:
        return values.astype(np.float32)
    if np.max(np.abs(finite)) > np.finfo(np.float32).max:
        return values
    short = finite.astype(np.float32)
    return values.astype(np.float32) if np.max(np.abs(short - finite)) <= 1e-6 * np.ptp(finite) else values


class Reader:
    """Reads messages in the background, one log at a time, and keeps them in folder/<sha256 of the log>/: list.json
    (the messages of each aircraft), <message>.json.gz and with every value <message>.npz (message: <message>.npz).
    Above max_bytes the files opened longest ago go first."""

    def __init__(self, folder, work_root, max_bytes):
        self.folder, self.work_root, self.max_bytes = Path(folder), Path(work_root), max_bytes
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="series")
        self.ahead_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="series-ahead")
        self.lock = threading.Lock()
        self.state = {}  # (sha256, message or None) -> {status, progress, error, at}

    def path(self, sha256, message=None):
        name = message or "list"
        return self.folder / sha256 / f"r{REVISION}" / (name if name.endswith(EVERY_VALUE) else f"{name}.json.gz")

    def stored(self, sha256, message=None):
        path = self.path(sha256, message)
        try:
            data = EveryValue(path) if path.suffix == EVERY_VALUE else json.loads(gzip.decompress(path.read_bytes()))
            os.utime(path)  # opened now
            return data
        except FileNotFoundError:
            return None
        except (OSError, EOFError, ValueError, KeyError, zipfile.BadZipFile):
            path.unlink(missing_ok=True)  # damaged: read it again
            return None

    def get(self, sha256, message, read):
        """(data, None) when it is stored, else (None, state) and it is being read: read(progress) gives
        {message or None: data}."""
        key = (sha256, message)
        with self.lock:
            state = self.state.get(key)
            if state and (state["status"] == "reading" or time.monotonic() - state["at"] < FAILED_S):
                return None, dict(state)
        data = self.stored(sha256, message)
        if data is not None:
            return data, None
        with self.lock:
            if self.state.get(key, {}).get("status") != "reading":
                self._start(key)
                self.pool.submit(self._read, key, read)
            return None, dict(self.state[key])

    def ahead(self, sha256, read):
        """Reads a log that nobody asks for yet, in a thread of its own: many uploads do not hold up who opens a
        flight. Skipped when it is read or being read by then."""
        self.ahead_pool.submit(self._read_ahead, (sha256, None), read)

    def _read_ahead(self, key, read):
        if self.stored(key[0]) is not None:
            return
        with self.lock:
            if key in self.state:
                return
            self._start(key)
        self._read(key, read)

    def _start(self, key):
        self.state[key] = dict(status="reading", progress=0.0, error=None, at=time.monotonic())

    def _read(self, key, read):
        def progress(fraction):
            self.state[key]["progress"] = round(fraction, 2)
        if self.path(*key).exists():  # read with another message in the meantime
            with self.lock:
                self.state.pop(key, None)
            return
        try:
            for message, data in read(progress).items():
                self._store(self.path(key[0], message), data)
            self._trim()
        except Exception as error:  # noqa: BLE001 - shown in the chart, and the thread goes on
            logging.getLogger(__name__).warning("could not read %s: %s", key[1] or "the messages", error)
            with self.lock:
                self.state[key] = dict(status="failed", progress=0.0, error=str(error)[:300], at=time.monotonic())
            return
        with self.lock:
            self.state.pop(key, None)

    @staticmethod
    def _store(path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f".{uuid.uuid4().hex}.tmp")
        try:
            if path.suffix == EVERY_VALUE:
                EveryValue.write(temporary, data)
            else:
                temporary.write_bytes(gzip.compress(json.dumps(data, separators=(",", ":")).encode(), 5, mtime=0))
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)

    def _trim(self):
        paths = [*self.folder.glob("*/*/*.gz"), *self.folder.glob("*/*/*" + EVERY_VALUE)]
        files = sorted(((p.stat(), p) for p in paths), key=lambda f: f[0].st_mtime)
        total = sum(stat.st_size for stat, _ in files)
        for stat, path in files[:-1]:
            if total <= self.max_bytes:
                break
            path.unlink(missing_ok=True)
            total -= stat.st_size

    def drop(self, sha256):
        shutil.rmtree(self.folder / sha256, ignore_errors=True)


@functools.cache
def reader():
    return Reader(web.app_py.DATA_DIR / "series", web.app_py.TMP_DIR, env_int("SERIES_MAX_BYTES"))


def read_ahead(row, messages):
    """Has these messages (<message>.npz: with every value) of a new log read, with the list and the messages of the
    ready-made plots."""
    wanted = standard_messages() | messages
    reader().ahead(row["sha256"], lambda progress: read_log(row, wanted, True, progress))


def read_every_value(row, message, progress):
    """Also the thinned ones: a filtered line has them behind it."""
    return read_log(row, {message, message + EVERY_VALUE}, False, progress)


def read_log(row, wanted, with_list, progress):
    """{message: {aircraft id: groups}} of the wanted messages (<message>.npz: with every value), and under None the
    list of messages when asked."""
    matlab_export = web.app_py.matlab_module()
    root = web.app_py.TMP_DIR
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root, prefix="series-") as work:
        log = matlab_export.DecodedLog(
            web.app_py.FASTREADER, web.STORAGE_DIR / row["data_path"], web.STORAGE_DIR / row["log_path"], work,
            row["size_bytes"], progress=progress, minimum_free=env_int("LOCAL_MIN_FREE_BYTES"),
            only={name.removesuffix(EVERY_VALUE) for name in wanted})
        out = {name: {} for name in wanted if name.removesuffix(EVERY_VALUE) in log.messages}
        rows = dict(log.extra["other"])
        for stream in log.streams.values():
            name, aircraft = stream["msg"], stream["ac"]
            rows[(aircraft, name)] = stream["rows"]
            if name in out or name + EVERY_VALUE in out:
                definition = log.messages[name]
                times, columns = read_columns(log.cols, stream, log.arrays, definition)
                if attitude.has_quaternions(name, columns):
                    attitude.add_to(columns)
                groups = groups_of(definition, times, columns)
                if name in out:
                    out[name][str(aircraft)] = [for_json(one, RATE_HZ) for one in groups]
                if name + EVERY_VALUE in out:
                    out[name + EVERY_VALUE][str(aircraft)] = groups
        if with_list:
            out[None] = message_list(log.messages, rows)
        return out


def message_list(definitions, rows):
    """{aircraft id: [{name, rows, fields: [{name, unit}]}]} of the messages with something to draw."""
    out = {}
    for (aircraft, name), count in sorted(rows.items()):
        fields = value_fields(definitions[name]) if name in definitions else ()
        if fields:
            out.setdefault(str(aircraft), []).append(dict(
                name=name, rows=count, fields=[dict(name=f["name"], unit=unit_of(f)) for f in fields]))
    return out


def plots_of(messages):
    """The ready-made plots this log has the messages for: [{key, group, name, unit, scale, message, fields}], and
    where plots.json has them chart, filter, color and is_target."""
    known = {m["name"]: {f["name"]: f["unit"] for f in m["fields"]} for m in messages}
    out = []
    for plot in PLOTS:
        source = next((s for s in plot["sources"]
                       if all(f in known.get(s["message"], ()) for f in s["fields"])), None)
        if source:
            shown = {name: value for name, value in plot.items() if name != "sources"}
            unit = plot.get("unit") or known[source["message"]][source["fields"][0]]
            out.append({**shown, "unit": unit, "scale": plot.get("scale", 1), **source})
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------------------------------------------------
def flight_log(flight_id):
    """The log, times, project and aircraft of a flight this user may see, or 404."""
    where, params = web.app_py.flight_own_clause()
    row = web.conn().execute(
        "SELECT l.sha256, l.size_bytes, l.log_type, l.data_path, l.log_path, a.ac_id, a.drone_id,"
        " f.takeoff_time_s, f.landing_time_s, COALESCE(f.project_id, l.project_id) AS project_id FROM flights f JOIN aircraft a ON a.id = f.aircraft_id JOIN logs l ON l.id = a.log_id"
        f" WHERE f.id=? AND {where}", (flight_id, *params)).fetchone()
    if row is None:
        abort(404)
    return dict(row)


def find_list(row):
    """The list of messages; the first read also takes the messages of the flight's default plots."""
    def read(progress):
        return read_log(row, wanted, True, progress)
    wanted = standard_messages() | flight_plots.default_messages(web.conn(), row["project_id"], row["drone_id"])
    return reader().get(row["sha256"], None, read)


def messages_with_fields(row, found):
    """The messages of the flight's aircraft that have fields to show."""
    return [m for m in found.get(str(row["ac_id"]), []) if m["fields"]]


def waiting(state):
    if state["status"] == "failed":
        return jsonify(status="failed", error=state["error"])
    return jsonify(status="reading", progress=state["progress"]), 202


@routes.get("/api/flights/<int:flight_id>/messages")
def flight_messages(flight_id):
    """The messages in the flight's log and the ready-made plots it has data for: {status: ready, plots, messages}.
    202 with {status: reading, progress} while the log is read: ask again. Also status failed (with error), or
    unsupported for a log that is not a Paparazzi .data with its .log."""
    row = flight_log(flight_id)
    if web.app_py.matlab_unsupported(row):
        return jsonify(status="unsupported", plots=[], messages=[])
    found, state = find_list(row)
    if state:
        return waiting(state)
    messages = messages_with_fields(row, found)
    return web.app_py.gzip_json(jsonify(status="ready", plots=plots_of(messages), messages=messages))


@routes.get("/api/flights/<int:flight_id>/messages/<name>")
def flight_message(flight_id, name):
    """The values of a message during the flight, at most RATE_HZ a second: {status: ready, groups: [{id, t, fields:
    {name: [values of each element]}}]}, a group for each motor or sensor. The times are those of the path (time_s).
    With ?from=&to= (such times): every value in that part, or rate values a second when a line has more than
    MAX_POINTS. 202 while it is read, as for the list."""
    asked = asked_part()
    row = flight_log(flight_id)
    names, state = field_names(row, name)
    if state:
        return waiting(state)
    aircraft = str(row["ac_id"])
    start, end = flight_times(row)
    if asked:
        groups, start, end, state = every_value(row, name, names, asked)
        if state:
            return waiting(state)
        rate = MAX_POINTS / (end - start) if any(len(one["t"]) > MAX_POINTS for one in groups) else None
        return web.app_py.gzip_json(jsonify(status="ready", rate=rate, groups=[for_json(one, rate) for one in groups]))
    data, state = reader().get(row["sha256"], name, lambda progress: read_log(row, {name}, False, progress))
    if state:
        return waiting(state)
    return web.app_py.gzip_json(jsonify(status="ready", groups=during(start, end, data.get(aircraft, []), names)))


@routes.get("/api/flights/<int:flight_id>/messages/<name>/filtered")
def flight_filtered(flight_id, name):
    """?fields=<field>, or the product of several (a,b), through ?filter= (value_filters.py: low20, median0.2 or
    slope10): {status: ready, groups: [{id, t, fields: {value: [values of each element]}}], logged_hz}. Filtered from
    every value, then thinned as flight_message does: with ?from=&to= to MAX_POINTS, else to RATE_HZ. logged_hz: how
    many values a second the log has. 202 while the log is read."""
    asked = asked_part()
    chosen = value_filters.parse(request.args.get("filter"))
    if chosen is None:
        abort(400, "filter must be low, median or slope with an amount, such as low20")
    row = flight_log(flight_id)
    names, state = field_names(row, name)
    if state:
        return waiting(state)
    fields = asked_fields(names)
    groups, start, end, state = every_value(row, name, set(fields), asked, value_filters.margin_of(*chosen))
    if state:
        return waiting(state)
    is_angle = attitude.is_angle(name, fields)
    found = [filtered for one in groups if (filtered := value_filters.of_group(one, fields, *chosen, is_angle))]
    groups = [part for one, _ in found if len((part := part_of(one, start, end))["t"])]
    rate = RATE_HZ
    if asked:
        rate = MAX_POINTS / (end - start) if any(len(one["t"]) > MAX_POINTS for one in groups) else None
    return web.app_py.gzip_json(jsonify(status="ready", rate=rate, groups=[for_json(one, rate) for one in groups],
                                        logged_hz=max((hz for _, hz in found if hz), default=None)))


@routes.get("/api/flights/<int:flight_id>/messages/<name>/spectrum")
def flight_spectrum(flight_id, name):
    """The amplitude by frequency of ?fields=<field>, or of the product of several (a,b), from every value between
    ?from=&to=, else the flight: {status: ready, groups: [{id, step, elements: [[amplitudes]]}]}. Amplitude i is at
    i * step Hz. A motor or sensor with too few values is left out. 202 while the log is read."""
    asked = asked_part()
    row = flight_log(flight_id)
    names, state = field_names(row, name)
    if state:
        return waiting(state)
    fields = asked_fields(names)
    groups, _, _, state = every_value(row, name, set(fields), asked)
    if state:
        return waiting(state)
    spectra = [dict(id=one["id"], **found) for one in groups if (found := spectrum.of_group(one, fields))]
    return web.app_py.gzip_json(jsonify(status="ready", groups=spectra))


def field_names(row, name):
    """(names of the fields of a message, None), or (None, state) while the log is read."""
    if web.app_py.matlab_unsupported(row):
        abort(404)
    found, state = find_list(row)
    if state:
        return None, state
    message = next((m for m in messages_with_fields(row, found) if m["name"] == name), None)
    if message is None:
        abort(404)
    return {f["name"] for f in message["fields"]}, None


def asked_fields(names):
    """?fields=a,b as a list; 404 when the message does not have them (names)."""
    fields = request.args.get("fields", "").split(",")
    if not names.issuperset(fields):
        abort(404)
    return fields


def every_value(row, name, names, asked, margin=0):
    """(groups with every value of these fields, start, end, None) of the part of the flight asked for (None: all), or
    (None, None, None, state) while the log is read. margin: also the values so many seconds before and after it."""
    data, state = reader().get(row["sha256"], name + EVERY_VALUE,
                               lambda progress: read_every_value(row, name, progress))
    if state:
        return None, None, None, state
    start, end = flight_times(row)
    if asked:
        start, end = max(start, asked[0]), min(end, asked[1])
    return data.part(str(row["ac_id"]), start - margin, end + margin, names), start, end, None


def part_of(one, start, end):
    """A group (group()) with only the values from start to end."""
    import numpy as np
    rows = slice(np.searchsorted(one["t"], start), np.searchsorted(one["t"], end, side="right"))
    return dict(id=one["id"], t=one["t"][rows], fields={name: v[rows] for name, v in one["fields"].items()})


def asked_part():
    """(from, to) in the address, None without them; 400 when they are not a part of time."""
    if "from" not in request.args and "to" not in request.args:
        return None
    start, end = (request.args.get(name, type=float) for name in ("from", "to"))
    if start is None or end is None or not math.isfinite(start) or not math.isfinite(end) or start >= end:
        abort(400, "from and to must be times, the first one before the second")
    return start, end


def flight_times(row):
    """From MARGIN_S before takeoff to MARGIN_S after landing."""
    end = row["landing_time_s"] + MARGIN_S if row["landing_time_s"] is not None else float("inf")
    return (row["takeoff_time_s"] or 0) - MARGIN_S, end


def during(start, end, groups, names):
    """The groups with only these fields and the values from start to end."""
    from bisect import bisect_left, bisect_right
    out = []
    for one in groups:
        part = slice(bisect_left(one["t"], start), bisect_right(one["t"], end))
        out.append(dict(id=one["id"], t=one["t"][part], fields={
            name: [element[part] for element in elements] for name, elements in one["fields"].items() if name in names}))
    return [one for one in out if one["t"]]
