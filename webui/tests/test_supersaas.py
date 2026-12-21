import datetime
import os
import unittest
from unittest.mock import patch

from modules.agenda import operations, schema, supersaas, supersaas_booking
from .test_historical import AgendaAppTests
from .test_operations import FORECAST

DAY = (datetime.date.today() + datetime.timedelta(days=3)).isoformat()
CHECKSUM = "0123456789abcdef0123456789abcdef"  # made up
SETTINGS = {"booking_mode": "supersaas", "booking_lead_hours": 24,
            "supersaas_page": "https://www.supersaas.com/schedule/Example_Site/Fields",
            "supersaas_login": "lab@example.org", "supersaas_checksum": CHECKSUM, "supersaas_name": "Lab {reference}",
            "supersaas_mobile": "0600000000",
            "supersaas_fields": "Field 8: 80-100 m ★ Taxitrack\nField 9: 100-120 m\nField 1: 0-50 m rarely Platform",
            "supersaas_form": "7 | Drone type | VTOL\n1 | Pilot known | Ja = Yes"}


class FakeSuperSaas:
    """The read API and the schedule page of a made-up schedule: fields 1, 8 and 9, blocks 08:30 and 10:30."""

    def __init__(self):
        self.bookings, self.booked, self.cancelled, self.next_id = [], [], [], 500
        self.taken = set()  # (field, start) booked by someone else

    def get(self, path, params):
        if path.startswith("/api/free/"):
            day = params["from"][:10]
            held = {(b["res_name"], b["start"]) for b in self.bookings} | self.taken
            return {"slots": [{"id": 100 + n, "name": f"Field {n}", "start": f"{day}T{t}", "finish": f"{day}T{e}"}
                              for n in (1, 8, 9) for t, e in (("08:30", "10:30"), ("10:30", "12:30"))
                              if (f"Field {n}", f"{day}T{t}") not in held]}
        if path == "/api/agenda.json":
            return {"bookings": [dict(b) for b in self.bookings]}
        raise AssertionError(path)

    def session(self, fake):
        class Session:
            def __init__(self, cfg, day):
                self.cfg = cfg

            def book(self, resource_id, start, end, name, mobile, answers):
                fake.booked.append((resource_id, start, end, name, mobile, answers))
                fake.next_id += 1
                fake.bookings.append({"id": fake.next_id, "res_name": f"Field {resource_id - 100}", "start": start,
                                      "full_name": name,
                                      "finish": end, "schedule_id": 4242, "status_message": "Waiting"})

            def cancel(self, booking_id):
                fake.cancelled.append(booking_id)
                fake.bookings = [b for b in fake.bookings if b["id"] != booking_id]
        return Session


