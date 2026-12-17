"""Media sync: when, where and with which camera a video or photo attached to a flight was taken, read once from the
file (ffprobe for video, EXIF for photos) and kept in `attachment_media`; and whether it was filmed onboard or from
the ground. The routes are in attachments.py; the flight page plays the files along with the replay (media-sync.js).
"""
import json
import math
import re
import shutil
import struct
import subprocess
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from core import storage
from core.storage import view_type

PROBE_TIMEOUT_S = 30
PROBE_MAX_COMPRESSED = 200 * 2**20  # a gzip-stored file is unpacked to a temporary copy first; skip bigger ones
EXIF_READ = 1 << 20                 # EXIF is looked for in the first (and last) megabyte
VIDEO_SUFFIXES = {".mp4", ".m4v", ".mov", ".webm", ".insv", ".lrv", ".mkv", ".avi", ".3gp"}
ARCHIVE_360 = {".insv"}             # Insta360 dual-fisheye: an archive, not played (export an equirectangular MP4)
HOURS_MAX = 14                      # a camera's local time written as UTC is at most this many hours off
ONBOARD_M = 30                      # a photo with GPS this close to the aircraft (and height) was taken onboard
ONBOARD_HEIGHT_M = 20


def kind_of(filename):
    """'video' or 'photo' for files media sync can use (by name), else None."""
    suffix = Path(filename).suffix.lower()
    if suffix in VIDEO_SUFFIXES and ((view_type(filename) or "").startswith("video/") or suffix in ARCHIVE_360):
        return "video"
    if (view_type(filename) or "").startswith("image/"):
        return "photo"
    return None


def no_compress(filename):
    """Video stays uncompressed when stored, so browsers can seek in it (range requests)."""
    return Path(filename).suffix.lower() in VIDEO_SUFFIXES


def ffprobe_binary(ffmpeg):
    """The ffprobe next to `ffmpeg` (LOGDB_FFMPEG), else the one on PATH; None without ffmpeg."""
    if not ffmpeg:
        return None
    path = Path(ffmpeg)
    near = path.with_name("ffprobe" + path.suffix)
    if near.is_file():
        return str(near)
    return shutil.which("ffprobe")


def iso(moment):
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def epoch(value):
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def parse_time(value):
    """An ISO time from video metadata ('2026-12-10T13:01:05.000000Z', '2026-12-10T14:01:05+0100'); None for none
    or a placeholder (before 2000: cameras without a clock write 1904 or 1970)."""
    m = re.match(r"(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?\s*(Z|[+-]\d\d:?\d\d)?", str(value or "").strip())
    if not m:
        return None
    zone = m.group(4) or "Z"
    zone = "+00:00" if zone == "Z" else zone[:3] + ":" + zone[-2:]
    try:
        moment = datetime.fromisoformat(f"{m.group(1)}T{m.group(2)}{(m.group(3) or '')[:7]}{zone}")
    except ValueError:
        return None
    return moment if moment.year >= 2000 else None


NAME_TIME = re.compile(r"(?<!\d)(20\d\d)(\d\d)(\d\d)[_-]?(\d\d)(\d\d)(\d\d)(?!\d)")


def name_time(filename):
    """The date and time in a camera's file name (20261215_150430.mp4, VID_20261215_150430123.mp4, PXL_…): the
    recording's start in the camera's local time, as Unix seconds read as if it were UTC; None without one."""
    m = NAME_TIME.search(Path(filename or "").name)
    if not m:
        return None
    try:
        return datetime(*map(int, m.groups()), tzinfo=timezone.utc).timestamp()
    except ValueError:
        return None


GCS_VIDEO = re.compile(r"^(\d\d_\d\d_\d\d__\d\d_\d\d_\d\d)__video__")
START_TAG = re.compile(r"(?:^|\s)start_unix_time=(\d+(?:\.\d+)?)(?:\s|$)")


