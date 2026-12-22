import json
import unittest

from logbook import flight_plots
from . import test_message_series
from .test_message_series import PARSER, np


@unittest.skipUnless(np is not None and PARSER.exists(), "needs h5py and a built cpp parser")
class FlightPlotTests(test_message_series.LogTests):
    """Flight 10: project 1, aircraft 1, uploaded by user 2. User 5 manages project 1, user 4 is in no project."""

    def setUp(self):
        super().setUp()
        self.con.execute("UPDATE project_members SET role='manager' WHERE user_id=5")
        self.con.commit()
        self.sign_in(5)

    def add(self, series, **fields):
        body = dict(name="Plot", series=series, project_id=1, drone_id=None, is_default=False, members_only=False)
        return self.client.post("/api/flights/10/plots", json={**body, **fields})

    def names(self, flight_id=10):
        return [p["name"] for p in self.client.get(f"/api/flights/{flight_id}/plots").json["plots"]]

    def as_outside_uploader(self):
        self.con.execute("INSERT INTO log_uploaders(log_id, user_id, uploaded_at) VALUES (1, 4, 'now')")
        self.con.commit()
        self.sign_in(4)

    def test_saved_for_the_project_or_the_aircraft_in_it(self):
        self.assertEqual(self.add(["height", "plot:motor_rpm"], name=" Motors  now ", is_default=True).status_code, 201)
        self.assertEqual(self.add(["msg:ESC.amps"], name="Amps", drone_id=1).status_code, 201)
        plots = self.client.get("/api/flights/10/plots").json["plots"]
        self.assertEqual([(p["name"], p["series"], p["is_default"], p["can_edit"]) for p in plots],
                         [("Motors now", ["height", "plot:motor_rpm"], True, True), ("Amps", ["msg:ESC.amps"], False, True)])
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (2,'Other','U2','now')")
        self.con.execute("UPDATE aircraft SET drone_id=2 WHERE id=1")
        self.assertEqual(self.names(), ["Motors now"])
        self.con.execute("UPDATE flights SET project_id=2 WHERE id=10")
        self.assertEqual(self.names(), [])

    def test_only_managers_and_who_may_edit_the_aircraft(self):
        self.assertEqual(self.add(["height"], project_id=None, drone_id=1).status_code, 403)
        self.add(["height"])
        self.sign_in(2)  # full, not manager
        found = self.client.get("/api/flights/10/plots").json
        self.assertEqual((found["targets"], [p["can_edit"] for p in found["plots"]]), ([], [False]))
        self.assertEqual(self.add(["height"]).status_code, 403)
        self.assertEqual(self.client.put("/api/flight-plots/1", json=dict(name="X")).status_code, 404)
        self.assertEqual(self.client.delete("/api/flight-plots/1").status_code, 404)
        self.con.execute("UPDATE drones SET manager_id=2")
        self.con.commit()
        self.assertEqual(self.add(["height"], project_id=None, drone_id=1).status_code, 201)
        self.sign_in(4)  # does not see the flight
        self.assertEqual(self.client.get("/api/flights/10/plots").status_code, 404)

    def test_change_and_delete(self):
        self.add(["height"])
        self.assertEqual(self.client.put("/api/flight-plots/1", json=dict(name="New", is_default=True)).status_code, 200)
        self.assertEqual(self.names(), ["New"])
        self.assertEqual(self.client.delete("/api/flight-plots/1").status_code, 200)
        self.assertEqual(self.names(), [])

    def test_wrong_input(self):
        for fields in (dict(name=" "), dict(name="x" * 61), dict(name=5), dict(series=[]), dict(series=["a;b"]),
                       dict(series=['"><b>']), dict(series="height"), dict(is_default=1)):
            self.assertEqual(self.add(**{"series": ["height"], **fields}).status_code, 400, fields)
        self.sign_in(1)
        self.assertEqual(self.add(["height"], project_id=None, drone_id=1, members_only=True).status_code, 400)
        self.assertEqual(self.client.post("/api/flights/10/plots", json=[1]).status_code, 400)

    def test_members_only_hides_the_plot_and_its_values_from_others(self):
        self.add(["msg:GPS_INT.alt", "plot:motor_rpm"], members_only=True)
        self.assertIn("GPS_INT", [m["name"] for m in self.ready("/api/flights/10/messages")["messages"]])
        self.assertIn("rpm", self.ready("/api/flights/10/messages/ESC")["groups"][0]["fields"])
        self.as_outside_uploader()
        self.assertEqual(self.names(), [])
        found = self.ready("/api/flights/10/messages")
        fields = {m["name"]: [f["name"] for f in m["fields"]] for m in found["messages"]}
        self.assertEqual((fields["ESC"], fields["GPS_INT"]), (["amps", "bat_volts"], ["values"]))
        self.assertNotIn("motor_rpm", [p["key"] for p in found["plots"]])
        self.assertEqual(sorted(self.ready("/api/flights/10/messages/ESC")["groups"][0]["fields"]), ["amps", "bat_volts"])
        self.assertNotIn("alt", self.ready("/api/flights/10/messages/GPS_INT")["groups"][0]["fields"])

    def test_a_message_with_only_hidden_fields_is_not_there(self):
        self.add(["msg:SERVO_TELEMETRY.position"], members_only=True)
        self.as_outside_uploader()
        self.ready("/api/flights/10/messages")
        self.assertEqual(self.client.get("/api/flights/10/messages/SERVO_TELEMETRY").status_code, 404)

    def test_default_plots_are_read_ahead(self):
        flight_plots.prepare(self.con, 1)
        self.reader.ahead_pool.submit(lambda: None).result()
        self.assertIsNone(self.reader.stored("sha"))  # nothing to read ahead
        self.add(["msg:GPS_INT.alt"], is_default=True)
        flight_plots.prepare(self.con, 2)  # not a Paparazzi log
        flight_plots.prepare(self.con, 1)
        self.reader.ahead_pool.submit(lambda: None).result()
        self.assertIsNotNone(self.reader.stored("sha", "GPS_INT"))
        self.assertIsNotNone(self.reader.stored("sha", "ESC"))
        self.assertEqual(self.client.get("/api/flights/10/messages/GPS_INT").status_code, 200)

    def test_gone_with_the_project_and_the_aircraft(self):
        self.add(["height"])
        self.con.execute("INSERT INTO flight_plots(drone_id,name,series,created_at) VALUES (1,'A',?,'now')",
                         (json.dumps(["height"]),))
        self.con.execute("DELETE FROM projects WHERE id=1")
        self.assertEqual([r["name"] for r in self.con.execute("SELECT name FROM flight_plots")], ["A"])


if __name__ == "__main__":
    unittest.main()
