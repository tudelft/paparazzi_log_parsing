"""Booking planned slots at SuperSaaS locations: what a change of a slot means there, the worker that books and cancels,
finding our bookings again, and the mails to the bookers. Uses the agenda only through desk."""
import datetime
import json
import threading
import time

from . import supersaas

desk = None  # what the agenda offers a booking provider (desk.Desk), set by supersaas_provider.provide


def supersaas_event(con, booking_id, event, approved, book_by, was=None, was_start=None):
    """external_event for a location booked through SuperSaaS (in the caller's transaction). Its first approved team
    makes the slot requested: the SuperSaaS worker then books its ticked blocks (book_supersaas), or the bookers are
    mailed when none were ticked. A new time (was_start: the old start) moves the blocks as far as the start moved
    (a longer or shorter slot keeps them), cancels the bookings no moved block uses (those named with the slot's
    reference; others only outside the new time), and books again; a cancelled slot has its bookings there cancelled
    (supersaas_cancels). Joins and leaves need nothing there."""
    slot = con.execute("SELECT s.*, b.starts_at, b.ends_at FROM operation_slots s JOIN bookings b ON b.id=s.booking_id"
                       " WHERE s.booking_id=?", (booking_id,)).fetchone()
    found, blocks = json.loads(slot["supersaas_found"]), json.loads(slot["supersaas_blocks"])
    if slot["external"] is None:
        if approved and event != "cancelled":
            con.execute("UPDATE operation_slots SET external='supersaas', external_status='requested', requested_at=?,"
                        " book_by=? WHERE booking_id=?", (desk.utc_now(), book_by, booking_id))
            if blocks:
                supersaas.wake()
            else:  # nothing ticked (e.g. SuperSaaS could not be read while planning): a booker books it
                mail_bookers(con, booking_id, "request")
            desk.log_booking(con, slot["place_id"], booking_id, "requested", desk.blocks_text(blocks) or desk.slot_text(slot),
                             reason="Plan approved" + ("" if blocks else ": nothing ticked, bookers mailed"))
        return
    if event == "moved":
        moved = blocks
        if blocks:  # the ticked blocks keep their place in the slot: shifted as far as its start moved
            hours = (datetime.datetime.strptime(slot["starts_at"], desk.TIME_FORMAT) - datetime.datetime.strptime(
                was_start or slot["starts_at"], desk.TIME_FORMAT)).total_seconds() / 3600
            moved = [dict(b, start=desk.local_time(b["start"], hours), end=desk.local_time(b["end"], hours)) for b in blocks]
            moved = [b for b in moved if slot["starts_at"][:10] <= b["start"][:10] <= slot["ends_at"][:10]]
            con.execute("UPDATE operation_slots SET supersaas_blocks=?, supersaas_attempted=NULL, supersaas_error=NULL"
                        " WHERE booking_id=?", (json.dumps(moved), booking_id))
        queue_cancels(con, slot["place_id"], [b for b in found if not supersaas.covered(b, moved) and (
            b.get("ref") == booking_id or not (b["start"] < slot["ends_at"] and b["end"] > slot["starts_at"]))], booking_id)
        con.execute("UPDATE operation_slots SET external_status='requested', external_ref=NULL, book_by=?,"
                    " reminded_at=NULL WHERE booking_id=?", (book_by, booking_id))
        if not blocks:
            mail_bookers(con, booking_id, "change", was)
        supersaas.wake()
        desk.log_booking(con, slot["place_id"], booking_id, "requested", desk.blocks_text(moved) or desk.slot_text(slot),
                         reason=("Blocks changed" if was == desk.when(slot["starts_at"], slot["ends_at"]) else f"Time changed (was {was})")
                                + ("" if blocks else ": bookers mailed"))
    elif event == "cancelled":
        queue_cancels(con, slot["place_id"], found, booking_id)
        con.execute("UPDATE operation_slots SET external=NULL, external_status=NULL, external_ref=NULL,"
                    " supersaas_found='[]' WHERE booking_id=?", (booking_id,))
        supersaas.wake()