def gcs_start(filename, zone, tagged=None):
    """The start of a video recorded by PprzGCS: (UTC datetime, "video") from the exact start the Paparazzi Center
    upload writes in it (tagged: Unix seconds, start_unix_time in its comment) when that is within 5 s of the name,
    else (…, "name") from its name (26_12_14__11_47_05__video__Top_view.mp4: local time of the start, whole seconds,
    also of a part cut for a flight). None for other names."""
    m = GCS_VIDEO.match(Path(filename or "").name)
    if not m:
        return None
    try:
        named = datetime.strptime(m.group(1), "%y_%m_%d__%H_%M_%S").replace(tzinfo=zone).astimezone(timezone.utc)
    except ValueError:
        return None
    if tagged is not None and abs(tagged - named.timestamp()) <= 5:
        return datetime.fromtimestamp(tagged, timezone.utc), "video"
    return named, "name"


def _zone_off(a, b):
    """How far a and b (seconds) are from differing by a whole time zone (a multiple of 15 minutes)."""
    d = (a - b) % 900
    return min(d, 900 - d)


def recording_start(start, duration, filename, end_stamped=False):
    """The start of a video whose metadata time may be the END of the recording (Samsung and other Android phones
    write creation_time when they stop): end_stamped (the file says so: Samsung tags), or the time in the file name
    matches the metadata time minus the length and not the metadata time itself. start: Unix seconds or None."""
    if start is None or not duration:
        return start
    if end_stamped:
        return start - duration
    named = name_time(filename)
    if named is not None and _zone_off(start - duration, named) <= 2.5 < _zone_off(start, named):
        return start - duration
    return start


def correct_end_times(con):
    """Videos read before recording_start existed whose time is their end (the name gives it away): moved to their
    start. Idempotent (a corrected time matches the name itself). Returns how many were changed."""
    changed = 0
    rows = con.execute("SELECT m.attachment_id, m.meta_start_utc, m.duration_s, a.filename FROM attachment_media m"
                       " JOIN attachments a ON a.id=m.attachment_id WHERE m.kind IN ('video','video360')"
                       " AND m.meta_start_utc IS NOT NULL AND m.duration_s > 0").fetchall()
    for row in rows:
        start = epoch(row["meta_start_utc"])
        fixed = recording_start(start, row["duration_s"], row["filename"])
        if start is not None and fixed != start:
            con.execute("UPDATE attachment_media SET meta_start_utc=? WHERE attachment_id=?",
                        (iso(datetime.fromtimestamp(fixed, timezone.utc)), row["attachment_id"]))
            changed += 1
    return changed


def fill_gcs_times(con, zone):
    """PprzGCS videos read before gcs_start existed have no time: filled in from their name, unless someone synced
    them by hand (offset_s is then their whole start). Idempotent. Returns how many were changed."""
    changed = 0
    for row in con.execute("SELECT m.attachment_id, a.filename FROM attachment_media m JOIN attachments a"
                           " ON a.id=m.attachment_id WHERE m.kind IN ('video','video360')"
                           " AND m.meta_start_utc IS NULL AND m.offset_s=0").fetchall():
        if found := gcs_start(row["filename"], zone):
            start = found[0]
            con.execute("UPDATE attachment_media SET meta_start_utc=?, time_source='name' WHERE attachment_id=?",
                        (iso(start), row["attachment_id"]))
            changed += 1
    return changed


