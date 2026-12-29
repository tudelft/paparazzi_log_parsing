import datetime
import os
import unittest
from unittest.mock import patch

from modules import ModuleError
from modules.agenda import bookings, operations, providers
from .test_historical import AgendaAppTests
from .test_operations import FORECAST

DAY = (datetime.date.today() + datetime.timedelta(days=3)).isoformat()


class FakeProvider(providers.Provider):
    """Books nothing: remembers what the agenda told it."""

    mode = "fake"

    def __init__(self):
        self.events, self.saved, self.choices = [], [], []

    def settings(self, con, row):
        return {"room": "A"}

    def save_settings(self, con, body, place_id):
        if body.get("room") == "bad":
            raise ValueError("No such room.")
        self.saved.append((place_id, body.get("room")))

    def place_booking(self, con, row, user):
        return {"rooms": 2}

    def save_choice(self, con, booking_id, place_id, body, start, end):
        if "room" not in body:
            return None
        self.choices.append((place_id, body["room"]))
        return True

    def event(self, con, booking_id, event, approved, book_by, was=None, was_start=None):
        self.events.append((event, approved, book_by))
        con.execute("UPDATE operation_slots SET external=?, external_status='requested' WHERE booking_id=?",
                    (self.mode, booking_id))

    def external(self, con, slot, user, decide):
        return dict(mode=self.mode, provider="Fake", status=slot["external_status"], book_by=None)

    def may_open(self, con, slot, user):
        return slot["place_id"] == 1 and user["id"] == 5


class BookingProviderTests(AgendaAppTests):
    """The booking_provider hook: a module's provider books the slots of a location (agenda/providers.py)."""

    def setUp(self):
        super().setUp()
        self.fake, self.desks = FakeProvider(), []
        hooks = self.ns["MODULES"].hooks
        for p in (patch.dict(os.environ, LOGDB_OPERATIONS="1"),
                  patch.object(operations.weather, "forecast_window", return_value=FORECAST),
                  patch.dict(hooks, booking_provider=[("fake", self.provide)])):
            p.start()
            self.addCleanup(p.stop)
        self.sign_in(1)

    def provide(self, desk):
        self.desks.append(desk)
        return [self.fake]

    def save(self, **body):
        return self.client.put("/api/admin/places/1", json={"bookable": True, "booking_mode": "fake", **body})

    def test_location_settings(self):
        self.assertEqual(self.save(room="A").status_code, 200)
        self.assertEqual(self.fake.saved, [(1, "A")])
        place = next(p for p in self.client.get("/api/places").json["places"] if p["id"] == 1)
        self.assertEqual((place["booking_mode"], place["fake"]), ("fake", {"room": "A"}))
        refused = self.save(room="bad")
        self.assertEqual((refused.status_code, refused.json["error"]), (400, "No such room."))
        self.assertIs(self.desks[0].Provider, providers.Provider)

    def test_slot_is_booked_by_the_provider(self):
        self.save(booking_lead_hours=24)
        self.assertEqual(operations.providers.by_mode("fake"), self.fake)
        r = self.client.post("/api/operations", json={"place_id": 1, "start": f"{DAY}T08:30", "end": f"{DAY}T10:30",
                                                      "projects": [1], "room": "B"})
        self.assertEqual(r.status_code, 201, r.json)
        self.assertEqual(self.fake.choices, [(1, "B")])
        day_before = (datetime.date.fromisoformat(DAY) - datetime.timedelta(days=1)).isoformat()
        self.assertEqual(self.fake.events[0], ("request", 1, f"{day_before}T08:30"))
        external = self.client.get(f"/api/operations/{r.json['id']}").json["external"]
        self.assertEqual((external["provider"], external["status"]), ("Fake", "requested"))
        self.client.delete(f"/api/operations/{r.json['id']}")
        self.assertEqual(self.fake.events[-1][0], "cancelled")

    def test_mode_needs_its_provider(self):
        with patch.dict(self.ns["MODULES"].hooks, booking_provider=[]):
            refused = self.save()
        self.assertEqual((refused.status_code, refused.json["error"]), (400, "booking_mode must be none or mail."))

    def test_start_is_refused_without_the_provider(self):
        providers.check(self.con)  # booked nowhere else: fine
        self.save()
        providers.check(self.con)  # its provider is loaded
        with patch.dict(self.ns["MODULES"].hooks, booking_provider=[]):
            with self.assertRaisesRegex(ModuleError, "Field: booked through 'fake'"):
                providers.check(self.con)

    def hide_operations(self):
        """Outdoor operations are seen only by who may plan, and nobody holds the qualification for it."""
        item = self.client.get("/api/operations/options").json["item_id"]
        kind = self.con.execute("INSERT INTO qualification_types(name, requires_evidence)"
                                " VALUES ('A1/A3', 0)").lastrowid
        self.con.commit()
        r = self.client.put(f"/api/admin/booking-things/{item}", json={
            "name": "Outdoor operations", "qualification_for": "viewing",
            "rules": [{"type_id": kind, "needs_approval": False}]})
        self.assertEqual(r.status_code, 200, r.json)

    def test_who_books_a_slot_opens_it_when_operations_are_hidden(self):
        self.save(room="A")
        slot = self.client.post("/api/operations", json={
            "place_id": 1, "start": f"{DAY}T10:00", "end": f"{DAY}T14:00", "projects": [1]}).json["id"]
        self.hide_operations()
        for user_id, status in ((5, 200), (4, 404), (1, 200)):
            self.sign_in(user_id)
            self.assertEqual(self.client.get(f"/api/operations/{slot}").status_code, status, user_id)
        self.sign_in(5)  # that slot only
        self.assertEqual(self.client.get("/api/operations/options").status_code, 404)
        self.con.execute("UPDATE operation_slots SET external='mail'")  # booked in another way
        self.con.execute("UPDATE places SET booking_mode='mail'")
        self.con.commit()
        self.assertEqual(self.client.get(f"/api/operations/{slot}").status_code, 404)

    def test_refusal_on_a_providers_own_route(self):
        """desk.BookingError answers with its text and status on any route, not only on the agenda's own."""
        handlers = self.ns["app"].error_handler_spec[None][None]
        self.assertIn(bookings.BookingError, handlers)
