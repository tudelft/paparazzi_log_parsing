"""A location booked through SuperSaaS (e.g. Unmanned Valley's fields), read with the checksum of one shared login.

The checksum (MD5 of account, the account's API key and the login, given to us by the location) reads through the
API: free blocks (/api/free), the shared login's own bookings (/api/agenda) and their forms (/api/forms). Booking and
cancelling through the API need the location's administrator key, so the server books the way a person does on the
schedule page (book, cancel): it logs in with the checksum (/api/login) and sends the page's own reservation form with
the form answers, then checks through the API that the booking is there. SuperSaaS and the location agreed to this
(their schedule pages turn away clients that do not look like a browser, hence BROWSER_HEADERS). The checksum never
goes to a browser except inside the login link given to a booker (Book there).
"""
import datetime
import http.cookiejar
import json
import re
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPCookieProcessor, Request, build_opener, urlopen

BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml", "Accept-Language": "nl,en;q=0.8"}

BASE = "https://www.supersaas.com"
TIMEOUT = 15
FREE_TTL = 300  # seconds a day's free blocks are cached
SYNC_EVERY = 600  # seconds between looks for our bookings (mail thread); a slot that is opened looks after SYNC_OPEN
SYNC_OPEN = 120
MAX_FIELDS = 30
_cache, _lock = {}, threading.Lock()


class SuperSaasError(Exception):
    pass


def parse_page(url):
    """(account, schedule) from a schedule page address, e.g. https://www.supersaas.com/schedule/Account/Name."""
    if not isinstance(url, str):
        raise ValueError("The schedule page is the address of its SuperSaaS page.")
    parts = [p for p in urlsplit(url.strip()).path.split("/") if p]
    if len(parts) != 3 or parts[0] != "schedule" or not all(re.fullmatch(r"[\w.-]{1,80}", p) for p in parts[1:]):
        raise ValueError("The schedule page looks like https://www.supersaas.com/schedule/<account>/<schedule>.")
    return parts[1], parts[2]


def parse_fields(text):
    """[{name, min_m, max_m, note}] from lines such as "Testveld 1: 0-50 m small field" (height and note optional)."""
    if not isinstance(text, str) or len(text) > 3000:
        raise ValueError("Fields: at most 3000 characters.")
    out = []
    for line in text.splitlines():
        if not line.strip():
            continue
        name, _, rest = line.partition(":")
        m = re.match(r"\s*(\d{1,4})\s*[-–]\s*(\d{1,4})\s*m\b\s*(.*)$", rest)
        if not name.strip() or len(name.strip()) > 80 or (rest.strip() and not m):
            raise ValueError(f"Fields: write each as \"name: 0-50 m note\" ({line.strip()[:40]}).")
        lo, hi = (int(m[1]), int(m[2])) if m else (None, None)
        if lo is not None and lo > hi:
            raise ValueError(f"Fields: {name.strip()} goes from {lo} to {hi} m.")
        out.append(dict(name=name.strip(), min_m=lo, max_m=hi, note=(m[3].strip()[:80] if m else "")))
    if len(out) > MAX_FIELDS:
        raise ValueError(f"Fields: at most {MAX_FIELDS}.")
    return out


def fields_text(fields):
    return "\n".join(f["name"] + (f": {f['min_m']}-{f['max_m']} m" + (f" {f['note']}" if f["note"] else "")
                                  if f["min_m"] is not None else "") for f in fields)


def parse_questions(text):
    """[{number, label, options, default}] from lines "7 | Type drone | Multirotor, VTOL | VTOL": the booking form's
    questions (number as in the page's form[7]); options empty for free text."""
    if not isinstance(text, str) or len(text) > 5000:
        raise ValueError("Form questions: at most 5000 characters.")
    out = []
    for line in text.splitlines():
        if not line.strip():
            continue
        parts = [p.strip() for p in line.split("|")]
        if len(parts) != 4 or not parts[0].isdigit() or not parts[1]:
            raise ValueError(f"Form questions: write each as \"number | question | options | default\" "
                             f"({line.strip()[:40]}).")
        options = [o.strip() for o in parts[2].split(",") if o.strip()]
        if options and parts[3] and parts[3] not in options:
            raise ValueError(f"Form question {parts[0]}: the default must be one of its options.")
        out.append(dict(number=int(parts[0]), label=parts[1][:120], options=[o[:80] for o in options][:20],
                        default=parts[3][:80]))
    if len(out) > 30 or len({q["number"] for q in out}) != len(out):
        raise ValueError("Form questions: at most 30, each number once.")
    return out


def questions_text(questions):
    return "\n".join(f"{q['number']} | {q['label']} | {', '.join(q['options'])} | {q['default']}" for q in questions)


def questions_of(cfg):
    try:
        return json.loads(cfg["questions"] or "[]")
    except ValueError:
        return []


