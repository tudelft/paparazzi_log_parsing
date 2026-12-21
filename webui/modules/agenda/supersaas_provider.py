"""SuperSaaS as a booking provider of the agenda (providers.Provider): its methods, routes, page scripts and mail kind.
The work is in supersaas_settings.py and supersaas_booking.py, SuperSaaS itself in supersaas.py."""
import concurrent.futures
import datetime
import json

from flask import Response, abort, g, jsonify, redirect, request

from . import supersaas, supersaas_booking, supersaas_settings
from .providers import Provider

desk = None  # what the agenda offers a booking provider (desk.Desk), set by provide


class SuperSaasProvider(Provider):
    mode = "supersaas"

    def settings(self, con, row):
        return supersaas_settings.supersaas_settings(con, row)

    def save_settings(self, con, body, place_id):
        supersaas_settings.save_supersaas_settings(con, body, place_id)

    def place_booking(self, con, row, user):
        """The picker's map, and whether you may open it logged in (Book there)."""
        return dict(has_map=row["supersaas_map"] is not None,
                    can_book=bool(user) and supersaas.is_booker(con, row["id"], user))

    def save_choice(self, con, booking_id, place_id, body, start, end):
        if "supersaas_blocks" not in body:
            return None
        blocks = supersaas_booking.parse_blocks(con, place_id, body["supersaas_blocks"], start, end)
        old = con.execute("SELECT supersaas_blocks FROM operation_slots WHERE booking_id=?",
                          (booking_id,)).fetchone()[0]
        con.execute("UPDATE operation_slots SET supersaas_blocks=? WHERE booking_id=?",
                    (json.dumps(blocks), booking_id))
        return json.loads(old or "[]") != blocks

    def event(self, con, booking_id, event, approved, book_by, was=None, was_start=None):
        supersaas_booking.supersaas_event(con, booking_id, event, approved, book_by, was, was_start)

    def refresh(self, con, booking_id):
        supersaas_booking.sync_supersaas(con, booking_id=booking_id)

    def reminder(self, con, booking_id):
        """Its bookers (the administrators when none gets it)."""
        supersaas_booking.mail_bookers(con, booking_id, "reminder")

    def external(self, con, slot, user, decide):
        booker = supersaas.is_booker(con, slot["place_id"], user)
        blocks = json.loads(slot["supersaas_blocks"])
        waiting = slot["external_status"] == "requested" and slot["supersaas_attempted"] is None
        return dict(provider=slot["booking_provider"], status=slot["external_status"], book_by=slot["book_by"],
                    blocks=blocks, found=json.loads(slot["supersaas_found"]), error=slot["supersaas_error"],
                    checked_at=slot["supersaas_checked_at"], trying=bool(waiting and blocks),
                    can_book=booker, can_retry=booker or bool(user["is_admin"]) or decide, mode=self.mode)

    def flight_booking(self, con, place, entry):
        return supersaas_booking.supersaas_booking(con, place, entry)

    def start(self, connect):
        supersaas_booking.start_supersaas(connect)

    def status(self, con):
        return supersaas_booking.worker_status(con)


PROVIDER = SuperSaasProvider()


def provide(agenda_desk):
    """The booking_provider hook."""
    global desk
    desk = supersaas_booking.desk = supersaas_settings.desk = agenda_desk
    return [PROVIDER]


def is_booker(user, con=None):
    """Who may choose the Location bookings mails: administrators and the bookers of a location."""
    return bool(user["is_admin"]) or bool(con and con.execute(
        "SELECT 1 FROM place_bookers WHERE user_id=?", (user["id"],)).fetchone())


def register(core, bp):
    core.on("booking_provider", provide)
    core.mail_kind("external_booking", "Location bookings", "Bookers of a location booked through SuperSaaS: when the "
                   "logbook could not book a planned flight there, or a slot needs booking by hand.", after="preflight",
                   visible=is_booker, group="decisions")
    core.script("supersaas-picker.js", ["/agenda"])
    core.script("supersaas-agenda.js", ["/agenda"])
    core.script("supersaas-locations.js", ["/locations"])
    core.script("supersaas-status.js", ["/flight", "/stats"])
    register_routes(bp, core.conn, core.require_admin)


