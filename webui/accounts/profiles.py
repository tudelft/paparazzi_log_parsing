"""Person profiles: role, department, research / work, supervisors, expected end date, student/employee number.

Off unless LOGDB_PERSON_PROFILE=1. When on, everyone who signs in in the browser fills in their profile before
using the site, and again once the expected end date has passed (API keys are never stopped). The person and
admins see the whole profile; supervisors see their students' profiles without the number; everyone
else only role and department, on People. Admins edit the role and department lists (People, Edit mode). The role list is filled in once when the tables are created;
the department list starts empty (site-specific: admins add or import it), and people can also type one.
"""
import csv
import datetime
import io
import re

from flask import abort, g, jsonify, request, send_from_directory

from core.config import env_bool

ROLES = (  # name, can supervise, needs a supervisor, end date at most this many years ahead, may be indefinite
    ("Bachelor Student", 0, 1, 1, 0), ("Master Student", 0, 1, 2, 0), ("PhD Student", 1, 1, 5, 0),
    ("PostDoc", 1, 0, None, 0), ("Teaching Assistant", 0, 1, None, 0), ("Staff", 1, 0, None, 1),
    ("Extern", 0, 0, None, 1))
MAX_YEARS = 50
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class ProfileError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def enabled():
    return env_bool("PERSON_PROFILE")


def seed(con):
    con.executemany("INSERT OR IGNORE INTO profile_roles (name, can_supervise, needs_supervisor, max_years,"
                    " allow_indefinite, sort_order) VALUES (?,?,?,?,?,?)",
                    [(*role, i) for i, role in enumerate(ROLES, 1)])


def default_limits(con):
    """The end date limits of the default roles, for a database made before roles had them (once, by name)."""
    con.executemany("UPDATE profile_roles SET max_years=?, allow_indefinite=? WHERE name=?",
                    [(years, indefinite, name) for name, _, _, years, indefinite in ROLES])


def latest_end(max_years, start=None):
    """The latest expected end date allowed by a role's max_years (None: no limit), as YYYY-MM-DD."""
    if not max_years:
        return None
    day = datetime.date.fromisoformat(start or today())
    try:
        return day.replace(year=day.year + max_years).isoformat()
    except ValueError:  # 29 February
        return day.replace(year=day.year + max_years, day=28).isoformat()


def end_date_problem(con, role_id, end_date, indefinite):
    """Why the end date does not fit the role's limits (None when it does or there is no role)."""
    role = con.execute("SELECT name, max_years, allow_indefinite FROM profile_roles WHERE id=?", (role_id,)).fetchone()
    if role is None:
        return None
    if indefinite and not role["allow_indefinite"]:
        return f"{role['name']} cannot be indefinite: give the expected end date."
    latest = latest_end(role["max_years"])
    if not indefinite and end_date and latest and end_date > latest:
        years = role["max_years"]
        return (f"For {role['name']} the expected end date is at most {years} year{'s' if years != 1 else ''}"
                f" ahead ({latest}).")
    return None


def today():
    return datetime.datetime.now(datetime.timezone.utc).date().isoformat()


def extension_dates(con, user_id):
    """(expected end date, latest date the role allows or None) for an access extension request; None when the
    person has no profile or an indefinite one (nothing to extend)."""
    row = con.execute("SELECT p.end_date, p.indefinite, r.max_years FROM user_profiles p"
                      " LEFT JOIN profile_roles r ON r.id=p.role_id WHERE p.user_id=?", (user_id,)).fetchone()
    if row is None or row["indefinite"]:
        return None
    return row["end_date"], latest_end(row["max_years"])


