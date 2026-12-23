"""The operation category each flight was flown under, and the authorisation for it.

Categories: national rules before EU 2019/947 (ROC / ROC-light, "national"), "open", "specific", "luc" and
"indoor". An authorisation (catalog managed by admins: a ROC, an operational authorisation, a LUC) has one
category and a validity period; choosing one on a flight also sets its category.

The category of a logbook entry is, in this order:
1. set on the flight or on the paper record ("flight");
2. indoor flight, e.g. in a hall ("indoor");
3. chosen for the planned slot (Plan flight) whose team the flight matched ("booking");
4. the default of its project ("project");
5. the default of its takeoff place, e.g. a site that needs an authorisation ("place"); when the project says OPEN and
   the place something else, the place goes first;
6. old flights by date ("date"): every flight before EU_RULES_FROM was under national rules, and for our own
   operations a national authorisation valid that day (the newest if several) gives national rules with it;
7. otherwise OPEN ("default"). Only a flight without a known date stays unknown.
An authorisation from 3-5 only counts on the days it is valid; outside them the next rule applies. Exemptions (such as
a one-off BVLOS exemption) only apply where they are set (1-5) and are left out of the date rule.
Only 1 is stored per flight, so defaults follow when a slot, project, place or the catalog changes. Our own entries
that need a look are marked with a check: SPECIFIC without an authorisation, a date outside the authorisation's
validity, or a PIC without a listed qualification valid that day (choices.pic_checks; only administrators and that PIC
see this one, as qualifications are private)."""

import sqlite3
from datetime import date

from catalogs import operators

CATEGORIES = {"national": "National rules (ROC / ROC-light)", "open": "OPEN", "specific": "SPECIFIC",
              "luc": "LUC", "indoor": "Indoor"}
PIC_CHECKED = ("open", "specific", "luc")  # outdoor, under EU rules: the PIC needs a listed qualification
AUTHORISED = ("national", "specific", "luc")  # categories an authorisation can have
SOURCES = ("flight", "indoor", "booking", "project", "place", "date", "default")
EU_RULES_FROM = "2020-12-31"  # Regulation (EU) 2019/947 applies; before it only national rules existed
TABLES = ("flights", "flight_records", "projects", "places")  # and modules' (the choice_tables hook)


class CategoryError(ValueError):
    def __init__(self, message, status=400, field=None):
        super().__init__(message)
        self.status = status
        self.field = field  # the field it is about, when the dialog should show it there


def catalog(con):
    return [dict(r) for r in con.execute(
        "SELECT id, name, category, operator_id, valid_from, valid_until, link, note, exemption FROM authorisations"
        " ORDER BY COALESCE(valid_from, ''), name COLLATE NOCASE")]


def _day(value, key):
    if value in (None, ""):
        return None
    if not isinstance(value, str) or len(value) != 10:
        raise CategoryError(f"{key} must be a date (YYYY-MM-DD).", field=key)
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        raise CategoryError(f"{key} must be a date (YYYY-MM-DD).", field=key) from None


def validate(con, body, authorisation_id=None):
    """Clean the fields of an authorisation; fields left out of a change keep their value."""
    if not isinstance(body, dict):
        raise CategoryError("Send a JSON object.")
    if authorisation_id is not None:
        current = con.execute("SELECT name, category, operator_id, valid_from, valid_until, link, note, exemption"
                              " FROM authorisations WHERE id=?", (authorisation_id,)).fetchone()
        body = {**dict(current), **body}
    out = {}
    for key, limit in (("name", 80), ("link", 500), ("note", 400)):
        value = body.get(key)
        if value is None:
            value = ""
        if not isinstance(value, str) or len(value.strip()) > limit:
            raise CategoryError(f"{key} must be text of at most {limit} characters.")
        out[key] = value.strip() or None
    if not out["name"]:
        raise CategoryError("An authorisation needs a name, such as its number.")
    if body.get("category") not in AUTHORISED:
        raise CategoryError("category must be one of " + ", ".join(AUTHORISED) + ".")
    out["category"] = body["category"]
    exemption = body.get("exemption") or False
    if exemption not in (True, False, 0, 1) or type(exemption) not in (bool, int):
        raise CategoryError("exemption must be true or false.")
    out["exemption"] = int(exemption)
    out["valid_from"] = _day(body.get("valid_from"), "valid_from")
    out["valid_until"] = _day(body.get("valid_until"), "valid_until")
    if out["valid_from"] and out["valid_until"] and out["valid_from"] > out["valid_until"]:
        raise CategoryError("valid_until is before valid_from.", field="valid_until")
    out["operator_id"] = operators.parse_id(con, body.get("operator_id"))
    if out["operator_id"] is False:
        raise CategoryError("No such operator.")
    clash = con.execute("SELECT id FROM authorisations WHERE name=? COLLATE NOCASE AND id!=?",
                        (out["name"], authorisation_id or 0)).fetchone()
    if clash:
        raise CategoryError("An authorisation with that name already exists.", 409)
    return out