def parse_probe(info):
    """What ffprobe's JSON says about a video: start, duration, size (as shown, after rotation), 360°, camera."""
    fmt = info.get("format") or {}
    streams = info.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video"
                  and not (s.get("disposition") or {}).get("attached_pic")), None)
    if video is None:
        raise ValueError("no video stream")
    tags = {k.lower(): v for k, v in (fmt.get("tags") or {}).items()}
    vtags = {k.lower(): v for k, v in (video.get("tags") or {}).items()}
    # A creation date with a time zone (QuickTime) first, then the container's and the stream's creation_time.
    start = None
    for value in (tags.get("com.apple.quicktime.creationdate"), tags.get("creation_time"), vtags.get("creation_time")):
        start = parse_time(value)
        if start:
            break
    try:
        duration = float(fmt.get("duration") or video.get("duration"))
    except (TypeError, ValueError):
        duration = None
    width, height = video.get("width"), video.get("height")
    rotation = 0
    spherical = False
    for side in video.get("side_data_list") or []:
        if "rotation" in side:
            try:
                rotation = int(float(side["rotation"]))
            except (TypeError, ValueError):
                pass
        if "spherical" in str(side.get("side_data_type", "")).lower() or side.get("projection"):
            spherical = True
    if not rotation and vtags.get("rotate"):
        try:
            rotation = int(float(vtags["rotate"]))
        except ValueError:
            pass
    if abs(rotation) % 180 == 90 and width and height:
        width, height = height, width
    def tag(*names):
        for name in names:
            value = tags.get(name) or vtags.get(name)
            if value and str(value).strip():
                return str(value).strip()
        return None
    make = tag("com.apple.quicktime.make", "make", "com.android.manufacturer", "manufacturer")
    model = tag("com.apple.quicktime.model", "model", "com.android.model")
    serial = tag("com.apple.quicktime.camera.identifier", "serial_number", "serialnumber", "camera_serial_number")
    if not make and any("insta360" in str(v).lower() for v in [*tags.values(), *vtags.values()]):
        make = "Insta360"
    # Samsung writes creation_time when the recording stops (its files carry com.samsung.android.* tags)
    end_stamped = any(str(k).startswith("com.samsung.android") for k in [*tags, *vtags])
    if not make and end_stamped:
        make = "Samsung"
    # the exact start the Paparazzi Center upload writes in a PprzGCS video (comment start_unix_time=<s.mmm>)
    exact = START_TAG.search(tag("comment") or "")
    return dict(start=start, duration=duration, width=width, height=height, spherical=spherical,
                make=make, model=model, serial=serial, end_stamped=end_stamped,
                start_unix_time=float(exact.group(1)) if exact else None)


def probe_video(source, compressed, size_bytes, ffprobe):
    """parse_probe of one stored video (ffprobe reads only local files, under a timeout). Raises ValueError."""
    with tempfile.TemporaryDirectory(prefix="logdb-probe-") as tmp:
        if compressed:
            if size_bytes > PROBE_MAX_COMPRESSED:
                raise ValueError("stored compressed and too large to read")
            copy = Path(tmp) / "source"
            with open(copy, "wb") as out:
                for chunk in storage.chunks(source, compressed=True):
                    out.write(chunk)
            source = copy
        try:
            done = subprocess.run([ffprobe, "-v", "error", "-protocol_whitelist", "file", "-print_format", "json",
                                   "-show_format", "-show_streams", str(source)],
                                  stdin=subprocess.DEVNULL, capture_output=True, timeout=PROBE_TIMEOUT_S, check=True)
            info = json.loads(done.stdout or b"{}")
        except (OSError, subprocess.SubprocessError, ValueError) as exc:
            raise ValueError("ffprobe could not read the file") from exc
    return parse_probe(info)


# ---- EXIF (photos): the reader of attachments.js (exifTime/tiffTime), with GPS and camera added.
TYPE_SIZE = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8}


def exif_block(data):
    """The TIFF header's offset in `data` (a JPEG's APP1, or "Exif\\0\\0" + TIFF anywhere, as in HEIC/PNG/WebP)."""
    if data[:2] == b"\xff\xd8":
        p = 2
        while p + 10 < len(data):
            if data[p] != 0xFF:
                return None
            marker, length = data[p + 1], struct.unpack(">H", data[p + 2:p + 4])[0]
            if marker == 0xE1 and data[p + 4:p + 10] == b"Exif\0\0":
                return p + 10
            if marker == 0xDA:
                return None
            p += 2 + length
        return None
    i = data.find(b"Exif\0\0")
    while i >= 0:
        if data[i + 6:i + 10] in (b"MM\0*", b"II*\0"):
            return i + 6
        i = data.find(b"Exif\0\0", i + 1)
    return None