def extension_problem(con, user_id, end_date):
    """Why `end_date` cannot be the new expected end date of an access extension (None when it can): a real date
    after the current one (and after today), within the limits of the person's role."""
    dates = extension_dates(con, user_id)
    if dates is None:
        return "Your profile has no expected end date to extend."
    try:
        if not isinstance(end_date, str) or not DATE.match(end_date):
            raise ValueError
        datetime.date.fromisoformat(end_date)
    except ValueError:
        return "Give the new expected end date (YYYY-MM-DD)."
    current, latest = dates
    if end_date <= max(current or "", today()):
        return f"Choose a date after your current expected end date ({current or today()})."
    if latest and end_date > latest:
        role = con.execute("SELECT p.role_id FROM user_profiles p WHERE p.user_id=?", (user_id,)).fetchone()
        return end_date_problem(con, role["role_id"], end_date, False)
    return None


def extend_end_date(con, user_id, end_date):
    """Set the expected end date to that of an approved or sent access extension (never earlier than it is)."""
    con.execute("UPDATE user_profiles SET end_date=?, indefinite=0, end_date_by_admin=0"
                " WHERE user_id=? AND indefinite=0 AND (end_date IS NULL OR end_date<?)", (end_date, user_id, end_date))


def options(con):
    roles = [dict(r, can_supervise=bool(r["can_supervise"]), needs_supervisor=bool(r["needs_supervisor"]),
                  allow_indefinite=bool(r["allow_indefinite"]), latest_end=latest_end(r["max_years"]))
             for r in con.execute("SELECT id, name, can_supervise, needs_supervisor, max_years, allow_indefinite"
                                  " FROM profile_roles ORDER BY sort_order, name")]
    departments = [dict(r) for r in con.execute(
        "SELECT id, name, grp FROM profile_departments ORDER BY sort_order, name")]
    supervisors = [dict(r) for r in con.execute(
        "SELECT u.id, COALESCE(u.display_name, u.username) AS name, r.name AS role FROM users u"
        " JOIN user_profiles p ON p.user_id=u.id JOIN profile_roles r ON r.id=p.role_id"
        " WHERE r.can_supervise=1 AND u.is_active=1 AND u.is_external=0 ORDER BY name")]
    return dict(roles=roles, departments=departments, supervisors=supervisors)


def profile(con, user_id, with_number=True):
    """The profile of a person (None when there is none), with role and department names and supervisors."""
    row = con.execute(
        "SELECT p.*, r.name AS role, r.needs_supervisor, d.name AS department, d.grp AS department_group"
        " FROM user_profiles p LEFT JOIN profile_roles r ON r.id=p.role_id"
        " LEFT JOIN profile_departments d ON d.id=p.department_id WHERE p.user_id=?", (user_id,)).fetchone()
    if row is None:
        return None
    sups = [dict(id=r["supervisor_id"], name=r["name"] or r["external_name"], external=r["supervisor_id"] is None)
            for r in con.execute(
                "SELECT s.supervisor_id, s.external_name, COALESCE(u.display_name, u.username) AS name"
                " FROM user_supervisors s LEFT JOIN users u ON u.id=s.supervisor_id WHERE s.user_id=? ORDER BY s.id",
                (user_id,))]
    out = dict(role_id=row["role_id"], role=row["role"], department_id=row["department_id"],
               department=row["department"] or row["department_text"], department_group=row["department_group"],
               department_text=row["department_text"], work=row["work"], end_date=row["end_date"], indefinite=bool(row["indefinite"]),
               updated_at=row["updated_at"], to_confirm=bool(row["to_confirm"]),
               end_date_by_admin=bool(row["end_date_by_admin"]),
               supervisors=sups)
    if with_number:
        out["number"] = row["number"]
    return out


def roles_and_departments(con):
    """User id -> role, department and department_group: the part of a profile everyone sees in the People list."""
    return {r["user_id"]: dict(role=r["role"], department=r["department"], department_group=r["grp"])
            for r in con.execute(
                "SELECT p.user_id, r.name AS role, COALESCE(d.name, p.department_text) AS department, d.grp"
                " FROM user_profiles p LEFT JOIN profile_roles r ON r.id=p.role_id"
                " LEFT JOIN profile_departments d ON d.id=p.department_id")}