def save(con, values, stamp, authorisation_id=None, extra=()):
    keys = ("name", "category", "operator_id", "valid_from", "valid_until", "link", "note", "exemption")
    try:
        if authorisation_id is None:
            return con.execute(f"INSERT INTO authorisations ({', '.join(keys)}, created_at) VALUES ({'?,' * len(keys)}?)",
                               (*[values[k] for k in keys], stamp)).lastrowid
        con.execute(f"UPDATE authorisations SET {', '.join(k + '=?' for k in keys)} WHERE id=?",
                    (*[values[k] for k in keys], authorisation_id))
        # a flight, project or place that names it keeps a category that matches it
        for table in (*TABLES, *(t for _, t in extra)):
            con.execute(f"UPDATE {table} SET category=? WHERE authorisation_id=?", (values["category"], authorisation_id))
        return authorisation_id
    except sqlite3.IntegrityError:  # a concurrent change took the name
        con.rollback()
        raise CategoryError("An authorisation with that name already exists.", 409) from None


def usage(con, authorisation_id, extra=()):
    """How many flights, paper records, projects, places and what modules add (extra: (label, table)) name it."""
    return {label: con.execute(f"SELECT COUNT(*) FROM {table} WHERE authorisation_id=?", (authorisation_id,)).fetchone()[0]
            for label, table in (("flights", "flights"), ("paper records", "flight_records"),
                                 ("projects", "projects"), ("places", "places"), *extra)}


def parse(con, body):
    """(category, authorisation_id) from a request with "category" and/or "authorisation_id". An authorisation sets
    the category; both empty clear it (back to the defaults). Raises CategoryError."""
    raw_id = body.get("authorisation_id")
    category = body.get("category") or None
    if raw_id in (None, ""):
        if category is not None and category not in CATEGORIES:
            raise CategoryError("category must be one of " + ", ".join(CATEGORIES) + ", or empty.")
        return category, None
    if type(raw_id) is bool or not (isinstance(raw_id, int) or (isinstance(raw_id, str) and raw_id.isascii()
                                                               and raw_id.isdigit())) or not 1 <= int(raw_id) <= 2**63 - 1:
        raise CategoryError("Choose an existing authorisation.")
    row = con.execute("SELECT category FROM authorisations WHERE id=?", (int(raw_id),)).fetchone()
    if row is None:
        raise CategoryError("Choose an existing authorisation.")
    if category is not None and category != row["category"]:
        raise CategoryError("That authorisation is for another category.")
    return row["category"], int(raw_id)


def lookup(rows, value):
    """Authorisation id by name (CSV import; rows from catalog), or None if unknown or ambiguous."""
    key = value.strip().casefold()
    found = {r["id"] for r in rows if r["name"].casefold() == key}
    return found.pop() if len(found) == 1 else None


def category_of(value):
    """Category key from a CSV cell: a key or a label, case-insensitive; None if unknown."""
    key = value.strip().casefold()
    return next((k for k, label in CATEGORIES.items() if key in (k, label.casefold())), None)


def _day_of(r):
    day = (r.get("takeoff_utc") or r.get("date_override") or "") if r.get("date_ok") else (r.get("date_override") or "")
    return day[:10] or None


def preferred(project, place):
    """The project and place candidates in the order they apply: the project first, unless it says OPEN and the place
    says something else, which then wins."""
    if project[1] and project[1][0] == "open" and place[1] and place[1][0] != "open":
        return place, project
    return project, place


