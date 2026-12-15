"""Flight transcripts: what was said around a flight, uploaded by the Paparazzi GCS as a flight file.

The GCS uploads `<time>__transcript.json` (see the technical guide, Transcripts); files from before that format, a
readable `<time>__transcript.txt` with local clock times, are read too. Only lines the GCS uploaded are shown: lines
left out in its review are not in the file. A newer upload of a transcript replaces the older one on a flight
(it is not kept as an earlier version), so removed lines are gone from the server too."""
import json
import re
from datetime import datetime, timedelta, timezone

FORMAT = "paparazzi-transcript"
MAX_BYTES = 8 * 2**20       # a flight's transcript is a few kB; larger files are not read
MAX_LINES = 20000
TEXT_MAX = 2000


def kind(filename):
    """"json" or "text" for a transcript file name, else None."""
    name = (filename or "").lower()
    if name.endswith("transcript.json"):
        return "json"
    if name.endswith("transcript.txt"):
        return "text"
    return None


def _number(value):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _text(value, limit=TEXT_MAX):
    return str(value).strip()[:limit] if isinstance(value, (str, int, float)) and not isinstance(value, bool) else ""


def parse_json(data):
    """The transcript dict of an uploaded JSON transcript: start, end, speakers, engine, language, reviewed, audio
    [{file, label, start}], lines [{start, end, speaker, text}] (Unix seconds); ValueError when it is not one."""
    doc = json.loads(data)
    if not isinstance(doc, dict) or doc.get("format") != FORMAT or not isinstance(doc.get("lines"), list):
        raise ValueError("not a Paparazzi transcript")
    lines = []
    for item in doc["lines"][:MAX_LINES]:
        if not isinstance(item, dict) or _number(item.get("start")) is None or not _text(item.get("text")):
            continue
        start = _number(item["start"])
        end = _number(item.get("end"))
        lines.append({"start": start, "end": end if end is not None and end >= start else start,
                      "speaker": _text(item.get("speaker"), 80), "text": _text(item["text"])})
    lines.sort(key=lambda s: s["start"])
    audio = [{"file": _text(a.get("file"), 255), "label": _text(a.get("label"), 80), "start": _number(a.get("start"))}
             for a in doc.get("audio") or [] if isinstance(a, dict) and _text(a.get("file"), 255)
             and _number(a.get("start")) is not None]
    speakers = [_text(s, 80) for s in doc.get("speakers") or [] if _text(s, 80)]
    return {"start": _number(doc.get("start")), "end": _number(doc.get("end")),
            "speakers": speakers or list(dict.fromkeys(s["speaker"] for s in lines if s["speaker"])),
            "engine": _text(doc.get("engine"), 200), "language": _text(doc.get("language"), 20),
            "reviewed": doc.get("reviewed") is True, "audio": audio, "lines": lines}


HEADER = re.compile(r"^(.*), (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) - (\d\d:\d\d:\d\d) \(local time\)$")
TAKEOFF = re.compile(r"^Takeoff (\d\d:\d\d:\d\d), landing (\d\d:\d\d:\d\d)")
LINE = re.compile(r"^(\d\d:\d\d:\d\d)  (?:T[+-]\d\d+:\d\d  )?([^:]{1,80}): (.*)$")
ENGINE = re.compile(r"^Transcribed automatically with (.+): check the audio")


def parse_text(data, takeoff_utc):
    """The transcript dict (as parse_json) of an older readable transcript. Its clock times are local time without
    a time zone: the offset is taken from its first "Takeoff" line and the flight's takeoff (UTC), rounded to a
    quarter of an hour. ValueError when it is not one or the offset cannot be found."""
    text = data.decode("utf-8", errors="replace").splitlines()
    head = HEADER.match(text[0].strip()) if text else None
    if not head:
        raise ValueError("not a Paparazzi transcript")
    day = datetime.strptime(head.group(2), "%Y-%m-%d").replace(tzinfo=timezone.utc)
    takeoffs = [m.group(1) for m in map(TAKEOFF.match, text[1:6]) if m]
    if not takeoffs or not takeoff_utc:
        raise ValueError("no takeoff time to place the transcript in UTC")
    flight = datetime.fromisoformat(str(takeoff_utc).replace("Z", "+00:00"))
    flight = flight if flight.tzinfo else flight.replace(tzinfo=timezone.utc)

    def at(clock, base):
        h, m, s = map(int, clock.split(":"))
        return base + timedelta(hours=h, minutes=m, seconds=s)
    # the local takeoff of the clip that is nearest to this flight's takeoff, on the day of the header or the next one
    local = min((at(t, day + timedelta(days=d)) for t in takeoffs for d in (0, 1)),
                key=lambda t: abs((t - flight).total_seconds() / 900 - round((t - flight).total_seconds() / 900)))
    offset = round((local - flight).total_seconds() / 900) * 900
    if abs(offset) > 14 * 3600:
        raise ValueError("no takeoff time to place the transcript in UTC")

    def utc(clock, previous):
        t = at(clock, day).timestamp() - offset
        while previous is not None and t < previous - 12 * 3600:  # past midnight
            t += 86400
        return t
    start = utc(head.group(3), None)
    end = utc(head.group(4), start)
    engine, lines, last = "", [], start
    for row in text[1:MAX_LINES]:
        if m := ENGINE.match(row):
            engine = m.group(1)
        elif m := LINE.match(row):
            last = utc(m.group(1), last)
            lines.append({"start": last, "end": last, "speaker": m.group(2).strip(), "text": m.group(3).strip()[:TEXT_MAX]})
    speakers = next((r[len("Speakers: "):].split(", ") for r in text[1:8] if r.startswith("Speakers: ")), [])
    return {"start": start, "end": end, "speakers": [s for s in speakers if s]
            or list(dict.fromkeys(s["speaker"] for s in lines)), "engine": engine, "language": "",
            "reviewed": "(reviewed)" in head.group(1), "audio": [], "lines": lines}


CLIP = re.compile(r"^(\d\d_\d\d_\d\d__\d\d_\d\d_\d\d)__")


def clip_start(filename, start):
    """When the recording uploaded with a transcript starts (Unix seconds), from the local time in their name. The
    transcript itself can start up to a quarter of an hour earlier: a review may keep talk from before the recording
    was cut. (Time zones differ by quarters of an hour, so the rest of the difference is that time.)"""
    m = CLIP.match(filename)
    if not m or start is None:
        return start
    try:
        named = datetime.strptime(m.group(1), "%y_%m_%d__%H_%M_%S").replace(tzinfo=timezone.utc).timestamp()
    except ValueError:
        return start
    return start + (named - int(start)) % 900


def parse(filename, data, takeoff_utc):
    """The transcript dict of a stored transcript file, or None when it cannot be read."""
    try:
        return parse_json(data) if kind(filename) == "json" else parse_text(data, takeoff_utc)
    except (ValueError, TypeError, UnicodeDecodeError):
        return None