def projects(con, user_id, viewer):
    """The projects a person is a member of, limited to those the viewer may open (admins: all)."""
    sql = ("SELECT p.id, p.name FROM project_members m JOIN projects p ON p.id=m.project_id WHERE m.user_id=?")
    args = [user_id]
    if not viewer["is_admin"]:
        sql += " AND p.id IN (SELECT project_id FROM project_members WHERE user_id=?)"
        args.append(viewer["id"])
    return [dict(r) for r in con.execute(sql + " ORDER BY p.name", args)]


def supervised_ids(con, supervisor_id):
    return [r[0] for r in con.execute("SELECT DISTINCT s.user_id FROM user_supervisors s JOIN users u ON u.id=s.user_id"
                                      " WHERE s.supervisor_id=? AND u.is_active=1", (supervisor_id,))]


def visible_people(con, viewer):
    """The people whose profile the viewer may see in lists: admins everyone who can sign in; others themselves
    and the people they supervise."""
    if viewer["is_admin"]:
        ids = [r[0] for r in con.execute("SELECT id FROM users WHERE is_active=1 AND is_external=0")]
    else:
        ids = [viewer["id"], *supervised_ids(con, viewer["id"])]
    out = []
    for uid in dict.fromkeys(ids):
        u = con.execute("SELECT id, username, COALESCE(display_name, username) AS name FROM users WHERE id=?",
                        (uid,)).fetchone()
        if u is None:
            continue
        own = uid == viewer["id"]
        out.append(dict(id=u["id"], name=u["name"], username=u["username"], self=own,
                        profile=profile(con, uid, with_number=bool(viewer["is_admin"]) or own),
                        missing=missing(con, uid), projects=projects(con, uid, viewer)))
    return sorted(out, key=lambda r: r["name"].casefold())


def missing(con, user_id):
    """What still has to be filled in (empty when the profile is complete and current)."""
    p = profile(con, user_id)
    if p is None:
        return ["profile"]
    out = []
    if not p["role_id"]:
        out.append("role")
    if not p["department"]:
        out.append("department")
    if not (p["work"] or "").strip():
        out.append("work")
    if (not p["indefinite"] and not (p["end_date"] and p["end_date"] >= today())) or (
            not p["end_date_by_admin"] and end_date_problem(con, p["role_id"], p["end_date"], p["indefinite"])):
        out.append("end_date")  # missing, passed, or outside the limits of the role (unless an admin set it)
    if not (p["number"] or "").strip():
        out.append("number")
    needs = con.execute("SELECT needs_supervisor FROM profile_roles WHERE id=?", (p["role_id"],)).fetchone()
    if needs and needs["needs_supervisor"] and not p["supervisors"]:
        out.append("supervisors")
    return out


def needs_profile(con, user):
    """True when this signed-in browser user must (re)fill the profile before using the site."""
    if not enabled() or user["is_external"]:
        return False
    if missing(con, user["id"]):
        return True
    row = con.execute("SELECT to_confirm FROM user_profiles WHERE user_id=?", (user["id"],)).fetchone()
    return bool(row and row["to_confirm"])  # filled in by an admin or an import: the person checks it once


def _text(body, key, limit):
    value = body.get(key)
    if value is None:
        return None
    if not isinstance(value, str) or len(value.strip()) > limit:
        raise ProfileError(f"{key.replace('_', ' ')} must be text of at most {limit} characters.")
    return value.strip() or None


