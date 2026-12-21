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


USES = ("usual", "sometimes", "rarely")


def parse_fields(text):
    """[{name, min_m, max_m, use, note}] from lines such as "Testveld 8: 80-100 m ★ Taxitrack": height, ★ (usual) or
    "rarely" (hidden in Plan flight unless asked for) and note are optional; without either mark: sometimes. The lines'
    order is the order Plan flight tries fields to pre-tick."""
    if not isinstance(text, str) or len(text) > 3000:
        raise ValueError("Fields: at most 3000 characters.")
    out = []
    for line in text.splitlines():
        if not line.strip():
            continue
        name, _, rest = line.partition(":")
        m = re.match(r"\s*(?:(\d{1,4})\s*[-–]\s*(\d{1,4})\s*m\b)?\s*(★|usual\b|rarely\b)?\s*(.*)$", rest, re.I)
        name = name.strip()
        if not name or len(name) > 80:
            raise ValueError(f"Fields: write each as \"name: 0-50 m ★ note\" ({line.strip()[:40]}).")
        lo, hi = (int(m[1]), int(m[2])) if m[1] else (None, None)
        if lo is not None and lo > hi:
            raise ValueError(f"Fields: {name} goes from {lo} to {hi} m.")
        mark = (m[3] or "").lower()
        use = "usual" if mark in ("★", "usual") else "rarely" if mark == "rarely" else "sometimes"
        if key(name) in {key(f["name"]) for f in out}:
            raise ValueError(f"Fields: {name} is there twice.")
        out.append(dict(name=name, min_m=lo, max_m=hi, use=use, note=m[4].strip()[:80]))
    if len(out) > MAX_FIELDS:
        raise ValueError(f"Fields: at most {MAX_FIELDS}.")
    return out


def fields_text(fields):
    return "\n".join(f["name"] + ":" + (f" {f['min_m']}-{f['max_m']} m" if f["min_m"] is not None else "")
                     + {"usual": " ★", "rarely": " rarely"}.get(f.get("use"), "")
                     + (f" {f['note']}" if f.get("note") else "") for f in fields)


def key(name):
    """A field's key for matching SuperSaaS resources to the settings: its number (Testveld 8, Testveld8, 8), else
    its name in lower case."""
    m = re.search(r"(\d+)\s*$", name or "")
    return m[1].lstrip("0") or "0" if m else (name or "").strip().lower()


def parse_questions(text):
    """[{number, label, value, shown}] from lines "7 | Drone type | VTOL" or "1 | Pilot known | Ja = Yes": the booking
    form's questions (number as in the page's form[7]) in your own words, with the answer the server sends on every
    booking (value, in their language) and how the logbook shows it (shown, optional)."""
    if not isinstance(text, str) or len(text) > 5000:
        raise ValueError("Form: at most 5000 characters.")
    out = []
    for line in text.splitlines():
        if not line.strip():
            continue
        parts = [p.strip() for p in line.split("|")]
        if len(parts) != 3 or not parts[0].isdigit() or not parts[1]:
            raise ValueError(f"Form: write each question as \"number | question | answer\" ({line.strip()[:40]}).")
        value, _, shown = parts[2].partition("=")
        out.append(dict(number=int(parts[0]), label=parts[1][:120], value=value.strip()[:200], shown=shown.strip()[:80]))
    if len(out) > 30 or len({q["number"] for q in out}) != len(out):
        raise ValueError("Form: at most 30 questions, each number once.")
    return out


def questions_text(questions):
    return "\n".join(f"{q['number']} | {q['label']} | {q['value']}" + (f" = {q['shown']}" if q.get("shown") else "")
                     for q in questions)


def questions_of(cfg):
    try:
        return json.loads(cfg["questions"] or "[]")
    except ValueError:
        return []


def answers(cfg):
    """{question number: answer} sent with every booking."""
    return {str(q["number"]): q["value"] for q in questions_of(cfg)}


def answers_brief(cfg):
    """The answers as Plan flight and the settings show them: "VTOL · Test · VLOS · 10 · rest Yes"."""
    shown = [q.get("shown") or q["value"] for q in questions_of(cfg)]
    common = max(set(shown), key=shown.count) if shown else None
    if common and shown.count(common) > 2:
        return " · ".join(x for x in shown if x != common) + f" · rest {common}"
    return " · ".join(shown)


# the settings' names in supersaas.py -> the places columns that hold them
COLUMNS = dict(account="supersaas_account", schedule="supersaas_schedule", schedule_id="supersaas_schedule_id",
               login="supersaas_login", checksum="supersaas_checksum", block_minutes="supersaas_block_minutes",
               fields="supersaas_fields", booking_name="supersaas_name", mobile="supersaas_mobile",
               questions="supersaas_form", map="supersaas_map", map_type="supersaas_map_type")


