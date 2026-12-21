"""Who may choose an operator, a category or an authorisation for flights: in Plan flight (a planned slot), in Edit
flight and on paper records.

Each operator, authorisation and category may list qualification types (choice_qualifications); then only holders of
a current approved qualification of one of them may choose it, and nothing listed means everyone. An authorisation
also needs the rule of its category. Our own operator, OPEN and "nothing set" (the defaults) are free for everyone, and
administrators may always choose. A choice must be allowed for the person who makes it and for the flight's PIC.

The lists of the categories (OPEN has one too, only for this) and authorisations also give the check of flown flights:
pic_check says when the PIC had none of the listed qualifications on the day of the flight."""

from catalogs import categories
from training import qualifications

KINDS = ("operator", "authorisation", "category")
FREE_CATEGORIES = ("open",)


class ChoiceError(ValueError):
    def __init__(self, message, status=403):
        super().__init__(message)
        self.status = status


def rules(con):
    """{(kind, ref): [type ids]} of every rule."""
    out = {}
    for r in con.execute("SELECT kind, ref, type_id FROM choice_qualifications ORDER BY kind, ref, type_id"):
        out.setdefault((r["kind"], r["ref"]), []).append(r["type_id"])
    return out


def types_of(con, kind, ref):
    return [r[0] for r in con.execute("SELECT type_id FROM choice_qualifications WHERE kind=? AND ref=? ORDER BY type_id",
                                      (kind, str(ref)))]


def parse_types(con, raw):
    """Qualification type ids from a request (a list); raises ChoiceError."""
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > 50:
        raise ChoiceError("qualification_types must be a list of qualification type ids.", 400)
    out = []
    for value in raw:
        if type(value) is not int or not con.execute("SELECT 1 FROM qualification_types WHERE id=?", (value,)).fetchone():
            raise ChoiceError("Choose existing qualification types.", 400)
        if value not in out:
            out.append(value)
    return out


def set_types(con, kind, ref, type_ids):
    con.execute("DELETE FROM choice_qualifications WHERE kind=? AND ref=?", (kind, str(ref)))
    con.executemany("INSERT INTO choice_qualifications (kind, ref, type_id) VALUES (?,?,?)",
                    [(kind, str(ref), t) for t in type_ids])


def forget(con, kind, ref):
    con.execute("DELETE FROM choice_qualifications WHERE kind=? AND ref=?", (kind, str(ref)))


def needs(con, operator_id=None, category=None, authorisation_id=None):
    """The qualification-type lists a choice needs (each list: one of these types); [] when it is free."""
    lists = []
    if operator_id is not None and not con.execute("SELECT 1 FROM operators WHERE id=? AND own=1", (operator_id,)).fetchone():
        lists.append(types_of(con, "operator", operator_id))
    if authorisation_id is not None:
        lists.append(types_of(con, "authorisation", authorisation_id))
        row = con.execute("SELECT category FROM authorisations WHERE id=?", (authorisation_id,)).fetchone()
        category = row["category"] if row else category
    if category is not None and category not in FREE_CATEGORIES:
        lists.append(types_of(con, "category", category))
    return [types for types in lists if types]


def holds(con, user_id, types):
    return any(qualifications.has_qualification(con, user_id, t) for t in types)


def person(con, user_id):
    return con.execute("SELECT id, is_admin, COALESCE(display_name, username) AS name FROM users WHERE id=?",
                       (user_id,)).fetchone()


def check(con, chooser, pic_id, operator_id=None, category=None, authorisation_id=None):
    """Raise ChoiceError unless the chooser (a users row) and the PIC (id or None) may make this choice; an
    administrator choosing needs nothing."""
    if chooser["is_admin"]:
        return
    lists = needs(con, operator_id, category, authorisation_id)
    if not lists:
        return
    people = [(chooser["id"], "You")]
    if pic_id is not None and pic_id != chooser["id"]:
        pic = person(con, pic_id)
        if pic is not None:
            people.append((pic_id, f"The PIC ({pic['name']})"))
    names = {r["id"]: r["name"] for r in con.execute("SELECT id, name FROM qualification_types")}
    for uid, who in people:
        for types in lists:
            if not holds(con, uid, types):
                what = " or ".join(names.get(t, str(t)) for t in types)
                raise ChoiceError(f"{who} need{'s' if who != 'You' else ''} a current {what} qualification for this"
                                  " operator or category.")


def pic_checks(con, viewer):
    """A function (pic id, category, authorisation id, day) -> why the PIC did not meet the lists of the category and
    the authorisation on that day (YYYY-MM-DD), or None. One of each list is enough; an empty list asks nothing.
    Approved qualifications count from valid_from until valid_until, both inclusive (empty: no limit), also those
    replaced by a renewal since; revoked ones, and those they had replaced, until the day of the revocation.
    Qualifications are private: the viewer (a users row) gets it for their own flights, an administrator for all."""
    listed = {key: types for key, types in rules(con).items() if key[0] in ("category", "authorisation")}
    names = {r["id"]: r["name"] for r in con.execute("SELECT id, name FROM qualification_types")} if listed else {}
    held = {}
    if listed:
        for r in con.execute(
                "SELECT q.user_id, q.type_id, q.valid_from, q.valid_until, CASE q.status WHEN 'revoked' THEN q.revoked_at"
                " WHEN 'superseded' THEN (SELECT MIN(n.revoked_at) FROM qualification_submissions n"
                " WHERE n.user_id=q.user_id AND n.type_id=q.type_id AND n.status='revoked'"
                " AND n.revoked_at>=COALESCE(q.reviewed_at,'')) END AS revoked_at"
                " FROM qualification_submissions q WHERE q.status IN ('approved','superseded','revoked')"):
            until = min(r["valid_until"] or "9999", (r["revoked_at"] or "9999")[:10])
            held.setdefault((r["user_id"], r["type_id"]), []).append((r["valid_from"] or "", until))

    def near(pic_id, type_id, day):
        """The period that explains it best: the last one that ended before the day, else the first that began after."""
        periods = held.get((pic_id, type_id), [])
        ended = [until for start, until in periods if until < day]
        later = [start for start, until in periods if start > day]
        return (f"{names[type_id]} ended {max(ended)}" if ended
                else f"{names[type_id]} only from {min(later)}" if later else None)

    def check(pic_id, category, authorisation_id, day):
        if not qualifications.can_see_quals(con, viewer, pic_id):
            return None
        for key in (("category", category), ("authorisation", str(authorisation_id))):
            types = listed.get(key)
            if not types or any(start <= day <= until for t in types for start, until in held.get((pic_id, t), [])):
                continue
            why = ", ".join(filter(None, (near(pic_id, t, day) for t in types)))
            return f"PIC had no valid {' or '.join(names[t] for t in types)} on {day}" + (f" ({why})" if why else "")
        return None

    return check


def allowed(con, user):
    """What this person may choose (for the selects): {"operators": {id: bool}, "authorisations": {id: bool},
    "categories": {key: bool}}."""
    admin = bool(user["is_admin"])
    ok = lambda **choice: admin or all(holds(con, user["id"], t) for t in needs(con, **choice))  # noqa: E731
    return {"operators": {r[0]: ok(operator_id=r[0]) for r in con.execute("SELECT id FROM operators")},
            "authorisations": {r[0]: ok(authorisation_id=r[0]) for r in con.execute("SELECT id FROM authorisations")},
            "categories": {key: ok(category=key) for key in categories.CATEGORIES}}