def save(con, user_id, body, stamp, by_admin=False):
    """Validate and store a profile (the whole form). The person must fill in every required field; an admin may
    leave fields empty (the person is asked for the rest at the next sign-in), but what is filled in must be valid."""
    if not isinstance(body, dict):
        raise ProfileError("Send a JSON object.")
    role_id = body.get("role_id")
    if role_id is None and by_admin:
        pass
    elif type(role_id) is not int or not con.execute("SELECT 1 FROM profile_roles WHERE id=?", (role_id,)).fetchone():
        raise ProfileError("Choose what you are.")
    department_id = body.get("department_id")
    department_text = _text(body, "department_text", 120)
    if department_id is not None:
        if type(department_id) is not int or not con.execute(
                "SELECT 1 FROM profile_departments WHERE id=?", (department_id,)).fetchone():
            raise ProfileError("Unknown department.")
        department_text = None
    elif not department_text and not by_admin:
        raise ProfileError("Choose a department or type it.")
    work = _text(body, "work", WORK_MAX)
    if not work and not by_admin:
        raise ProfileError("Describe your research / work: what you work on.")
    indefinite = body.get("indefinite", False)
    if type(indefinite) is not bool:
        raise ProfileError("indefinite must be true or false.")
    end_date = None if indefinite else _text(body, "end_date", 10)
    if not indefinite and (end_date or not by_admin):
        try:
            if not end_date or not DATE.match(end_date):
                raise ValueError
            datetime.date.fromisoformat(end_date)
        except ValueError:
            raise ProfileError("Give the expected end date (or tick indefinite).") from None
        if end_date < today() and not by_admin:  # an admin may record that someone has left
            raise ProfileError("The expected end date has passed; give a new one.")
    number = _text(body, "number", 40)
    if not number and not by_admin:
        raise ProfileError("Give your student or employee number.")
    sups = body.get("supervisors") or []
    if not isinstance(sups, list) or len(sups) > 10:
        raise ProfileError("supervisors must be a list (at most 10).")
    allowed = {s["id"] for s in options(con)["supervisors"]}
    rows = []
    for s in sups:
        if isinstance(s, dict) and type(s.get("id")) is int:
            if s["id"] == user_id or s["id"] not in allowed:
                raise ProfileError("Choose supervisors from the list, or add them as external.")
            rows.append((s["id"], None))
        elif isinstance(s, dict) and isinstance(s.get("name"), str) and s["name"].strip():
            if len(s["name"].strip()) > 120:
                raise ProfileError("An external supervisor's name is at most 120 characters.")
            rows.append((None, s["name"].strip()))
        else:
            raise ProfileError("Each supervisor is {id} from the list or {name} for an external one.")
    rows = list(dict.fromkeys(rows))
    needs = con.execute("SELECT needs_supervisor FROM profile_roles WHERE id=?", (role_id,)).fetchone()
    if needs and needs[0] and not rows and not by_admin:
        raise ProfileError("Name at least one supervisor.")
    # The role's end date limits hold for the person. An admin may set a date outside them (odd cases); such a
    # date stays as long as it is unchanged, and the person is not asked to correct it.
    old = con.execute("SELECT end_date, indefinite, end_date_by_admin FROM user_profiles WHERE user_id=?",
                      (user_id,)).fetchone()
    unchanged = old is not None and old["end_date"] == end_date and bool(old["indefinite"]) == indefinite
    if by_admin:
        set_by_admin = old["end_date_by_admin"] if unchanged else int(bool(end_date or indefinite))
    elif unchanged and old["end_date_by_admin"]:
        set_by_admin = 1
    else:
        if problem := end_date_problem(con, role_id, end_date, indefinite):
            raise ProfileError(problem)
        set_by_admin = 0
    con.execute(
        "INSERT INTO user_profiles (user_id, role_id, department_id, department_text, end_date, indefinite, number,"
        " work, updated_at, to_confirm, end_date_by_admin) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id)"
        " DO UPDATE SET role_id=excluded.role_id, department_id=excluded.department_id,"
        " department_text=excluded.department_text, end_date=excluded.end_date, indefinite=excluded.indefinite,"
        " number=excluded.number, work=excluded.work, end_date_by_admin=excluded.end_date_by_admin,"
        + (" to_confirm=to_confirm" if by_admin else " updated_at=excluded.updated_at, to_confirm=0"),
        # an admin's change keeps "last confirmed" and, for a new profile, asks the person to check it
        (user_id, role_id, department_id, department_text, end_date, int(indefinite), number, work,
         None if by_admin else stamp, int(by_admin), set_by_admin))
    con.execute("DELETE FROM user_supervisors WHERE user_id=?", (user_id,))
    con.executemany("INSERT INTO user_supervisors (user_id, supervisor_id, external_name) VALUES (?,?,?)",
                    [(user_id, sid, name) for sid, name in rows])


