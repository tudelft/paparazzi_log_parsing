"""The agenda's parts of the Home page (the "home" hook): upcoming bookings, today's and those to approve."""
import datetime

from . import bookings

BOOKING_DAYS = 14
BOOKINGS_SHOWN = 5
IN_TEAM = ("b.id IN (SELECT o.booking_id FROM operation_teams o WHERE o.status!='rejected' AND (o.pic_id=?"
           " OR o.id IN (SELECT team_id FROM operation_crew WHERE user_id=?)))")  # PIC or crew of an outdoor flight


def home_data(con, user):
    now_local = datetime.datetime.now()  # bookings are local wall-clock times
    return dict(bookings=dict(enabled=True, upcoming=upcoming_bookings(con, user, now_local),
                              upcoming_all=upcoming_bookings(con, user, now_local, everyone=True),
                              today=bookings_today(con, user, now_local), to_approve=bookings_to_approve(con, user)))


def upcoming_bookings(con, user, now_local, everyone=False):
    """Bookings that have not ended, in the next BOOKING_DAYS days, on things the user can view: their own (also outdoor
    flight slots where they are PIC or crew of a team), or (everyone) everybody's, as the agenda shows them (with the
    person who booked)."""
    end = (now_local + datetime.timedelta(days=BOOKING_DAYS)).strftime("%Y-%m-%dT%H:%M")
    items = {}
    out = []
    for b in con.execute(
            "SELECT b.*, COALESCE(u.display_name, u.username) AS person, (b.user_id=? OR " + IN_TEAM + ") AS own"
            " FROM bookings b JOIN users u ON u.id=b.user_id"
            " WHERE (? OR b.user_id=? OR " + IN_TEAM + ") AND b.ends_at>? AND b.starts_at<? AND b.status!='rejected'"
            " ORDER BY b.starts_at, b.id", (user["id"], user["id"], user["id"], bool(everyone), user["id"],
                                            user["id"], user["id"], now_local.strftime("%Y-%m-%dT%H:%M"), end)):
        item = thing(con, items, b["thing_id"], user)
        if item is None:
            continue
        flags = bookings.booking_flags(con, b["id"])
        out.append(dict(id=b["id"], thing_id=b["thing_id"], thing=item["name"], place=item["place_name"], description=b["description"],
                        start=b["starts_at"], end=b["ends_at"], pending=b["status"] == "pending",
                        person=b["person"], mine=bool(b["own"]),
                        flags=[f["label"] for f in item["flags"] if f["id"] in flags]))
        if len(out) == BOOKINGS_SHOWN * (2 if everyone else 1):
            break
    return out


def bookings_today(con, user, now_local):
    """Everyone's bookings today on things the user can view (what is planned today), without descriptions."""
    day = now_local.strftime("%Y-%m-%d")
    nxt = (now_local + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
    items, out = {}, []
    for b in con.execute(
            "SELECT b.*, COALESCE(u.display_name, u.username) AS person FROM bookings b JOIN users u ON u.id=b.user_id"
            " WHERE b.starts_at<? AND b.ends_at>? AND b.status!='rejected' ORDER BY b.starts_at, b.id", (nxt, day)):
        item = thing(con, items, b["thing_id"], user)
        if item is not None:
            out.append(dict(thing=item["name"], place=item["place_name"], person=b["person"],
                            start=b["starts_at"], end=b["ends_at"]))
    return out[:10]


def bookings_to_approve(con, user):
    """Pending bookings this person decides (administrators: all; approvers: their items): the count and where the
    first one is, for the Needs your attention card."""
    rows = con.execute(
        "SELECT b.thing_id, b.starts_at FROM bookings b WHERE b.status='pending'"
        + ("" if user["is_admin"] else " AND b.thing_id IN (SELECT thing_id FROM booking_approvers WHERE user_id=?)")
        + " ORDER BY b.starts_at", () if user["is_admin"] else (user["id"],)).fetchall()
    return dict(count=len(rows), thing_id=rows[0]["thing_id"] if rows else None,
                week=rows[0]["starts_at"][:10] if rows else None)


def thing(con, cache, thing_id, user):
    if thing_id not in cache:
        row = con.execute(bookings.ITEM_SQL + " WHERE t.id=?", (thing_id,)).fetchone()
        item = bookings.item_json(con, row, user) if row is not None else None
        cache[thing_id] = item if item and item["can_view"] and (item["active"] or user["is_admin"]) else None
    return cache[thing_id]