def settings_of(place):
    """A places row's SuperSaaS settings as a dict (cfg): account, schedule, schedule_id, login, checksum, ..."""
    return dict(place_id=place["id"], **{k: place[c] for k, c in COLUMNS.items()})


def config(con, place_id):
    """The SuperSaaS settings (cfg) of a location booked there, or None."""
    r = con.execute("SELECT * FROM places WHERE id=? AND booking_mode='supersaas'", (place_id,)).fetchone()
    return settings_of(r) if r else None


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


STALE_MAX = 3600  # seconds an older answer may still be shown (free(stale=True)) while a new one is asked


def free(cfg, day, fresh=False, stale=False):
    """Free blocks on a day (YYYY-MM-DD): [{field, resource_id, start, end}] in local time, cached FREE_TTL (fresh:
    ask again). stale (the agenda's bands, never for booking): an answer up to STALE_MAX older is returned at once and
    a new one asked in the background."""
    key = (cfg["account"], cfg["schedule_id"], cfg["login"], cfg["block_minutes"], day)
    with _lock:
        hit = _cache.get(key)
        if hit and hit[0] > time.monotonic() and not fresh:
            return hit[1]
        old = hit[1] if hit and stale and not fresh and hit[0] + STALE_MAX > time.monotonic() else None
        ask = old is not None and key not in _asking
        if ask:
            _asking.add(key)
    if old is not None:
        if ask:
            threading.Thread(target=_ask_again, args=(dict(cfg), day, key), daemon=True).start()
        return old
    data = _get(f"/api/free/{int(cfg['schedule_id'])}.json",
                {**_auth(cfg), "from": f"{day} 00:00:00", "length": cfg["block_minutes"], "maxresults": 200})
    out = [dict(field=s.get("name") or str(s.get("id")), resource_id=s.get("id"), start=s["start"][:16],
                end=s["finish"][:16]) for s in data.get("slots") or []
           if str(s.get("start", "")).startswith(day) and s.get("finish")]
    with _lock:
        if len(_cache) > 500:
            _cache.clear()
        _cache[key] = (time.monotonic() + FREE_TTL, out)
    return out


_asking = set()  # cache keys asked again in the background


def _ask_again(cfg, day, key):
    try:
        free(cfg, day, fresh=True)
    except SuperSaasError:
        pass
    finally:
        with _lock:
            _asking.discard(key)


def grid(cfg, day, rows):
    """The day as blocks × fields for Plan flight: {blocks: [{start, end}], fields: [{name, min_m, max_m, use, note,
    rank}], free: [[field, start], ...]}. Fields are SuperSaaS's (named as there) with the settings' heights, use and
    note; rank is their place in the settings (the order to pre-tick; None: not in the settings)."""
    starts = sorted({r["start"][11:] for r in rows})
    length = datetime.timedelta(minutes=cfg["block_minutes"])
    blocks = [dict(start=f"{day}T{s}", end=(datetime.datetime.strptime(f"{day}T{s}", "%Y-%m-%dT%H:%M") + length)
                   .strftime("%Y-%m-%dT%H:%M")) for s in starts]
    settings = {key(f["name"]): (i, f) for i, f in enumerate(fields_of(cfg))}
    names = list(dict.fromkeys([r["field"] for r in rows] + [f["name"] for _, f in settings.values()]))
    by_key = {}
    for n in names:  # SuperSaaS's name wins over the settings' for the same field
        by_key.setdefault(key(n), n)
    fields = []
    for k, n in by_key.items():
        rank, f = settings.get(k, (None, {}))
        fields.append(dict(name=n, min_m=f.get("min_m"), max_m=f.get("max_m"), use=f.get("use", "sometimes"),
                           note=f.get("note", ""), rank=rank))
    fields.sort(key=lambda f: (int(key(f["name"])) if key(f["name"]).isdigit() else 10**6, f["name"]))
    return dict(blocks=blocks, fields=fields, free=[[r["field"], r["start"]] for r in rows])


def our_bookings(cfg, from_day):
    """The shared login's bookings on this schedule from a day on (not deleted)."""
    data = _get("/api/agenda.json", {**_auth(cfg), "account": cfg["account"], "from": from_day})
    return [b for b in data.get("bookings") or []
            if not b.get("deleted") and (cfg["schedule_id"] is None or b.get("schedule_id") == cfg["schedule_id"])]