def option_value(item, field, name):
    """One field of a role or department row from the Profile options form."""
    if field == "grp":
        return (item.get("grp") or "").strip() or None
    if field == "max_years":  # empty: no limit
        raw = item.get("max_years")
        raw = raw.strip() if isinstance(raw, str) else raw
        if raw in (None, ""):
            return None
        try:
            years = int(raw)
        except (TypeError, ValueError):
            years = 0
        if type(raw) is bool or not 1 <= years <= MAX_YEARS or str(years) != str(raw).strip():
            raise ProfileError(f"roles: the maximum years of {name} is a whole number from 1 to {MAX_YEARS}, or empty.")
        return years
    return int(bool(item.get(field)))


def save_options(con, body):
    """Replace the role and department lists (admins). Profiles keep working: a removed entry becomes empty there."""
    if not isinstance(body, dict):
        raise ProfileError("Send a JSON object.")
    for key, fields in (("roles", ("name", "can_supervise", "needs_supervisor", "max_years", "allow_indefinite")),
                        ("departments", ("name", "grp"))):
        items = body.get(key)
        if items is None:
            continue
        if not isinstance(items, list) or (key == "roles" and not items) or len(items) > 200:
            raise ProfileError("roles must be a non-empty list." if key == "roles" else "departments must be a list.")
        table = "profile_roles" if key == "roles" else "profile_departments"
        seen, keep = set(), []
        for i, item in enumerate(items, 1):
            name = (item.get("name") or "").strip() if isinstance(item, dict) else ""
            if not name or len(name) > 120 or name.casefold() in seen:
                raise ProfileError(f"{key}: give every entry a unique name (at most 120 characters).")
            seen.add(name.casefold())
            values = [name] + [option_value(item, f, name) for f in fields[1:]] + [i]
            if type(item.get("id")) is int and con.execute(f"SELECT 1 FROM {table} WHERE id=?", (item["id"],)).fetchone():
                con.execute(f"UPDATE {table} SET {', '.join(f'{f}=?' for f in fields)}, sort_order=? WHERE id=?",
                            (*values, item["id"]))
                keep.append(item["id"])
            else:
                keep.append(con.execute(f"INSERT INTO {table} ({', '.join(fields)}, sort_order) VALUES"
                                        f" ({', '.join('?' * (len(fields) + 1))})", values).lastrowid)
        con.execute(f"DELETE FROM {table} WHERE id NOT IN ({','.join('?' * len(keep))})", keep)


def work_and_supervisors(con, user_id):
    """Research / work, supervisor names and expected end date of a person, for the approval queue (admins only)."""
    row = con.execute("SELECT work, end_date, indefinite FROM user_profiles WHERE user_id=?", (user_id,)).fetchone()
    names = [r[0] for r in con.execute(
        "SELECT COALESCE(u.display_name, u.username, s.external_name) FROM user_supervisors s"
        " LEFT JOIN users u ON u.id=s.supervisor_id WHERE s.user_id=? ORDER BY s.id", (user_id,)) if r[0]]
    return {"work": ((row["work"] or "").strip() or None) if row else None, "supervisors": ", ".join(names) or None,
            "until": ("Indefinite" if row["indefinite"] else row["end_date"]) if row else None}


IMPORT_COLUMNS = ("username", "role", "department", "supervisors", "end_date", "number", "work")
WORK_MAX = 1000  # characters of research / work
IGNORED_COLUMNS = ("github",)  # older files still have it; accepted, but ignored (the github module keeps that name)