def queue_cancels(con, place_id, found, booking_id=None):
    con.executemany("INSERT INTO supersaas_cancels(place_id, external_id, start, created_at, booking_id, field, end)"
                    " VALUES (?,?,?,?,?,?,?)", [(place_id, b["id"], b["start"], desk.utc_now(), booking_id, b.get("field", ""),
                                                 b.get("end")) for b in found if b.get("id")])


def fields_ref(found):
    """The fields of our bookings, as the slot's external_ref (shown as Booked · …)."""
    return ", ".join(dict.fromkeys(b["field"] for b in found)) or None


def supersaas_mail(con, booking_id, event, was=None):
    """(subject, body, path) of a mail to the bookers about a slot: request, change, cancelled, reminder or failed."""
    r = con.execute("SELECT b.starts_at, b.ends_at, b.thing_id, s.book_by, s.external_ref, p.name AS place,"
                    " p.booking_provider, COALESCE(u.display_name,u.username) AS planner, s.supersaas_blocks AS blocks,"
                    " s.supersaas_error AS error FROM bookings b JOIN operation_slots s ON s.booking_id=b.id"
                    " JOIN places p ON p.id=s.place_id JOIN users u ON u.id=b.user_id WHERE b.id=?",
                    (booking_id,)).fetchone()
    span, at = desk.when(r["starts_at"], r["ends_at"]), r["booking_provider"] or "the location"
    blocks = json.loads(r["blocks"] or "[]")
    wanted = "; ".join(f"{b['field']} {b['start'][11:]}–{b['end'][11:]}" for b in blocks) or "any free field"
    teams = [f"{t['pic']}" + (f" ({', '.join(d['name'] for d in desk.drones_of(con, t['id']))})" if desk.drones_of(con, t["id"]) else "")
             + (f": {t['goal']}" if t["goal"] else "")
             for t in con.execute("SELECT o.id, o.goal, COALESCE(u.display_name,u.username) AS pic FROM operation_teams o"
                                  " JOIN users u ON u.id=o.pic_id WHERE o.booking_id=? AND o.status='approved'"
                                  " ORDER BY o.id", (booking_id,))]
    intro = {"request": f"{r['planner']} planned an outdoor flight at {r['place']} for {span}. Please book it at {at}.",
             "change": f"The slot at {r['place']} is now {span} (was {was}). Please change the booking at {at}"
                       + (f" ({r['external_ref']})." if r["external_ref"] else "."),
             "cancelled": f"The slot at {r['place']} for {span} was cancelled, but it is booked at {at}"
                          f" ({r['external_ref'] or '?'}). Please cancel it there.",
             "reminder": f"The slot at {r['place']} for {span} is not booked at {at} yet.",
             "failed": f"The logbook could not book everything at {at} for the slot at {r['place']}, {span}:"
                       f" {r['error'] or 'see the slot'}."}[event]
    lines = [intro, "", f"Fields and blocks: {wanted}", f"Teams: {'; '.join(teams) or '-'}"]
    if r["book_by"] and event != "cancelled":
        lines.append(f"Book by: {r['book_by'].replace('T', ' ')}")
    lines.append("Open the slot: Book there opens the booking page logged in, Try again lets the logbook book it again."
                 " The logbook finds bookings made there by itself.")
    subject = {"request": "Please book", "change": "Booking change", "cancelled": "Please cancel",
               "reminder": "Not booked yet", "failed": "Not booked"}[event]
    return f"{subject}: {r['place']}, {span}", "\n".join(lines), f"/agenda?item={r['thing_id']}&slot={booking_id}"


