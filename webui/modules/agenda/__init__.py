"""Agenda (LOGDB_MODULES=agenda): a week agenda of bookable items, and with LOGDB_OPERATIONS=1 Outdoor operations
(plan and book outdoor flights at bookable locations). Details in TECHNICAL.md (Booking
agenda).

A module that ships with the Web UI: it uses only the module interface (modules.Core), like any other module.
Its tables are its own schema steps (schema.py); only its columns of places stay in db.py. Its parts of the base
pages (Home, People, Locations, Statistics, the flight page) are page scripts in static/ (core.script).
"""
from . import bookings, cards, history, operations, providers, schema
from .desk import Desk

LOGDB_API = 1


def register(core):
    # API keys keep working as before: `read` keys may read; every change needs a browser session or an old full key
    bp = core.blueprint(api_keys=True)
    bookings.register(bp, core.conn, core.require_session, core.page)
    core.public("calendar_feed")  # the private calendar feed: its link carries a secret token instead of a sign-in
    for endpoint in ("calendar_link", "new_calendar_link", "remove_calendar_link"):  # shows or replaces that token
        core.own_step(endpoint)
    signed_in, slot, visible = operations.register(bp, core.conn, core.require_session, core.logbook_rows)
    operations.register_admin(bp, core.conn, core.require_admin)
    # booking providers: the booking_provider hook of the loaded modules
    providers.use(core, Desk(signed_in, slot, visible))
    # its tables: created by db.py until it became a module, so these steps change nothing in an existing database
    core.migration("tables", schema.TABLES)
    core.migration("columns-from-before", schema.upgrade)
    core.migration("checks-without-numbers", schema.shorten_checks)
    core.logbook_unrelated(*schema.LOGBOOK_UNRELATED)
    core.nav("/agenda", "Agenda", after="/")  # after Logbook
    # its parts of base pages: page scripts at their page hooks (window.Modules)
    core.script("flight.js", ["/flight"])
    core.script("stats.js", ["/stats", "/audit"])  # Location bookings: a tab of the Audit log
    core.script("home.js", ["/home"])
    core.script("locations.js", ["/locations"])
    core.script("people.js", ["/people"])

    core.on("check", providers.check)
    core.on("start", lambda connect: providers.by_mode_answers("start", connect))
    core.on("mail_round", lambda con: operations.queue_booking_reminders(con) if operations.enabled() else None)
    core.on("me", lambda: dict(bookings=True, operations=operations.enabled()))
    core.on("home", cards.home_data)
    core.on("choice_tables", lambda: [("planned slots", "operation_teams")])
    core.on("home_cards", lambda: [dict(key="coming", after="flying", options={"coming_mine": False})])
    core.on("place", operations.place_fields)
    core.on("place_save", operations.place_save)
    core.on("logbook", lambda con, rows: operations.chosen(con, rows))
    core.on("logbook_pics", lambda con, rows: operations.booked_pics(con, rows))
    core.on("flight", lambda con, entry: dict(operation=operations.flight_operation(con, entry),
                                             time_zone=operations.zone().key))
    core.on("server", lambda con: providers.by_mode_answers("status", con))
    core.on("activity", operations.activity)
    core.on("approval_history", history.items)

    core.mail_kind("bookings", "Bookings", "When you book, and when someone else changes or removes your booking.",
                   after="expiry", group="bookings", short="Booked, changed or removed")
    core.mail_kind("booking_overlaps", "Overlapping bookings", "When someone else books during one of your bookings.",
                   modes=("off", "immediate", "daily"), default="off", after="bookings",
                   group="bookings", short="Someone books during your booking")
    core.mail_kind("booking_requests", "Booking approvals", "Agendas that need approval: whether your booking is "
                   "approved or not (with the reason), and (administrators and approvers) new requests to decide.",
                   after="booking_overlaps", group="bookings", short="To decide, and the answer to yours")
    core.mail_kind("operations", "Outdoor flights", "Outdoor flight slots where you are PIC or crew: when you are "
                   "added or removed, a team joins or leaves, the time changes, the location is booked or the slot "
                   "is cancelled.", after="booking_requests", group="flights",
                   short="Slots where you are PIC or crew", visible=lambda user, con=None: operations.enabled())