def import_profiles(con, text, apply=False):
    """Fill in profiles from CSV text (admins). A row names a person by username (or email) and fills only the fields
    that are still empty; existing values stay. Rows may leave fields empty. Imported profiles are marked to_confirm,
    so the person checks them at their next sign-in. Returns one result per row; nothing is written while any row
    has an error, or without apply."""
    if not isinstance(text, str) or not text.strip():
        raise ProfileError("Choose a CSV file.")
    if len(text) > 2_000_000:
        raise ProfileError("The file is too large.")
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")), skipinitialspace=True)
    headers = {(h or "").strip().lower(): h for h in reader.fieldnames or []}
    if "username" not in headers:
        raise ProfileError("The CSV needs a username column (" + ", ".join(IMPORT_COLUMNS) + ").")
    unknown = sorted(set(headers) - set(IMPORT_COLUMNS) - set(IGNORED_COLUMNS))
    if unknown:
        raise ProfileError("Unknown columns: " + ", ".join(unknown) + ".")
    roles = {r["name"].casefold(): r["id"] for r in con.execute("SELECT id, name FROM profile_roles")}
    needs = {r["id"]: r["needs_supervisor"] for r in con.execute("SELECT id, needs_supervisor FROM profile_roles")}
    depts = {r["name"].casefold(): r["id"] for r in con.execute("SELECT id, name FROM profile_departments")}
    supervisors = {}
    for s in options(con)["supervisors"]:
        supervisors.setdefault(s["name"].casefold(), s["id"])
    for r in con.execute("SELECT u.id, u.username FROM users u WHERE u.id IN (SELECT user_id FROM user_profiles p"
                         " JOIN profile_roles r ON r.id=p.role_id WHERE r.can_supervise=1)"):
        supervisors.setdefault(r["username"].casefold(), r["id"])
    rows, seen = [], set()
    for line, raw in enumerate(reader, 2):
        cell = {k: (raw.get(h) or "").strip() for k, h in headers.items()}
        if not any(cell.values()):
            continue
        out = {"line": line, "username": cell["username"], "changes": [], "error": None}
        rows.append(out)
        user = con.execute("SELECT id, COALESCE(display_name, username) AS name FROM users WHERE is_external=0 AND"
                           " (username=? COLLATE NOCASE OR email=? COLLATE NOCASE)",
                           (cell["username"], cell["username"])).fetchone() if cell["username"] else None
        if user is None:
            out["error"] = "unknown username" if cell["username"] else "no username"
            continue
        if user["id"] in seen:
            out["error"] = "this person is in the file twice"
            continue
        seen.add(user["id"])
        out["name"], out["user_id"] = user["name"], user["id"]
        old = con.execute("SELECT * FROM user_profiles WHERE user_id=?", (user["id"],)).fetchone()
        new = dict(old) if old else {"role_id": None, "department_id": None, "department_text": None, "end_date": None,
                                      "indefinite": 0, "number": None, "work": None, "end_date_by_admin": 0}
        try:
            if cell.get("role") and not new["role_id"]:
                if cell["role"].casefold() not in roles:
                    raise ProfileError(f"unknown role '{cell['role']}'")
                new["role_id"] = roles[cell["role"].casefold()]
                out["changes"].append("role")
            if cell.get("department") and not new["department_id"] and not new["department_text"]:
                if cell["department"].casefold() in depts:
                    new["department_id"] = depts[cell["department"].casefold()]
                else:
                    new["department_text"] = cell["department"][:120]
                out["changes"].append("department")
            if cell.get("end_date") and not new["end_date"] and not new["indefinite"]:
                if cell["end_date"].casefold() == "indefinite":
                    new["indefinite"] = 1
                else:
                    try:
                        if not DATE.match(cell["end_date"]):
                            raise ValueError
                        datetime.date.fromisoformat(cell["end_date"])
                    except ValueError:
                        raise ProfileError(f"end_date '{cell['end_date']}' is not YYYY-MM-DD or indefinite") from None
                    new["end_date"] = cell["end_date"]
                out["changes"].append("end date")
            if cell.get("number") and not (new["number"] or "").strip():
                new["number"] = cell["number"][:40]
                out["changes"].append("number")
            if cell.get("work") and not (new["work"] or "").strip():
                new["work"] = cell["work"][:WORK_MAX]
                out["changes"].append("research / work")
            sups = []
            has_sups = con.execute("SELECT 1 FROM user_supervisors WHERE user_id=?", (user["id"],)).fetchone()
            if cell.get("supervisors") and not has_sups:
                for name in [n.strip() for n in cell["supervisors"].split(";") if n.strip()][:10]:
                    sid = supervisors.get(name.casefold())
                    if sid == user["id"]:
                        raise ProfileError("a person cannot supervise themselves")
                    sups.append((sid, None) if sid else (None, name[:120]))
                sups = list(dict.fromkeys(sups))
                if sups:
                    out["changes"].append("supervisors")
        except ProfileError as exc:
            out["error"] = str(exc)
            continue
        if "end date" in out["changes"]:
            # an import is an admin's change: a date outside the role's limits is kept, but said here
            out["outside_limits"] = end_date_problem(con, new["role_id"], new["end_date"], bool(new["indefinite"]))
            new["end_date_by_admin"] = 1
        out["status"] = "unchanged" if not out["changes"] else "update" if old else "new"
        out["sups"], out["new"] = sups, new
        out["still_missing"] = [m for m in (
            "role" if not new["role_id"] else "", "department" if not (new["department_id"] or new["department_text"]) else "",
            "end date" if not (new["end_date"] or new["indefinite"]) else "", "number" if not (new["number"] or "").strip() else "",
            "research / work" if not (new["work"] or "").strip() else "",
            "supervisors" if new["role_id"] and needs.get(new["role_id"]) and not (has_sups or sups) else "") if m]
    errors = sum(1 for r in rows if r["error"])
    if apply and not errors:
        for r in rows:
            if r["status"] == "unchanged":
                continue
            n = r["new"]
            con.execute(
                "INSERT INTO user_profiles (user_id, role_id, department_id, department_text, end_date, indefinite,"
                " number, work, to_confirm, end_date_by_admin) VALUES (?,?,?,?,?,?,?,?,1,?) ON CONFLICT(user_id)"
                " DO UPDATE SET role_id=excluded.role_id, department_id=excluded.department_id,"
                " department_text=excluded.department_text, end_date=excluded.end_date, indefinite=excluded.indefinite,"
                " number=excluded.number, work=excluded.work, to_confirm=1,"
                " end_date_by_admin=excluded.end_date_by_admin",
                (r["user_id"], n["role_id"], n["department_id"], n["department_text"], n["end_date"], n["indefinite"],
                 n["number"], n["work"], n["end_date_by_admin"]))
            con.executemany("INSERT INTO user_supervisors (user_id, supervisor_id, external_name) VALUES (?,?,?)",
                            [(r["user_id"], sid, name) for sid, name in r["sups"]])
    for r in rows:
        r.pop("new", None)
        r.pop("sups", None)
    return {"rows": rows, "errors": errors, "applied": bool(apply and not errors),
            "changed": sum(1 for r in rows if r.get("status") in ("new", "update"))}