def mail_bookers(con, booking_id, event, was=None, skip=None):
    """Mail the location's bookers (kind external_booking, which each can turn off); when none gets it, the
    administrators' notices do, so a request is never lost."""
    subject, body, path = supersaas_mail(con, booking_id, event, was)
    place_id = con.execute("SELECT place_id FROM operation_slots WHERE booking_id=?", (booking_id,)).fetchone()[0]
    key = {"reminder": f"supersaas:{booking_id}:reminder", "failed": f"supersaas:{booking_id}:failed:{desk.utc_now()}"}.get(
        event, f"supersaas:{booking_id}:{event}:{was or ''}")
    sent = sum(desk.notify(con, uid, "external_booking", subject, body, path, key=key)
               for uid in supersaas.bookers(con, place_id) if uid != skip)
    if not sent:
        desk.notify_admins(con, subject, body, path, key=key, skip=skip)


def sync_supersaas(con, place_id=None, booking_id=None, force=False):
    """Find our bookings at SuperSaaS locations again: each slot that has not ended gets the bookings named with its
    reference (S<slot>, see supersaas.booking_name), and those without one that overlap it (operation_slots.supersaas_found); a requested slot is booked (external_ref: the fields) when they hold every ticked
    block, requested again when not. One agenda call per location; a location is looked at again after SYNC_EVERY seconds (SYNC_OPEN for one
    slot that is opened or still requested), or now with force. Errors are kept quiet (the next look tries again). Commits."""
    today = datetime.datetime.now(desk.zone()).strftime(desk.TIME_FORMAT)
    every = supersaas.SYNC_OPEN if booking_id else supersaas.SYNC_EVERY
    sql = ("SELECT s.booking_id, s.place_id, s.external, s.external_status, s.supersaas_checked_at AS checked_at,"
           " b.starts_at, b.ends_at,"
           " s.supersaas_blocks AS blocks"
           " FROM operation_slots s JOIN bookings b ON b.id=s.booking_id JOIN places p ON p.id=s.place_id"
           " WHERE p.booking_mode='supersaas' AND COALESCE(s.external, 'supersaas')='supersaas' AND b.ends_at>?"
           " AND b.status!='rejected'")
    args = [today]
    if place_id is not None:
        sql, args = sql + " AND s.place_id=?", args + [place_id]
    if booking_id is not None:
        sql, args = sql + " AND s.booking_id=?", args + [booking_id]
    slots = con.execute(sql, args).fetchall()
    ago = lambda seconds: (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=seconds)).strftime(  # noqa: E731
        "%Y-%m-%dT%H:%M:%SZ")
    cutoff, soon = ago(every), ago(supersaas.SYNC_OPEN)
    stale = {} if force else None
    for s in slots:  # a slot still being booked is looked at as often as an opened one
        if force or not s["checked_at"] or s["checked_at"] < (soon if s["external_status"] == "requested" else cutoff):
            stale = stale if stale is not None else {}
            stale.setdefault(s["place_id"], []).append(s)
    for pid, rows in (stale or {}).items():
        cfg = supersaas.config(con, pid)
        try:
            ours = supersaas.our_bookings(cfg, min(r["starts_at"] for r in rows)[:10])
        except supersaas.SuperSaasError:
            continue
        stamp = desk.utc_now()
        for s in rows:
            ticked = json.loads(s["blocks"] or "[]")  # may reach outside the slot's time
            since = min([s["starts_at"]] + [t["start"] for t in ticked])
            until = max([s["ends_at"]] + [t["end"] for t in ticked])
            here = [supersaas.brief(b) for b in ours  # its reference, else (made by hand) the time
                    if supersaas.brief(b)["ref"] == s["booking_id"] or supersaas.brief(b)["ref"] is None
                    and str(b.get("start"))[:16] < until and str(b.get("finish"))[:16] > since]
            with desk.write_lock:
                x = con.execute("SELECT external, external_status, supersaas_blocks FROM operation_slots WHERE booking_id=?",
                                (s["booking_id"],)).fetchone()
                if x is None:  # gone meanwhile
                    continue
                con.execute("UPDATE operation_slots SET supersaas_found=?, supersaas_checked_at=? WHERE booking_id=?",
                            (json.dumps(here), stamp, s["booking_id"]))
                done = bool(here) and all(supersaas.covered(b, here) for b in json.loads(x["supersaas_blocks"]))
                if x["external"]:  # booked: everything ticked is there (or anything, when nothing was ticked)
                    con.execute("UPDATE operation_slots SET external_status=?, external_ref=?,"
                                " booked_at=CASE WHEN ? AND booked_at IS NULL THEN ? ELSE booked_at END WHERE booking_id=?",
                                ("booked" if done else "requested", fields_ref(here), done, stamp, s["booking_id"]))
                    if done and x["external_status"] != "booked":
                        desk.mail_booked(con, s["booking_id"], fields_ref(here))
                con.commit()