def read_exif(data, base):
    """{tag: value} of IFD0, the Exif IFD and the GPS IFD (GPS tags as ('gps', tag)). Values: str, int or float
    tuples. Raises on a broken block."""
    le = data[base:base + 2] == b"II"
    e = "<" if le else ">"

    def u16(at):
        return struct.unpack(e + "H", data[base + at:base + at + 2])[0]

    def u32(at):
        return struct.unpack(e + "I", data[base + at:base + at + 4])[0]

    def value(entry):
        kind, count = u16(entry + 2), u32(entry + 4)
        size = TYPE_SIZE.get(kind, 1) * count
        at = u32(entry + 8) if size > 4 else entry + 8
        if kind == 2:
            raw = data[base + at:base + at + count]
            return raw.split(b"\0", 1)[0].decode("latin-1").strip()
        if kind in (5, 10):
            fmt = e + ("I" if kind == 5 else "i") * 2
            out = []
            for k in range(min(count, 8)):
                n, d = struct.unpack(fmt, data[base + at + 8 * k:base + at + 8 * k + 8])
                out.append(n / d if d else 0.0)
            return tuple(out)
        if kind == 3:
            return tuple(u16(at + 2 * k) for k in range(min(count, 8)))
        if kind in (4, 9):
            return tuple(u32(at + 4 * k) for k in range(min(count, 8)))
        return tuple(data[base + at:base + at + min(count, 8)])

    def ifd(offset, prefix=None):
        found = {}
        for k in range(u16(offset)):
            entry = offset + 2 + 12 * k
            found[(prefix, u16(entry)) if prefix else u16(entry)] = value(entry)
        return found

    tags = ifd(u32(4))
    if 0x8769 in tags:
        tags.update(ifd(tags[0x8769][0]))
    if 0x8825 in tags:
        tags.update(ifd(tags[0x8825][0], "gps"))
    return tags


def photo_info(data, zone=timezone.utc):
    """What a photo's EXIF says: start (UTC: OffsetTimeOriginal, else GPS time, else the local time in `zone`),
    time_source, lat/lon/alt, make/model/serial; {} without EXIF."""
    base = exif_block(data)
    if base is None:
        return {}
    try:
        tags = read_exif(data, base)
    except (struct.error, IndexError, ValueError, ZeroDivisionError):
        return {}
    out = dict(make=tags.get(0x010F) or None, model=tags.get(0x0110) or None, serial=tags.get(0xA431) or None)
    stamp = tags.get(0x9003) or tags.get(0x9004) or tags.get(0x0132)
    m = re.match(r"(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)", stamp or "")
    gps_time = None
    day, hms = tags.get(("gps", 0x1D)), tags.get(("gps", 7))
    if isinstance(day, str) and isinstance(hms, tuple) and len(hms) == 3:
        d = re.match(r"(\d{4}):(\d\d):(\d\d)", day)
        if d:
            try:
                gps_time = datetime(int(d[1]), int(d[2]), int(d[3]), tzinfo=timezone.utc) + timedelta(
                    hours=hms[0], minutes=hms[1], seconds=hms[2])
            except ValueError:
                gps_time = None
    if m and int(m[1]) >= 2000:
        local = datetime(*(int(x) for x in m.groups()))
        zone_tag = tags.get(0x9011) or ""
        z = re.match(r"([+-])(\d\d):(\d\d)$", zone_tag)
        sub = tags.get(0x9291) or tags.get(0x9290)  # SubSecTimeOriginal
        frac = float("0." + sub) if isinstance(sub, str) and sub.isdigit() else 0.0
        if z:
            sign = 1 if z[1] == "+" else -1
            out.update(start=(local - sign * timedelta(hours=int(z[2]), minutes=int(z[3]))).replace(
                tzinfo=timezone.utc) + timedelta(seconds=frac), time_source="exif")
        elif gps_time is not None:
            out.update(start=gps_time, time_source="gps")
        else:
            out.update(start=local.replace(tzinfo=zone) + timedelta(seconds=frac), time_source="exif-local")
    elif gps_time is not None:
        out.update(start=gps_time, time_source="gps")
    lat, lon = tags.get(("gps", 2)), tags.get(("gps", 4))
    if isinstance(lat, tuple) and isinstance(lon, tuple) and len(lat) == 3 and len(lon) == 3:
        la = (lat[0] + lat[1] / 60 + lat[2] / 3600) * (-1 if tags.get(("gps", 1)) == "S" else 1)
        lo = (lon[0] + lon[1] / 60 + lon[2] / 3600) * (-1 if tags.get(("gps", 3)) == "W" else 1)
        if abs(la) <= 90 and abs(lo) <= 180 and (la or lo):
            out.update(lat=la, lon=lo)
            alt = tags.get(("gps", 6))
            if isinstance(alt, tuple) and alt:
                below = tags.get(("gps", 5))
                out["alt"] = -alt[0] if isinstance(below, tuple) and below and below[0] == 1 else alt[0]
    return out


