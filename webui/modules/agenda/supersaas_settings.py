"""The SuperSaaS settings of a location (places.supersaas_*, place_bookers): read from Edit location, saved, shown again
to administrators and tested. See supersaas.py for what they mean."""
import datetime
import json
import re

from . import supersaas

desk = None  # what the agenda offers a booking provider (desk.Desk), set by supersaas_provider.provide


def supersaas_from_body(con, body, place_id):
    """A location's SuperSaaS settings from PUT /api/admin/places (or its Test) as a dict (cfg, see
    supersaas.settings_of); missing keys keep the stored ones. Keys: supersaas_page (the schedule page address), supersaas_login,
    supersaas_checksum (empty keeps the stored one), supersaas_name, supersaas_mobile, supersaas_block_minutes,
    supersaas_fields and supersaas_form (text, see supersaas.parse_fields and parse_questions) and optionally
    supersaas_schedule_id (else read from the page when the page is new). ValueError when invalid."""
    old = supersaas.settings_of(con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone())
    page = body.get("supersaas_page")
    account, schedule = supersaas.parse_page(page) if page or not old.get("account") \
        else (old["account"], old["schedule"])
    login = body.get("supersaas_login", old.get("login") or "")
    checksum = (body.get("supersaas_checksum") or "").strip() or old.get("checksum") or ""
    if not isinstance(login, str) or not login.strip() or len(login) > 200:
        raise ValueError("Enter the SuperSaaS login the checksum belongs to.")
    if not re.fullmatch(r"[0-9a-fA-F]{32}", checksum):
        raise ValueError("The checksum is the 32-character MD5 hash from the location.")
    minutes = body.get("supersaas_block_minutes", old.get("block_minutes") or 120)
    if type(minutes) is not int or not 15 <= minutes <= 720:
        raise ValueError("A block lasts 15 to 720 minutes.")
    fields = supersaas.parse_fields(body["supersaas_fields"]) if "supersaas_fields" in body \
        else json.loads(old.get("fields") or "[]")
    questions = supersaas.parse_questions(body["supersaas_form"]) if "supersaas_form" in body \
        else json.loads(old.get("questions") or "[]")
    name, mobile = body.get("supersaas_name", old.get("booking_name") or ""), body.get("supersaas_mobile", old.get("mobile") or "")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 50 or not isinstance(mobile, str) \
            or len(mobile.strip()) > 31:
        raise ValueError("Enter the name on a booking (at most 50 characters); the mobile number is at most 31.")
    cfg = dict(place_id=place_id, account=account, schedule=schedule, login=login.strip(),
               checksum=checksum.lower(), block_minutes=minutes,
               fields=json.dumps(fields), booking_name=name.strip(), mobile=mobile.strip(), questions=json.dumps(questions),
               schedule_id=body.get("supersaas_schedule_id") if "supersaas_schedule_id" in body else (
                   old.get("schedule_id") if (account, schedule) == (old.get("account"), old.get("schedule")) else None))
    if "supersaas_map" in body:  # a data: URL of an image, or null to remove it
        cfg["map"], cfg["map_type"] = parse_map(body["supersaas_map"])
    else:
        cfg["map"], cfg["map_type"] = old.get("map"), old.get("map_type")
    if cfg["schedule_id"] is None:
        try:
            cfg["schedule_id"] = supersaas.schedule_id(cfg)
        except supersaas.SuperSaasError as exc:
            raise ValueError(f"Could not read the schedule's number: {exc}") from None
    if type(cfg["schedule_id"]) is not int or not 0 < cfg["schedule_id"] < 10**9:
        raise ValueError("The schedule number is a whole number.")
    return cfg


MAP_TYPES = ("image/png", "image/jpeg", "image/webp")


def parse_map(raw):
    """(bytes, type) from a data: URL of a PNG, JPEG or WebP image of at most 2 MB; (None, None) for null."""
    import base64
    if raw is None:
        return None, None
    m = re.fullmatch(r"data:(image/[a-z]+);base64,([A-Za-z0-9+/=\s]+)", raw if isinstance(raw, str) else "")
    if not m or m[1] not in MAP_TYPES:
        raise ValueError("The map is a PNG, JPEG or WebP image.")
    data = base64.b64decode(m[2])
    if len(data) > 2_000_000:
        raise ValueError("The map is at most 2 MB.")
    return data, m[1]


def save_supersaas_settings(con, body, place_id):
    """Save a location's SuperSaaS settings from PUT /api/admin/places with booking_mode supersaas, in the caller's
    transaction (bookers: account ids). ValueError when invalid."""
    cfg = supersaas_from_body(con, body, place_id)
    cols = [k for k in supersaas.COLUMNS if k in cfg]
    con.execute(f"UPDATE places SET {', '.join(supersaas.COLUMNS[k] + '=?' for k in cols)} WHERE id=?",
                (*(cfg[k] for k in cols), place_id))
    if "bookers" in body:
        ids = body["bookers"]
        if not isinstance(ids, list) or len(ids) > 200 or any(type(i) is not int for i in ids):
            raise ValueError("bookers must be a list of account ids.")
        for i in ids:
            if not con.execute("SELECT 1 FROM users WHERE id=? AND is_active=1 AND is_external=0", (i,)).fetchone():
                raise ValueError("Bookers must be active accounts.")
        con.execute("DELETE FROM place_bookers WHERE place_id=?", (place_id,))
        con.executemany("INSERT INTO place_bookers(place_id, user_id) VALUES (?,?)", [(place_id, i) for i in set(ids)])


def supersaas_settings(con, place):
    """A location's (places row) SuperSaaS settings for its Edit location dialog (administrators): never the checksum
    itself; None when never set."""
    r = supersaas.settings_of(place)
    if not r["account"]:
        return None
    return dict(page=supersaas.schedule_url(r), schedule_id=r["schedule_id"], login=r["login"],
                checksum_set=bool(r["checksum"]), block_minutes=r["block_minutes"],
                fields=supersaas.fields_text(supersaas.fields_of(r)), name=r["booking_name"], mobile=r["mobile"],
                form=supersaas.questions_text(supersaas.questions_of(r)), form_brief=supersaas.answers_brief(r),
                has_map=r["map"] is not None,
                bookers=[x[0] for x in con.execute("SELECT user_id FROM place_bookers WHERE place_id=?", (r["place_id"],))])


def test_supersaas(cfg):
    """What the settings reach (for Test): {schedule_id, fields: [names], blocks, bookings} or {error}."""
    today = datetime.datetime.now(desk.zone()).date()
    try:
        rows = []
        for i in range(14):  # the first days with free blocks show the fields and blocks
            rows = supersaas.free(cfg, (today + datetime.timedelta(days=i)).isoformat(), fresh=True)
            if rows:
                break
        ours = supersaas.our_bookings(cfg, today.isoformat())
    except supersaas.SuperSaasError as exc:
        return dict(error=str(exc))
    return dict(schedule_id=cfg["schedule_id"], fields=list(dict.fromkeys(r["field"] for r in rows)),
                blocks=sorted({r["start"][11:] for r in rows}), bookings=len(ours))