def parse_blocks(con, place_id, raw, start, end):
    """The SuperSaaS blocks ticked in Plan flight ([{field, start, end}]) for a slot from start to end, on its day(s)
    but not necessarily within its time (Plan flight warns); [] when the location is not booked through SuperSaaS or
    nothing was ticked. ValueError when invalid."""
    if not raw or not supersaas.config(con, place_id):
        return []
    if not isinstance(raw, list) or len(raw) > 60:
        raise ValueError("supersaas_blocks: at most 60 blocks.")
    out = []
    for b in raw:
        if not isinstance(b, dict) or not isinstance(b.get("field"), str) or not 0 < len(b["field"]) <= 80:
            raise ValueError("Each block has a field, start and end.")
        bs, be = (desk.parse_time(b.get(k), "Block " + k).strftime(desk.TIME_FORMAT) for k in ("start", "end"))
        if not (start[:10] <= bs[:10] <= end[:10]):
            raise ValueError("The ticked blocks must be on the plan's day.")
        if any(supersaas.key(o["field"]) == supersaas.key(b["field"]) and o["start"] < be and o["end"] > bs for o in out):
            raise ValueError("A block is ticked twice.")
        out.append(dict(field=b["field"], start=bs, end=be))
    return sorted(out, key=lambda b: (b["start"], b["field"]))


def book_supersaas(con, booking_id):
    """Book a requested slot's ticked blocks that are not booked yet (the SuperSaaS worker), once for each set of
    missing blocks: checks what is booked, books what is free through the schedule page with the location's name,
    mobile and form answers, checks again and keeps why anything is missing (operation_slots.supersaas_error, mailed to the
    bookers). A slot cancelled meanwhile has what was just booked cancelled again."""
    r = con.execute("SELECT s.place_id, s.external, s.external_status, b.starts_at, b.ends_at, b.status,"
                    " s.supersaas_blocks AS blocks, s.supersaas_attempted AS attempted,"
                    " COALESCE(u.display_name,u.username) AS booker"
                    " FROM operation_slots s JOIN bookings b ON b.id=s.booking_id LEFT JOIN users u ON u.id=b.user_id"
                    " WHERE s.booking_id=?",
                    (booking_id,)).fetchone()
    cfg = r and supersaas.config(con, r["place_id"])
    if not cfg or r["external"] != "supersaas" or r["external_status"] != "requested" or r["status"] == "rejected":
        return
    blocks = json.loads(r["blocks"] or "[]")
    sync_supersaas(con, booking_id=booking_id, force=True)
    found = json.loads(con.execute("SELECT supersaas_found FROM operation_slots WHERE booking_id=?",
                                   (booking_id,)).fetchone()[0])
    todo = [b for b in blocks if not supersaas.covered(b, found)]
    if not todo or json.dumps(todo) == r["attempted"]:
        return
    before = {b.get("id") for b in found}
    now = datetime.datetime.now(desk.zone()).strftime(desk.TIME_FORMAT)
    problems, sessions = {}, {}
    label = lambda b: f"{b['field']} {b['start'][11:]}–{b['end'][11:]}"  # noqa: E731
    for b in todo:
        try:
            if b["start"] <= now:
                problems[label(b)] = "has begun"
                continue
            day = b["start"][:10]
            row = next((f for f in supersaas.free(cfg, day, fresh=day not in sessions)
                        if supersaas.key(f["field"]) == supersaas.key(b["field"]) and f["start"] == b["start"]), None)
            if row is None:
                problems[label(b)] = "was taken"
                continue
            if day not in sessions:
                sessions[day] = supersaas.Session(cfg, day)
            sessions[day].book(row["resource_id"], row["start"], row["end"], supersaas.booking_name(cfg["booking_name"], booking_id, r["booker"]), cfg["mobile"],
                               supersaas.answers(cfg))
        except supersaas.SuperSaasError as exc:
            problems[label(b)] = f"could not be booked ({exc})"
    sync_supersaas(con, booking_id=booking_id, force=True)
    found = json.loads((con.execute("SELECT supersaas_found FROM operation_slots WHERE booking_id=?",
                                    (booking_id,)).fetchone() or ["[]"])[0])
    if not con.execute("SELECT 1 FROM bookings WHERE id=?", (booking_id,)).fetchone():  # cancelled meanwhile
        ours = supersaas.our_bookings(cfg, r["starts_at"][:10])
        with desk.write_lock:
            queue_cancels(con, r["place_id"], [supersaas.brief(b) for b in ours if any(
                supersaas.covered(t, [supersaas.brief(b)]) for t in todo)], booking_id)
            con.commit()
        return
    missing = [b for b in todo if not supersaas.covered(b, found)]
    error = "; ".join(f"{label(b)} {problems.get(label(b), 'is not there after booking')}" for b in missing) or None
    with desk.write_lock:
        con.execute("UPDATE operation_slots SET supersaas_attempted=?, supersaas_error=? WHERE booking_id=?",
                    (json.dumps(todo), error, booking_id))
        new = [b for b in found if b.get("id") not in before]
        if new:
            desk.log_booking(con, r["place_id"], booking_id, "booked", desk.blocks_text(new),
                             "no. " + ", ".join(str(b["id"]) for b in new))
        if error:
            mail_bookers(con, booking_id, "failed")
            desk.log_booking(con, r["place_id"], booking_id, "not_booked", desk.blocks_text(missing), error, "Bookers mailed")
        con.commit()


