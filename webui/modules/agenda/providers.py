"""Booking providers: where a location of Outdoor operations is booked when that is not by mail (operations.py does the
mail itself). A module adds one at the hook "booking_provider" (modules.HOOKS): fn(desk) returns a list of providers.
desk (desk.Desk) is what the agenda offers it; Provider below is also desk.Provider.

The agenda keeps the slots, their teams and the status Requested or Booked (operation_slots.external: the provider's
mode, external_status, external_ref, book_by). The provider books and cancels there and says what is shown of it.
"""
from modules import ModuleError


class Provider:
    """A booking provider: give it a mode and override what it does. con is the request's (or worker's) connection;
    methods called while something changes run in the caller's transaction."""

    mode = ""  # places.booking_mode and operation_slots.external of what is booked through it

    # ---- a location
    def settings(self, con, row):
        """Its settings of a location (places row) for Edit location, administrators only; None when never set."""
        return None

    def save_settings(self, con, body, place_id):
        """Save the settings sent with a location that is booked through it. ValueError refuses the change."""

    def place_booking(self, con, row, user):
        """What Plan flight needs to know of a location booked here (places row), added to mode, provider and
        lead_hours; user is None outside a request."""
        return {}

    # ---- a slot
    def save_choice(self, con, booking_id, place_id, body, start, end):
        """Keep what was chosen in Plan flight or Change time for a slot from start to end, when body has it: None
        when it has not, else whether it changed. ValueError when invalid."""
        return None

    def event(self, con, booking_id, event, approved, book_by, was=None, was_start=None):
        """A slot changed: request, joined, left, moved or cancelled (operations.external_event). approved: its number
        of approved teams; was: the old time as text; was_start: the old start, or the new one with a new choice."""

    def refresh(self, con, booking_id):
        """A slot is opened: look again at what is booked there, when that is due. Called for every slot."""

    def reminder(self, con, booking_id):
        """The slot is still not booked shortly before its deadline."""

    def external(self, con, slot, user, decide):
        """The slot's booking for its dialog (slot: operation_slots row with booking_mode and booking_provider;
        decide: the user may approve teams): at least mode, provider, status and book_by."""
        return None

    def may_open(self, con, slot, user):
        """Whether someone who may not see Outdoor operations still opens this slot (place_id, external, booking_mode),
        e.g. because they book it there."""
        return False

    # ---- elsewhere
    def flight_booking(self, con, place, entry):
        """What was booked at a location (operations.place_geometry) during a flight without a planned slot, or None."""
        return None

    def start(self, connect):
        """The server starts: begin background work, if any. connect() opens a database connection."""

    def status(self, con):
        """Its background work for the Server tab of Statistics; None when no location uses it."""
        return None


_core = _desk = None  # set when the agenda is registered (use)


def use(core, desk):
    global _core, _desk
    _core, _desk = core, desk


def available():
    """The providers of the loaded modules."""
    return _core.collect("booking_provider", _desk) if _core else []


def by_mode(mode):
    return next((p for p in available() if p.mode == mode), None)


def of_slot(row):
    """The provider of a slot (a row with external and its location's booking_mode), or None: by mail or not at all."""
    return by_mode(row["external"] or row["booking_mode"])



def check(con):
    """The server does not start while a location is booked through a provider that is not loaded: its slots would no
    longer be booked or cancelled, without anyone noticing (the "check" hook)."""
    known = {"none", "mail", *(p.mode for p in available())}
    missing = {}
    for name, mode in con.execute("SELECT name, booking_mode FROM places ORDER BY name"):
        if mode not in known:
            missing.setdefault(mode, []).append(name)
    if missing:
        raise ModuleError("; ".join(f"{', '.join(names)}: booked through {mode!r}, but no module in LOGDB_MODULES"
                                    " provides it. Load that module" for mode, names in missing.items()) + ".")


def by_mode_answers(method, *args):
    """{mode: answer} of one method of every provider."""
    return {p.mode: getattr(p, method)(*args) for p in available()}