def read_photo(source, compressed, zone=timezone.utc):
    """photo_info of one stored photo: its first megabyte, or also its last for formats keeping EXIF at the end."""
    head = b""
    for chunk in storage.chunks(source, compressed=compressed):
        head += chunk
        if len(head) >= EXIF_READ:
            break
    info = photo_info(head, zone)
    if not info and not compressed:
        with open(source, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            if size > EXIF_READ:
                f.seek(max(EXIF_READ, size - EXIF_READ))
                info = photo_info(f.read(), zone)
    return info


def camera_key(make, model, serial):
    """make + model + serial, the camera a choice of onboard/ground is remembered for; None when unknown."""
    parts = [str(p).strip() for p in (make, model, serial) if p and str(p).strip()]
    return " ".join(parts)[:200] or None


def effective_kind(row):
    """video, video360 or photo, with the Edit file override of the projection."""
    if row["kind"] in ("video", "video360") and row["projection"]:
        return "video360" if row["projection"] == "equirect" else "video"
    return row["kind"]


def is_360_camera(row, filename):
    """Insta360 and 360° files: onboard by default, and their choice is not remembered per camera (these cameras
    move between aircraft and the ground a lot)."""
    return (effective_kind(row) == "video360" or Path(filename).suffix.lower() in ARCHIVE_360
            or "insta360" in (row["camera"] or "").lower())


def distance_m(lat1, lon1, lat2, lon2):
    k = math.pi / 180
    x = (lon2 - lon1) * k * math.cos((lat1 + lat2) / 2 * k)
    return math.hypot(x, (lat2 - lat1) * k) * 6371000


def gps_origin(row, start, track):
    """onboard / ground from a photo's own GPS against the aircraft at that time (track: [(utc, lat, lon, alt)]
    sorted by time); None when it cannot tell."""
    if row["lat"] is None or row["position_source"] != "exif" or start is None or not track:
        return None
    near = min(track, key=lambda p: abs(p[0] - start))
    if abs(near[0] - start) > 5:
        return None
    apart = distance_m(row["lat"], row["lon"], near[1], near[2])
    high = row["alt"] is not None and near[3] is not None and abs(row["alt"] - near[3]) > ONBOARD_HEIGHT_M
    return "onboard" if apart <= ONBOARD_M and not high else "ground"


def guess_origin(row, filename, remembered, start=None, track=None):
    """The guess for a file without a manual choice: GPS against the aircraft (photos), else onboard for Insta360 and
    360° files, else the choice remembered for the camera, else ground."""
    found = gps_origin(row, start, track)
    if found:
        return found
    if is_360_camera(row, filename):
        return "onboard"
    return remembered or "ground"


def hours_off(start, duration, takeoff, landing):
    """The whole number of hours (≤ 14, not 0) that brings a file's time onto the flight when it does not touch it
    (a camera writing local time as UTC), else None. start/takeoff/landing: Unix seconds."""
    if start is None or takeoff is None:
        return None
    landing = landing if landing is not None else takeoff
    end = start + (duration or 0)
    margin = 600
    if end >= takeoff - margin and start <= landing + margin:
        return None
    best = None
    for h in sorted(range(-HOURS_MAX, HOURS_MAX + 1), key=abs):
        if not h:
            continue
        a, b = start + h * 3600, end + h * 3600
        if b >= takeoff - margin and a <= landing + margin:
            overlap = min(b, landing) - max(a, takeoff)
            if best is None or overlap > best[1] + 1:
                best = (h, overlap)
    return best[0] * 3600 if best else None