def cancel_supersaas(con):
    """Cancel the bookings of moved and cancelled slots (supersaas_cancels) through the schedule page; each is
    tried a few times, then the administrators are told to cancel it by hand."""
    now = datetime.datetime.now(desk.zone()).strftime(desk.TIME_FORMAT)
    for c in con.execute("SELECT * FROM supersaas_cancels WHERE tries<3 ORDER BY id").fetchall():
        place = con.execute("SELECT * FROM places WHERE id=?", (c["place_id"],)).fetchone()
        cfg = supersaas.settings_of(place) if place and place["supersaas_checksum"] else None
        error = None
        if cfg is None or c["start"] <= now:
            error = "gone"
        else:
            try:
                supersaas.Session(cfg, c["start"][:10]).cancel(c["external_id"])
                if any(b.get("id") == c["external_id"] for b in supersaas.our_bookings(cfg, c["start"][:10])):
                    error = "still there after cancelling"
            except supersaas.SuperSaasError as exc:
                error = str(exc)
        what = desk.blocks_text([dict(field=c["field"], start=c["start"], end=c["end"] or c["start"])])
        with desk.write_lock:
            if error in (None, "gone"):
                con.execute("DELETE FROM supersaas_cancels WHERE id=?", (c["id"],))
                if error is None:
                    desk.log_booking(con, c["place_id"], c["booking_id"], "cancelled", what, f"no. {c['external_id']}")
            else:
                con.execute("UPDATE supersaas_cancels SET tries=tries+1, error=? WHERE id=?", (error, c["id"]))
                if c["tries"] + 1 >= 3:
                    desk.log_booking(con, c["place_id"], c["booking_id"], "cancel_failed", what,
                                     f"no. {c['external_id']}: {error}", "Administrators mailed to cancel it there")
                    place = con.execute("SELECT name FROM places WHERE id=?", (c["place_id"],)).fetchone()
                    desk.notify_admins(con, f"Please cancel: {place[0] if place else 'SuperSaaS'}, {c['start'].replace('T', ' ')}",
                                       f"The logbook could not cancel booking {c['external_id']} ({c['start'].replace('T', ' ')})"
                                       f" at SuperSaaS: {error}. Please cancel it there.", key=f"supersaas-cancel:{c['id']}")
            con.commit()


