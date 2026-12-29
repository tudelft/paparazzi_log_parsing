"""What the agenda offers a booking provider (providers.py): its times, texts, booking log and mails. A provider uses
only this, never the agenda's files."""
from core import db
from core import mail

from . import bookings, operations, providers


class Desk:
    Provider = providers.Provider
    BookingError = bookings.BookingError  # an error for the user: BookingError(text, status=400)
    TIME_FORMAT = bookings.TIME_FORMAT    # local times of the agenda
    write_lock = db.write_lock

    enabled = staticmethod(operations.enabled)
    zone = staticmethod(operations.zone)
    local_time = staticmethod(operations.local_time)  # (time, hours): a local time moved by hours
    local_of = staticmethod(operations.local_of)      # (utc): a UTC time of a log as local time, or None
    parse_time = staticmethod(bookings.parse_time)    # (raw, label): datetime; BookingError when invalid
    utc_now = staticmethod(bookings.utc_now)
    when = staticmethod(bookings.when)                # (start, end): a slot's time as text
    blocks_text = staticmethod(operations.blocks_text)
    slot_text = staticmethod(operations.slot_text)
    drones_of = staticmethod(operations.drones_of)    # (con, team id)

    log_booking = staticmethod(operations.log_booking)
    mail_booked = staticmethod(operations.mail_booked)
    notify = staticmethod(mail.notify)
    notify_admins = staticmethod(mail.notify_admins)

    def __init__(self, signed_in, slot, visible):
        self.signed_in = signed_in  # (): refuses the request without a sign-in or without Outdoor operations
        self.slot = slot  # (con, booking id): the slot as its dialog gets it (place_id, external, ...); 404 when gone
        self.visible = visible  # (con): 404 for a signed-in person who may not see Outdoor operations