def person_name(con, user_id):
    row = con.execute("SELECT COALESCE(display_name, username) FROM users WHERE id=? AND is_external=0",
                      (user_id,)).fetchone()
    return row[0] if row else None


def students_of(con, user_id):
    """The people this user supervises, with their profiles without the number."""
    return [dict(id=r["user_id"], name=r["name"], profile=profile(con, r["user_id"], with_number=False))
            for r in con.execute(
                "SELECT DISTINCT s.user_id, COALESCE(u.display_name, u.username) AS name FROM user_supervisors s"
                " JOIN users u ON u.id=s.user_id WHERE s.supervisor_id=? AND u.is_active=1 ORDER BY name",
                (user_id,))]


def register(app, connection, require_session, now, pages_dir):
    def con():
        return connection()

    @app.get("/profile")
    def profile_page():
        if not enabled():
            abort(404)
        return send_from_directory(pages_dir, "profile.html")

    def signed_in():
        require_session()
        if not enabled():
            abort(404)

    @app.errorhandler(ProfileError)
    def profile_error(exc):
        return jsonify(error=str(exc)), exc.status

    @app.get("/api/profile")
    def own_profile():
        signed_in()
        c = con()
        return jsonify(user_id=g.user["id"], profile=profile(c, g.user["id"]), missing=missing(c, g.user["id"]),
                       options=options(c), students=students(c, g.user["id"]), today=today())

    @app.put("/api/profile")
    def save_own_profile():
        signed_in()
        c = con()
        save(c, g.user["id"], request.get_json(silent=True), now())
        c.commit()
        return jsonify(profile=profile(c, g.user["id"]), missing=missing(c, g.user["id"]))

    def students(c, user_id):
        return students_of(c, user_id)

    @app.get("/api/users/<int:user_id>/profile")
    def person_profile(user_id):
        """A person's profile: admins see all of it, their supervisors all but the number."""
        if not enabled():
            abort(404)
        c = con()
        admin = bool(g.user["is_admin"])
        supervisor = c.execute("SELECT 1 FROM user_supervisors WHERE user_id=? AND supervisor_id=?",
                               (user_id, g.user["id"])).fetchone() is not None
        if not (admin or supervisor or user_id == g.user["id"]):
            abort(404)
        own = user_id == g.user["id"]
        students = []
        if admin or own:  # the people this person supervises, as their supervisor sees them
            students = [dict(id=s["id"], name=s["name"], profile=s["profile"], projects=projects(c, s["id"], g.user))
                        for s in students_of(c, user_id)]
        out = {"profile": profile(c, user_id, with_number=admin or own), "self": own, "can_edit": admin or own,
               "missing": missing(c, user_id) if admin or own else None,
               "projects": projects(c, user_id, g.user), "students": students}
        if admin:  # what the edit form needs
            out["options"] = options(c)
            out["name"] = person_name(c, user_id)
        return jsonify(out)

    @app.put("/api/users/<int:user_id>/profile")
    def save_person_profile(user_id):
        """Admins edit someone's profile: fields may stay empty, but what is filled in must be valid."""
        signed_in()
        if not g.user["is_admin"]:
            abort(403)
        c = con()
        if person_name(c, user_id) is None:
            abort(404)
        save(c, user_id, request.get_json(silent=True), now(), by_admin=True)
        c.commit()
        return jsonify(profile=profile(c, user_id), missing=missing(c, user_id))

    @app.get("/api/profiles")
    def visible_profiles():
        """Profiles for the People Profiles and Supervision tabs: admins everyone, others themselves and the
        people they supervise (without numbers). `roles` is the role names in the order of Profile options, which the
        page sorts roles by (for example Staff first)."""
        signed_in()
        c = con()
        return jsonify(people=visible_people(c, g.user), admin=bool(g.user["is_admin"]),
                       roles=[r["name"] for r in c.execute("SELECT name FROM profile_roles ORDER BY sort_order, name")])

    @app.post("/api/admin/profiles/import")
    def import_profile_csv():
        """Preview ({"csv": text}) or apply ({"csv": text, "apply": true}) a profile import."""
        signed_in()
        if not g.user["is_admin"]:
            abort(403)
        body = request.get_json(silent=True) or {}
        c = con()
        result = import_profiles(c, body.get("csv"), apply=body.get("apply") is True)
        if result["applied"]:
            c.commit()
        return jsonify(result)

    @app.put("/api/admin/profile-options")
    def save_profile_options():
        signed_in()
        if not g.user["is_admin"]:
            abort(403)
        c = con()
        save_options(c, request.get_json(silent=True))
        c.commit()
        return jsonify(options(c))