def supersaas_round(con):
    """One round of the SuperSaaS worker: cancel, book what is requested, look for our bookings now and then."""
    cancel_supersaas(con)
    today = datetime.datetime.now(desk.zone()).strftime(desk.TIME_FORMAT)
    for (bid,) in con.execute("SELECT s.booking_id FROM operation_slots s JOIN bookings b ON b.id=s.booking_id"
                              " JOIN places p ON p.id=s.place_id WHERE p.booking_mode='supersaas' AND s.external='supersaas'"
                              " AND s.external_status='requested' AND b.ends_at>? AND b.status!='rejected'"
                              " AND s.supersaas_blocks!='[]' ORDER BY b.starts_at", (today,)).fetchall():
        book_supersaas(con, bid)
    sync_supersaas(con)


_worker_started = False
LAST_ROUND = {"at": None, "error": None}  # the SuperSaaS worker's last round (UTC) and why it failed, for Statistics


def start_supersaas(connect_db):
    """The SuperSaaS worker thread: a round when woken (supersaas.wake) and every minute."""
    global _worker_started
    if _worker_started or not desk.enabled():
        return
    _worker_started = True

    def loop():
        import logging
        while True:
            supersaas.WAKE.wait(60)
            supersaas.WAKE.clear()
            time.sleep(1)  # let the request that woke it commit first
            con = None
            try:
                con = connect_db()
                if con.execute("SELECT 1 FROM places WHERE booking_mode='supersaas'").fetchone() \
                        or con.execute("SELECT 1 FROM supersaas_cancels").fetchone():
                    supersaas_round(con)
                    LAST_ROUND.update(at=desk.utc_now(), error=None)
            except Exception as exc:  # never let one problem stop the thread
                LAST_ROUND.update(at=desk.utc_now(), error=str(exc)[:200])
                logging.getLogger(__name__).exception("SuperSaaS round failed")
                try:
                    con and con.rollback()
                except Exception:
                    pass
    threading.Thread(target=loop, daemon=True, name="supersaas").start()


def worker_status(con):
    """The SuperSaaS worker for the Server tab of Statistics; None when no location uses it."""
    one = lambda sql, *args: con.execute(sql, args).fetchone()[0]  # noqa: E731
    if not one("SELECT COUNT(*) FROM places WHERE booking_mode='supersaas'"):
        return None
    return dict(
        enabled=True, last_round=LAST_ROUND["at"], error=LAST_ROUND["error"],
        requested=one("SELECT COUNT(*) FROM operation_slots s JOIN bookings b ON b.id=s.booking_id"
                      " WHERE s.external='supersaas' AND s.external_status='requested' AND b.ends_at>?",
                      datetime.datetime.now().strftime("%Y-%m-%dT%H:%M")),
        cancels=one("SELECT COUNT(*) FROM supersaas_cancels WHERE tries<3"))


def supersaas_booking(con, place, entry):
    """A flight without a planned slot at a location booked through SuperSaaS: our booking there during its takeoff
    (bookings made there by hand, or before the logbook booked): {provider, field, start, end, id} or None (also when
    SuperSaaS cannot be read)."""
    cfg = supersaas.config(con, place["id"])
    t = desk.local_of(entry.get("takeoff_utc"))
    if not cfg or t is None:
        return None
    try:
        found = [b for b in supersaas.bookings_on(cfg, t[:10]) if b["start"] <= t < b["end"]]
    except supersaas.SuperSaasError:
        return None
    if not found:
        return None
    return dict(provider=place["booking"]["provider"] if place["booking"] else "", field=", ".join(dict.fromkeys(
        b["field"] for b in found)), start=min(b["start"] for b in found), end=max(b["end"] for b in found),
        ids=[b["id"] for b in found])