DAY_TTL = 3600  # seconds a day's bookings are kept for flight pages
_days = {}


def bookings_on(cfg, day):
    """Our bookings on one day (for flights flown there without a planned slot), cached DAY_TTL: [brief]."""
    k = (cfg["account"], cfg["schedule_id"], cfg["login"], day)
    with _lock:
        hit = _days.get(k)
        if hit and hit[0] > time.monotonic():
            return hit[1]
    out = [brief(b) for b in our_bookings(cfg, day) if str(b.get("start", ""))[:10] == day]
    with _lock:
        if len(_days) > 500:
            _days.clear()
        _days[k] = (time.monotonic() + DAY_TTL, out)
    return out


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


def schedule_id(cfg):
    """The schedule's number (rp_id=...), which its page shows only to a logged-in user: logs in as the shared login."""
    m = RP_ID.search(Session(cfg, None).landing)
    if not m:
        raise SuperSaasError("The schedule page does not show its number after logging in; check the address, login and"
                             " checksum, or enter the number under Schedule no.")
    return int(m[1])


RP_ID = re.compile(r"\brp_id\s*[=:]\s*(\d+)")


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
        self.landing = self._open(login_url(cfg, day), read=True)  # the schedule page, logged in

    def _open(self, url, data=None, read=False):
        """The address the request ends on, or with read the page's text."""
        headers = dict(BROWSER_HEADERS)
        if data is not None:
            headers.update({"Origin": BASE, "Referer": self.page,
                            "Content-Type": "application/x-www-form-urlencoded"})
        try:
            with self.opener.open(Request(url, data=urlencode(data).encode() if data is not None else None,
                                          headers=headers), timeout=TIMEOUT) as response:
                return response.read(2_000_000).decode("utf-8", "replace") if read else response.geturl()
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


def brief(b):
    """One of our bookings as stored in operation_slots.supersaas_found: {id, field, start, end, status, state, ref}
    (status: SuperSaaS's own words; state: see state_of; ref: the slot's number from its name, {reference}, or None)."""
    m = REFERENCE.search(str(b.get("full_name") or ""))
    return dict(id=b.get("id"), field=b.get("res_name") or b.get("resource_name") or "", start=str(b.get("start"))[:16],
                end=str(b.get("finish"))[:16], status=b.get("status_message") or "", state=state_of(b),
                ref=int(m[1]) if m else None)


def state_of(b):
    """Where a booking is in the location's approval and payment: 'paid', 'approved', 'waiting' (for approval or
    payment) or None (unknown, or the location asks neither). SuperSaaS does not document its codes: 4 waits for
    payment authorisation (just booked), 10 asks for payment, 100 is approved, 102 paid (seen on the schedule page);
    else its words (Dutch or English) tell."""
    code, words = b.get("status"), str(b.get("status_message") or "").lower()
    if code == 100:
        return "approved"
    if isinstance(code, int) and 100 < code < 110 or re.search(r"betaling ontvangen|betaald|payment received|\bpaid\b", words):
        return "paid"
    if re.search(r"goedgekeurd|approved", words) and not re.search(r"niet goedgekeurd|not approved|unapproved", words):
        return "approved"
    if code in (4, 10) or re.search(r"wacht|waiting|pending|betalingsinformatie|payment", words):
        return "waiting"
    return None


NAME_MAX = 50
REFERENCE = re.compile(r"\bS(\d{1,9})\b")


def booking_name(template, slot_id, booker=""):
    """The name put on a booking: the location's name with {reference} (S<slot>) and {booker} filled in, at most
    NAME_MAX characters; the other text is shortened so that the reference stays whole."""
    ref = f"S{slot_id}"
    text = template.replace("{booker}", booker or "")
    before, tag, after = text.partition("{reference}")
    if not tag:
        return " ".join(text.split())[:NAME_MAX]
    before, after = " ".join(before.split()), " ".join(after.split())
    after = after[:max(0, NAME_MAX - len(ref) - len(before) - (len(before) > 0) - 1)] if after else ""
    before = before[:max(0, NAME_MAX - len(ref) - (len(after) + 1 if after else 0) - 1)] if before else ""
    return " ".join(x for x in (before, ref, after) if x)


def covered(block, found):
    """Whether one of our bookings holds a ticked block (same field, overlapping)."""
    return any(key(f["field"]) == key(block["field"]) and f["start"] < block["end"] and f["end"] > block["start"]
               for f in found)


WAKE = threading.Event()


def wake():
    """Ask the worker (supersaas_booking.start_supersaas) to book and cancel now; it also runs every minute."""
    WAKE.set()