def _pic_checked(r, day):
    """Whether the PIC's qualification is checked: a real outdoor flight under EU rules with a known date and PIC."""
    return (day and day >= EU_RULES_FROM and r["category"] in PIC_CHECKED and not r.get("indoor")
            and (r.get("pic_user") or {}).get("id") and not (r.get("simulation") or {}).get("detected")
            and r.get("verdict") not in ("ground", "uncertain"))


def apply(con, rows, flight_categories, booked=None, pic_check=None):
    """Add category, category_label, authorisation_id, authorisation_name, category_source, category_check and pic_check to
    logbook rows (after operators.apply). flight_categories maps flight ids to (category, authorisation_id) set on
    that flight; paper rows and the paper records folded into an entry carry their own. booked maps the flight id of
    an entry to what its planned slot chose (operations.chosen): (operator id, category, authorisation id).
    pic_check (choices.pic_checks) says why a PIC lacked the qualifications for a flight; without it that is not checked."""
    booked = booked or {}
    auths = {a["id"]: a for a in catalog(con)}
    own = {r[0] for r in con.execute("SELECT id FROM operators WHERE own=1")}
    ours = [a for a in auths.values() if (a["operator_id"] is None or a["operator_id"] in own) and not a["exemption"]]
    valid = lambda a, day: (a["valid_from"] or "") <= day <= (a["valid_until"] or "9999")  # noqa: E731
    pair = "SELECT id, category, authorisation_id FROM {} WHERE category IS NOT NULL"
    projects, places, papers = ({r[0]: (r[1], r[2]) for r in con.execute(pair.format(t))}
                                for t in ("projects", "places", "flight_records"))
    for r in rows:
        if r["source_type"] == "paper":
            explicit = [papers.get(r["manual_id"])]
        else:
            explicit = ([flight_categories.get(s["flight_id"]) for s in r["sources"]]
                        + [papers.get(p["id"]) for p in r.get("linked_records") or []])
        day = _day_of(r)
        dated = None
        if day and r.get("operator_own", True) and ours:
            covering = sorted((a for a in ours if valid(a, day)), key=lambda a: a["valid_from"] or "")
            if covering and covering[-1]["category"] == "national":
                dated = ("national", covering[-1]["id"])
        if dated is None and day and day < EU_RULES_FROM:
            dated = ("national", None)
        default = ("open", None) if day else None
        slot = booked.get(r.get("flight_id")) or (None, None, None)
        # a default (slot, project, place) naming an authorisation only counts on the days it is valid
        current = lambda c: c if c and not (day and c[1] in auths and not valid(auths[c[1]], day)) else None  # noqa: E731
        candidates = ([("flight", c) for c in explicit] + [("indoor", ("indoor", None) if r.get("indoor") else None),
                                                           ("booking", current((slot[1], slot[2]) if slot[1] else None)),
                                                           *preferred(("project", current(projects.get(r.get("project_id")))),
                                                                      ("place", current(places.get(r.get("takeoff_place_id"))))),
                                                           ("date", dated), ("default", default)])
        source, (category, auth_id) = next(((s, c) for s, c in candidates if c), (None, (None, None)))
        auth = auths.get(auth_id)
        r["category"] = category
        r["category_label"] = CATEGORIES.get(category, "Unknown")
        r["category_source"] = source
        r["authorisation_id"] = auth["id"] if auth else None
        r["authorisation_name"] = auth["name"] if auth else None
        check = missing = None
        if r.get("operator_own", True):
            if category == "specific" and not auth:
                check = "SPECIFIC without an authorisation"
            elif auth and day and not valid(auth, day):
                check = f"Flown outside the validity of {auth['name']}"
            if pic_check and _pic_checked(r, day):
                missing = pic_check(r["pic_user"]["id"], category, r["authorisation_id"], day)
                assumed = {"uploader": "the uploader", "booking": "the PIC of the booking"}.get(r["pic_user"].get("source"))
                if missing and assumed:
                    missing += f" (no PIC in the log: {assumed} is assumed)"
                check = "; ".join(filter(None, (check, missing)))
        r["category_check"] = check or None
        r["pic_check"] = missing or None  # the part about the PIC, for the mark at their name
    return rows