def register_routes(app, connection, require_admin):
    def refuse(text, status=400):
        return desk.BookingError(text, status)

    def supersaas_place(cid, place_id):
        cfg = supersaas.config(cid, place_id)
        if cfg is None:
            raise refuse("This location is not booked through SuperSaaS.", 404)
        return cfg

    @app.get("/api/operations/places/<int:place_id>/free")
    def free_blocks(place_id):
        """Plan flight's block picker: a day's blocks, fields and free blocks at a SuperSaaS location (?date=)."""
        desk.signed_in()
        cid = connection()
        cfg = supersaas_place(cid, place_id)
        day = request.args.get("date", "")
        try:
            datetime.date.fromisoformat(day)
        except ValueError:
            raise refuse("date is YYYY-MM-DD.") from None
        try:
            rows = supersaas.free(cfg, day)
        except supersaas.SuperSaasError as exc:
            raise refuse(f"SuperSaaS: {exc}", 502) from None
        return jsonify(**supersaas.grid(cfg, day, rows), form=supersaas.answers_brief(cfg))

    @app.get("/api/operations/supersaas/free")
    def free_week():
        """Free at the SuperSaaS locations for the Agenda (?from=YYYY-MM-DD&days=1..7): {places: [{id, name, provider,
        days: {day: [{start, end, fields: [{name, use, note}]}]}, error}]}; past days and blocks that have begun are left
        out. A location that cannot be read gets error (and no days)."""
        desk.signed_in()
        cid = connection()
        try:
            first = datetime.date.fromisoformat(request.args.get("from", ""))
            n = int(request.args.get("days", 7))
        except ValueError:
            raise refuse("from is YYYY-MM-DD; days is 1 to 7.") from None
        if not 1 <= n <= 7:
            raise refuse("from is YYYY-MM-DD; days is 1 to 7.")
        now = datetime.datetime.now(desk.zone()).strftime(desk.TIME_FORMAT)
        days = [d for d in ((first + datetime.timedelta(days=i)).isoformat() for i in range(n)) if d >= now[:10]]
        out = []
        for r in cid.execute("SELECT * FROM places WHERE booking_mode='supersaas' ORDER BY name").fetchall():
            cfg = supersaas.settings_of(r)
            place = dict(id=r["id"], name=r["name"], provider=r["booking_provider"] or "", days={}, error=None)
            try:  # the days are asked at once (one SuperSaaS call each, unless cached)
                with concurrent.futures.ThreadPoolExecutor(max_workers=7) as pool:
                    rows = dict(zip(days, pool.map(lambda d: supersaas.free(cfg, d, stale=True), days)))
                for day in days:
                    g = supersaas.grid(cfg, day, rows[day])
                    fields = {f["name"]: f for f in g["fields"]}
                    order = sorted(fields.values(), key=lambda f: (f["rank"] is None, f["rank"] or 0))
                    place["days"][day] = [
                        dict(start=b["start"], end=b["end"], fields=[
                            dict(name=f["name"], use=f["use"], note=f["note"]) for f in order
                            if [f["name"], b["start"]] in g["free"]])
                        for b in g["blocks"] if b["start"] > now]
            except supersaas.SuperSaasError as exc:
                place["days"], place["error"] = {}, f"SuperSaaS: {exc}"
            out.append(place)
        return jsonify(places=out)

    @app.get("/api/operations/places/<int:place_id>/supersaas")
    def open_supersaas(place_id):
        """Book there: open the schedule (on ?date=) logged in as the shared login. Bookers and administrators only;
        the address carries the checksum, so it is never shown, only redirected to."""
        desk.signed_in()
        cid = connection()
        cfg = supersaas_place(cid, place_id)
        if not supersaas.is_booker(cid, place_id, g.user):
            raise refuse("Only this location's bookers open SuperSaaS logged in.", 403)
        day = request.args.get("date", "")
        try:
            day = datetime.date.fromisoformat(day).isoformat()
        except ValueError:
            day = None
        response = redirect(supersaas.login_url(cfg, day))
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    @app.get("/api/operations/places/<int:place_id>/map")
    def place_map(place_id):
        """The map of a SuperSaaS location's fields, as uploaded in its settings."""
        desk.signed_in()
        cfg = supersaas_place(connection(), place_id)
        if cfg["map"] is None:
            abort(404)
        response = Response(cfg["map"], mimetype=cfg["map_type"])
        response.headers["Cache-Control"] = "private, max-age=300"
        return response

    @app.post("/api/operations/<int:booking_id>/supersaas/retry")
    def retry_supersaas(booking_id):
        """Try again: the worker books the slot's missing blocks once more."""
        desk.signed_in()
        cid = connection()
        with desk.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            slot = desk.slot(cid, booking_id)
            external = slot["external"]
            if not external or external.get("mode") != "supersaas" or external["status"] != "requested":
                raise refuse("This slot is not waiting to be booked through SuperSaaS.", 409)
            if not external["can_retry"]:
                raise refuse("Only bookers, approvers and administrators can try again.", 403)
            cid.execute("UPDATE operation_slots SET supersaas_attempted=NULL, supersaas_error=NULL WHERE booking_id=?",
                        (booking_id,))
            desk.log_booking(cid, slot["place_id"], booking_id, "requested", desk.blocks_text(external["blocks"]),
                             reason="Try again")
        supersaas.wake()
        return jsonify(ok=True)

    @app.post("/api/admin/places/<int:place_id>/supersaas/test")
    def admin_test_supersaas(place_id):
        """Test a location's SuperSaaS settings as sent (not saved): what they reach, or why not."""
        require_admin()
        con = connection()
        if not con.execute("SELECT 1 FROM places WHERE id=?", (place_id,)).fetchone():
            abort(404)
        try:
            cfg = supersaas_settings.supersaas_from_body(con, request.get_json(silent=True) or {}, place_id)
        except ValueError as exc:
            return jsonify(error=str(exc))
        return jsonify(supersaas_settings.test_supersaas(cfg))