class SuperSaasTests(AgendaAppTests):
    def setUp(self):
        super().setUp()
        for p in (patch.dict(os.environ, LOGDB_OPERATIONS="1", LOGDB_SMTP_HOST="smtp.example.org"),
                  patch.object(operations.weather, "forecast_window", return_value=FORECAST)):
            p.start()
            self.addCleanup(p.stop)
        self.fake = FakeSuperSaas()
        supersaas._cache.clear()
        for p in (patch.object(supersaas, "_get", self.fake.get), patch.object(supersaas, "schedule_id", return_value=4242),
                  patch.object(supersaas, "Session", self.fake.session(self.fake)), patch.object(supersaas, "wake")):
            p.start()
            self.addCleanup(p.stop)
        self.con.execute("UPDATE users SET email='admin@example.org' WHERE id=1")
        self.con.commit()
        self.sign_in(1)
        r = self.client.put("/api/admin/places/1", json={"bookable": True, **SETTINGS})
        self.assertEqual(r.status_code, 200, r.json)

    def plan(self, blocks, **body):
        return self.client.post("/api/operations", json={
            "place_id": 1, "start": f"{DAY}T08:30", "end": f"{DAY}T12:30", "projects": [1],
            "supersaas_blocks": [{"field": "Field 8", "start": f"{DAY}T{s}", "end": f"{DAY}T{e}"} for s, e in blocks],
            **body})

    def test_settings(self):
        place = next(p for p in self.client.get("/api/places").json["places"] if p["id"] == 1)
        ss = place["supersaas"]
        self.assertEqual((place["booking_mode"], ss["schedule_id"], ss["checksum_set"]), ("supersaas", 4242, True))
        self.assertNotIn(CHECKSUM, str(place))
        self.assertEqual(ss["form_brief"], "VTOL · Yes")
        self.assertEqual(self.client.put("/api/admin/places/1", json={**SETTINGS, "supersaas_checksum": "nope"}).status_code, 400)
        self.assertEqual(self.client.put("/api/admin/places/1", json={**SETTINGS, "supersaas_fields": "x: 9-1 m"}).status_code, 400)
        moved = {**SETTINGS, "supersaas_page": "https://www.supersaas.com/schedule/Example_Site/Other"}
        with patch.object(supersaas, "schedule_id", side_effect=supersaas.SuperSaasError("enter it under Schedule no.")):
            self.assertIn("Schedule no.", self.client.put("/api/admin/places/1", json=moved).json["error"])
            self.assertEqual(self.client.put("/api/admin/places/1", json={**moved, "supersaas_schedule_id": 777}).status_code, 200)
        self.assertEqual(self.con.execute("SELECT supersaas_schedule_id FROM places WHERE id=1").fetchone()[0], 777)
        self.assertEqual(self.client.put("/api/admin/places/1", json=SETTINGS).status_code, 200)
        test = self.client.post("/api/admin/places/1/supersaas/test", json={}).json
        self.assertEqual((test["fields"], test["blocks"], test["bookings"]), (["Field 1", "Field 8", "Field 9"], ["08:30", "10:30"], 0))
        grid = self.client.get(f"/api/operations/places/1/free?date={DAY}").json
        self.assertEqual([(f["name"], f["use"], f["rank"]) for f in grid["fields"]],
                         [("Field 1", "rarely", 2), ("Field 8", "usual", 0), ("Field 9", "sometimes", 1)])
        self.assertEqual(len(grid["free"]), 6)
        week = self.client.get(f"/api/operations/supersaas/free?from={DAY}&days=2").json["places"][0]
        self.assertEqual((sorted(week["days"]), week["error"]), ([DAY, (datetime.date.fromisoformat(DAY) + datetime.timedelta(days=1)).isoformat()], None))
        self.assertEqual([[f["name"] for f in b["fields"]] for b in week["days"][DAY]], [["Field 8", "Field 9", "Field 1"]] * 2)
        self.sign_in(2)  # not a booker: no SuperSaaS login
        self.assertEqual(self.client.get(f"/api/operations/places/1/supersaas?date={DAY}").status_code, 403)
        self.sign_in(1)
        r = self.client.get(f"/api/operations/places/1/supersaas?date={DAY}")
        self.assertEqual((r.status_code, r.headers["Cache-Control"]), (302, "no-store"))
        self.assertIn("/api/login?", r.headers["Location"])

    def test_map(self):
        self.assertEqual(self.client.get("/api/operations/places/1/map").status_code, 404)
        self.con.execute("UPDATE places SET supersaas_map=?, supersaas_map_type='image/png' WHERE id=1", (b"picture",))
        self.con.commit()
        r = self.client.get("/api/operations/places/1/map")
        self.assertEqual((r.status_code, r.mimetype, r.data), (200, "image/png", b"picture"))

    def test_books_and_cancels(self):
        r = self.plan([("08:30", "10:30"), ("10:30", "12:30")])
        self.assertEqual(r.status_code, 201, r.json)
        bid = r.json["id"]
        self.assertEqual(self.client.get(f"/api/operations/{bid}").json["external"]["status"], "requested")
        supersaas_booking.supersaas_round(self.con)
        self.assertEqual([b[0] for b in self.fake.booked], [108, 108])
        self.assertEqual(self.fake.booked[0][3:], (f"Lab S{bid}", "0600000000", {"7": "VTOL", "1": "Ja"}))
        x = self.client.get(f"/api/operations/{bid}").json["external"]
        self.assertEqual((x["status"], [b["id"] for b in x["found"]], x["error"]), ("booked", [501, 502], None))
        for n, name in ((601, f"Lab S{bid + 1}"), (602, "By hand")):  # another slot's booking; one made by hand
            self.fake.bookings.append({"id": n, "res_name": "Field 9", "start": f"{DAY}T08:30", "finish": f"{DAY}T10:30",
                                       "schedule_id": 4242, "full_name": name})
        supersaas_booking.sync_supersaas(self.con, booking_id=bid, force=True)
        x = self.client.get(f"/api/operations/{bid}").json["external"]
        self.assertEqual([b["id"] for b in x["found"]], [501, 502, 602])
        self.fake.bookings = self.fake.bookings[:2]
        supersaas_booking.sync_supersaas(self.con, booking_id=bid, force=True)
        supersaas_booking.supersaas_round(self.con)  # nothing more to book
        self.assertEqual(len(self.fake.booked), 2)
        self.assertEqual(self.client.delete(f"/api/operations/{bid}").status_code, 200)
        supersaas_booking.supersaas_round(self.con)
        self.assertEqual(sorted(self.fake.cancelled), [501, 502])
        self.assertFalse(self.con.execute("SELECT 1 FROM supersaas_cancels").fetchone())
        log = self.client.get("/api/admin/location-bookings").json
        self.assertEqual([(e["action"], e["slot"]) for e in reversed(log["entries"])],
                         [("requested", bid), ("booked", bid), ("cancelled", bid), ("cancelled", bid)])
        booked = log["entries"][2]
        self.assertEqual((booked["refs"], booked["slot_exists"]), ("no. 501, 502", False))
        self.assertIn("Field 8 08:30–12:30", booked["blocks"])
        self.assertEqual([e["action"] for e in self.client.get("/api/admin/location-bookings?action=booked").json["entries"]], ["booked"])
        self.sign_in(2)
        self.assertEqual(self.client.get("/api/admin/location-bookings").status_code, 403)

    def test_taken_block_mails_bookers_and_retries(self):
        self.fake.taken.add(("Field 8", f"{DAY}T10:30"))
        bid = self.plan([("08:30", "10:30"), ("10:30", "12:30")]).json["id"]
        supersaas_booking.supersaas_round(self.con)
        x = self.client.get(f"/api/operations/{bid}").json["external"]
        self.assertEqual((x["status"], x["error"]), ("requested", "Field 8 10:30–12:30 was taken"))
        self.assertTrue(x["can_retry"])
        mails = self.con.execute("SELECT subject FROM mail_outbox WHERE kind='external_booking'").fetchall()
        self.assertTrue(mails and mails[0][0].startswith("Not booked"))
        supersaas_booking.supersaas_round(self.con)  # tried once per change
        self.assertEqual(len(self.fake.booked), 1)
        self.fake.taken.clear()
        self.assertEqual(self.client.post(f"/api/operations/{bid}/supersaas/retry").status_code, 200)
        supersaas_booking.supersaas_round(self.con)
        self.assertEqual(self.client.get(f"/api/operations/{bid}").json["external"]["status"], "booked")

    def test_blocks_outside_the_plan_are_kept(self):
        later = (datetime.date.fromisoformat(DAY) + datetime.timedelta(days=1)).isoformat()
        r = self.client.post("/api/operations", json={
            "place_id": 1, "start": f"{DAY}T08:30", "end": f"{DAY}T10:30", "projects": [1],
            "supersaas_blocks": [{"field": "Field 8", "start": f"{later}T10:30", "end": f"{later}T12:30"}]})
        self.assertEqual(r.status_code, 400)  # another day
        r = self.plan([("10:30", "12:30")], start=f"{DAY}T09:00", end=f"{DAY}T11:00")
        self.assertEqual(r.status_code, 201, r.json)
        supersaas_booking.supersaas_round(self.con)
        x = self.client.get(f"/api/operations/{r.json['id']}").json["external"]
        self.assertEqual((x["status"], [b["start"][11:] for b in x["found"]]), ("booked", ["10:30"]))

    def test_longer_or_moved_slot_keeps_its_blocks(self):
        bid = self.plan([("08:30", "10:30")], start=f"{DAY}T08:00", end=f"{DAY}T10:30").json["id"]
        supersaas_booking.supersaas_round(self.con)
        blocks = lambda: [(b["start"][11:], b["end"][11:]) for b in self.client.get(f"/api/operations/{bid}").json["external"]["blocks"]]  # noqa: E731
        r = self.client.put(f"/api/operations/{bid}", json={"start": f"{DAY}T08:00", "end": f"{DAY}T12:00"})  # longer
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(blocks(), [("08:30", "10:30")])
        supersaas_booking.supersaas_round(self.con)
        self.assertEqual((len(self.fake.booked), self.fake.cancelled), (1, []))
        self.client.put(f"/api/operations/{bid}", json={"start": f"{DAY}T10:00", "end": f"{DAY}T14:00"})  # two hours later
        self.assertEqual(blocks(), [("10:30", "12:30")])
        supersaas_booking.supersaas_round(self.con)
        self.assertEqual(self.fake.cancelled, [501])

    def test_change_time_with_other_blocks(self):
        bid = self.plan([("08:30", "10:30")]).json["id"]
        supersaas_booking.supersaas_round(self.con)
        r = self.client.put(f"/api/operations/{bid}", json={"start": f"{DAY}T08:30", "end": f"{DAY}T14:30", "supersaas_blocks": [
            {"field": "Field 8", "start": f"{DAY}T{a}", "end": f"{DAY}T{b}"} for a, b in (("10:30", "12:30"),)]})
        self.assertEqual(r.status_code, 200, r.json)
        supersaas_booking.supersaas_round(self.con)
        self.assertEqual(([b[1] for b in self.fake.booked], self.fake.cancelled), ([f"{DAY}T08:30", f"{DAY}T10:30"], [501]))
        x = self.client.get(f"/api/operations/{bid}").json["external"]
        self.assertEqual((x["status"], [b["start"][11:] for b in x["found"]]), ("booked", ["10:30"]))

    def test_unplanned_flight_shows_its_booking(self):
        self.fake.bookings.append({"id": 777, "res_name": "Field 9", "start": f"{DAY}T08:30", "finish": f"{DAY}T10:30",
                                   "schedule_id": 4242, "status_message": "Paid"})
        place = {"id": 1, "booking": {"provider": "Example site"}}
        ts = datetime.datetime.strptime(f"{DAY}T09:15", "%Y-%m-%dT%H:%M").replace(tzinfo=operations.zone()).timestamp()
        entry = {"takeoff_utc": datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
        b = supersaas_booking.supersaas_booking(self.con, place, entry)
        self.assertEqual((b["field"], b["start"][11:], b["end"][11:], b["ids"]), ("Field 9", "08:30", "10:30", [777]))
        entry["takeoff_utc"] = entry["takeoff_utc"][:11] + "22:30:00Z"  # in the evening: nothing booked
        self.assertIsNone(supersaas_booking.supersaas_booking(self.con, place, entry))


class ParseTests(unittest.TestCase):
    def test_stale_free_blocks_are_shown_while_asked_again(self):
        cfg = dict(account="A", schedule_id=1, login="x", checksum=CHECKSUM, block_minutes=120)
        answers = iter([{"slots": [{"id": 1, "name": "F", "start": f"{DAY}T08:30", "finish": f"{DAY}T10:30"}]}, {"slots": []}])
        supersaas._cache.clear()
        with patch.object(supersaas, "_get", lambda path, params: next(answers)), \
                patch.object(supersaas.threading, "Thread", lambda target, args, daemon: type("T", (), {"start": lambda self: target(*args)})()):
            self.assertEqual(len(supersaas.free(cfg, DAY)), 1)
            key = next(iter(supersaas._cache))
            supersaas._cache[key] = (supersaas.time.monotonic() - 1, supersaas._cache[key][1])  # expired
            self.assertEqual(len(supersaas.free(cfg, DAY, stale=True)), 1)  # the old answer at once ...
            self.assertEqual(supersaas.free(cfg, DAY), [])  # ... and the new one asked meanwhile

    def test_booking_name(self):
        self.assertEqual(supersaas.booking_name("MAVLab {reference}", 123), "MAVLab S123")
        self.assertEqual(supersaas.booking_name("{reference} {booker}", 7, "A. Pilot"), "S7 A. Pilot")
        self.assertEqual(supersaas.booking_name("Lab", 7), "Lab")
        long = supersaas.booking_name("X" * 50 + " {reference} " + "Y" * 50, 1234567)
        self.assertEqual((len(long), long.count("S1234567")), (50, 1))
        self.assertEqual(supersaas.brief({"full_name": long})["ref"], 1234567)
        self.assertIsNone(supersaas.brief({"full_name": "Lab"})["ref"])
        states = [supersaas.state_of(b) for b in (
            {"status": 4}, {"status": 10}, {"status": 100}, {"status": 102}, {"status_message": "Wacht op betalingsautorisatie"},
            {"status_message": "Goedgekeurd"}, {"status_message": "Betaling ontvangen door de beheerder"}, {})]
        self.assertEqual(states, ["waiting", "waiting", "approved", "paid", "waiting", "approved", "paid", None])

    def test_schedule_id_is_read_logged_in(self):
        cfg = supersaas.settings_of({**{c: None for c in supersaas.COLUMNS.values()}, "id": 1, "supersaas_account": "A",
                                     "supersaas_schedule": "S", "supersaas_login": "x", "supersaas_checksum": CHECKSUM})
        pages = {True: "var auth_write=true; rp_id=4242;", False: "<html>no number</html>"}
        for logged_in, expected in ((True, 4242), (False, None)):
            with patch.object(supersaas.Session, "_open", lambda self, url, data=None, read=False: pages[logged_in]):
                if expected:
                    self.assertEqual(supersaas.schedule_id(cfg), expected)
                else:
                    with self.assertRaisesRegex(supersaas.SuperSaasError, "Schedule no."):
                        supersaas.schedule_id(cfg)

    def test_fields_and_form(self):
        fields = supersaas.parse_fields("Testveld 8: 80-100 m ★ Taxitrack\nTestveld 1: rarely\nTestveld 5")
        self.assertEqual(fields[0], dict(name="Testveld 8", min_m=80, max_m=100, use="usual", note="Taxitrack"))
        self.assertEqual([f["use"] for f in fields], ["usual", "rarely", "sometimes"])
        self.assertEqual(supersaas.parse_fields(supersaas.fields_text(fields)), fields)
        self.assertEqual(supersaas.key("Testveld8"), supersaas.key("Testveld 08"))
        with self.assertRaises(ValueError):
            supersaas.parse_fields("Field 8:\nField 08:")
        form = supersaas.parse_questions("1 | Pilot known | Ja = Yes\n5 | Flights | 10")
        self.assertEqual(supersaas.parse_questions(supersaas.questions_text(form)), form)
        self.assertEqual(supersaas.form_time("2026-12-21T08:30"), "21/12/2026  8:30")


class WidenCheckTests(unittest.TestCase):
    def test_older_database_allows_supersaas(self):
        import sqlite3
        import tempfile
        from core import db
        path = os.path.join(tempfile.mkdtemp(), "old.db")
        con = sqlite3.connect(path)
        con.executescript(db.SCHEMA)  # as a database from before SuperSaaS: the old checks
        con.executescript(schema.TABLES)
        db.widen_check(con, "places", "'none','mail','supersaas'", "'none','mail'")
        db.widen_check(con, "operation_slots", "IN ('mail','supersaas')", "IN ('mail')")
        con.execute("INSERT INTO places(id, name, shape) VALUES (1, 'P', '{}')")
        con.commit()
        with self.assertRaises(sqlite3.IntegrityError):
            con.execute("UPDATE places SET booking_mode='supersaas'")
        con.close()
        for _ in range(2):  # and again: nothing left to do
            db.init(path)
            con = db.connect(path)
            schema.upgrade(con)
            self.assertNotIn("IN ('mail'))", con.execute(
                "SELECT sql FROM sqlite_master WHERE name='operation_slots'").fetchone()[0])
            con.execute("UPDATE places SET booking_mode='supersaas'")
            with self.assertRaises(sqlite3.IntegrityError):
                con.execute("UPDATE places SET booking_mode='other'")
            con.rollback()
            self.assertEqual(con.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            con.close()
            db._local.con = None