def parse_answers(cfg, raw):
    """{number: answer} for the booking form from Plan flight; missing ones take the question's default."""
    if raw is not None and not isinstance(raw, dict):
        raise ValueError("form answers must be {question number: answer}.")
    raw = raw or {}
    out = {}
    for q in questions_of(cfg):
        value = raw.get(str(q["number"]), q["default"])
        if not isinstance(value, str) or len(value) > 200 or (q["options"] and value not in q["options"]):
            raise ValueError(f"Answer \"{q['label']}\" with one of: {', '.join(q['options'])}.")
        out[str(q["number"])] = value
    return out


def parse_starts(text):
    """Block start times "08:30, 10:30" as sorted HH:MM; empty: any start SuperSaaS offers."""
    starts = sorted({s.strip() for s in (text or "").replace(";", ",").split(",") if s.strip()})
    if len(starts) > 24 or any(not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", s) for s in starts):
        raise ValueError("Block starts: times such as 08:30, 10:30 (at most 24).")
    return ",".join(starts)


def config(con, place_id):
    """The active SuperSaaS settings of a location (sqlite Row), or None."""
    return con.execute("SELECT * FROM place_supersaas WHERE place_id=? AND active=1", (place_id,)).fetchone()


def fields_of(cfg):
    try:
        return json.loads(cfg["fields"] or "[]")
    except ValueError:
        return []


def is_booker(con, place_id, user):
    """Administrators and the location's bookers may open SuperSaaS logged in as the shared login."""
    return bool(user["is_admin"]) or con.execute("SELECT 1 FROM place_bookers WHERE place_id=? AND user_id=?",
                                                 (place_id, user["id"])).fetchone() is not None


def bookers(con, place_id):
    """Ids of who may book there: the location's bookers and the active administrators."""
    return [r[0] for r in con.execute(
        "SELECT u.id FROM users u WHERE u.is_active=1 AND u.is_external=0 AND (u.is_admin=1 OR u.id IN"
        " (SELECT user_id FROM place_bookers WHERE place_id=?)) ORDER BY u.id", (place_id,))]


def _get(path, params):
    url = f"{BASE}{path}?{urlencode(params)}"
    try:
        with urlopen(Request(url, headers={"Accept": "application/json", "User-Agent": "flight-logbook"}),
                     timeout=TIMEOUT) as response:
            return json.loads(response.read().decode("utf-8"))
    except HTTPError as exc:
        status = exc.code
        raise SuperSaasError("SuperSaaS refused the checksum or login (401)." if status == 401
                             else f"SuperSaaS answered HTTP {status}.") from None
    except (URLError, TimeoutError, OSError) as exc:
        raise SuperSaasError(f"SuperSaaS could not be reached ({getattr(exc, 'reason', exc)}).") from None
    except ValueError:
        raise SuperSaasError("SuperSaaS sent an answer that is not JSON.") from None


def _auth(cfg):
    return {"user": cfg["login"], "checksum": cfg["checksum"]}


def free(cfg, day):
    """Free blocks on a day (YYYY-MM-DD): [{field, resource_id, start, end}] in local time, cached FREE_TTL."""
    key = (cfg["account"], cfg["schedule_id"], cfg["login"], cfg["block_minutes"], cfg["block_starts"], day)
    with _lock:
        hit = _cache.get(key)
        if hit and hit[0] > time.monotonic():
            return hit[1]
    data = _get(f"/api/free/{int(cfg['schedule_id'])}.json",
                {**_auth(cfg), "from": f"{day} 00:00:00", "length": cfg["block_minutes"], "maxresults": 200})
    starts = set(filter(None, (cfg["block_starts"] or "").split(",")))
    out = [dict(field=s.get("name") or str(s.get("id")), resource_id=s.get("id"), start=s["start"][:16],
                end=s["finish"][:16]) for s in data.get("slots") or []
           if str(s.get("start", "")).startswith(day) and s.get("finish") and (not starts or s["start"][11:16] in starts)]
    with _lock:
        if len(_cache) > 500:
            _cache.clear()
        _cache[key] = (time.monotonic() + FREE_TTL, out)
    return out


def grid(cfg, day, rows):
    """The day as blocks × fields for Plan flight and the agenda: {blocks: [{start, end}], fields: [{name, min_m,
    max_m, note}], free: [[field, start], ...]}. Fields are the configured ones in their order, then others found."""
    starts = [s for s in (cfg["block_starts"] or "").split(",") if s]
    length = datetime.timedelta(minutes=cfg["block_minutes"])
    if not starts:
        starts = sorted({r["start"][11:] for r in rows})
    blocks = [dict(start=f"{day}T{s}", end=(datetime.datetime.strptime(f"{day}T{s}", "%Y-%m-%dT%H:%M") + length)
                   .strftime("%Y-%m-%dT%H:%M")) for s in starts]
    fields = fields_of(cfg)
    known = {f["name"] for f in fields}
    for r in rows:
        if r["field"] not in known:
            known.add(r["field"])
            fields.append(dict(name=r["field"], min_m=None, max_m=None, note=""))
    return dict(blocks=blocks, fields=fields, free=[[r["field"], r["start"]] for r in rows])


def our_bookings(cfg, from_day):
    """The shared login's bookings on this schedule from a day on (not deleted)."""
    data = _get("/api/agenda.json", {**_auth(cfg), "account": cfg["account"], "from": from_day})
    return [b for b in data.get("bookings") or []
            if not b.get("deleted") and (cfg["schedule_id"] is None or b.get("schedule_id") == cfg["schedule_id"])]


def form(cfg, form_id):
    """The answers of a filled-in form ({question number: answer}), or {} when it cannot be read."""
    try:
        data = _get("/api/forms.json", {**_auth(cfg), "account": cfg["account"], "id": int(form_id)})
    except SuperSaasError:
        return {}
    content = data.get("content") if isinstance(data, dict) else None
    return {str(k): str(v)[:200] for k, v in content.items()} if isinstance(content, dict) else {}


def login_url(cfg, day=None):
    """The address that logs a browser in as the shared login and opens the schedule (on a day): a secret."""
    after = f"/schedule/{cfg['account']}/{cfg['schedule']}"
    if day:
        after += f"?view=day&day={int(day[8:10])}&month={int(day[5:7])}&year={int(day[:4])}"
    return f"{BASE}/api/login?" + urlencode({"account": cfg["account"], "user[name]": cfg["login"],
                                             "checksum": cfg["checksum"], "after": after})


def schedule_url(cfg, day=None):
    """The schedule page (on a day) without logging in."""
    url = f"{BASE}/schedule/{cfg['account']}/{cfg['schedule']}"
    return url + (f"?view=day&day={int(day[8:10])}&month={int(day[5:7])}&year={int(day[:4])}" if day else "")


def form_time(t):
    """A local time (YYYY-MM-DDTHH:MM) as the schedule page's form writes it: DD/MM/YYYY  H:MM (two spaces)."""
    d = datetime.datetime.strptime(t, "%Y-%m-%dT%H:%M")
    return f"{d.day:02d}/{d.month:02d}/{d.year}  {d.hour}:{d.minute:02d}"


class Session:
    """The schedule page as the shared login, for book and cancel (a few requests; then dropped)."""

    def __init__(self, cfg, day):
        self.cfg, self.day = cfg, day
        self.page = schedule_url(cfg, day)
        self.opener = build_opener(HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self._open(login_url(cfg, day))

    def _open(self, url, data=None):
        headers = dict(BROWSER_HEADERS)
        if data is not None:
            headers.update({"Origin": BASE, "Referer": self.page,
                            "Content-Type": "application/x-www-form-urlencoded"})
        try:
            with self.opener.open(Request(url, data=urlencode(data).encode() if data is not None else None,
                                          headers=headers), timeout=TIMEOUT) as response:
                return response.geturl()
        except HTTPError as exc:
            raise SuperSaasError(f"The schedule page answered HTTP {exc.code}.") from None
        except (URLError, TimeoutError, OSError) as exc:
            raise SuperSaasError(f"SuperSaaS could not be reached ({getattr(exc, 'reason', exc)}).") from None

    def book(self, resource_id, start, end, name, mobile, answers):
        """Send the reservation with the form answers ({question number: answer}); returns the page it ends on."""
        data = {"reservation[start_time]": form_time(start), "reservation[finish_time]": form_time(end),
                "reservation[resource_id]": resource_id, "reservation[full_name]": name[:50],
                "reservation[mobile]": (mobile or "")[:31], "reservation[repeater]": "0",
                "reservation[until_time]": "", **{f"form[{k}]": v for k, v in answers.items()},
                "form_commit": "Versturen"}
        return self._open(self.page, data)

    def cancel(self, booking_id):
        return self._open(self.page, {"oldres[id]": int(booking_id), "destroy": ""})


def match(found, start, end):
    """Our bookings that overlap a slot (local times), as stored in operation_supersaas.found."""
    return [b for b in found if b["start"] < end and b["end"] > start]


def brief(b, cfg, forms=None):
    """One of our bookings as stored: {id, field, start, end, status, price, form}."""
    forms = forms if forms is not None else {}
    fid = b.get("form_id")
    return dict(id=b.get("id"), field=b.get("res_name") or b.get("resource_name") or "", start=str(b.get("start"))[:16],
                end=str(b.get("finish"))[:16], status=b.get("status_message") or "", price=b.get("price"),
                form=forms.get(fid) if fid in forms else (form(cfg, fid) if fid else {}))


_wake = threading.Event()


def wake():
    """Ask the booking worker to run now (it also runs on a timer)."""
    _wake.set()
