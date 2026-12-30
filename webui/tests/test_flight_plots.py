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
        body = dict(name="Plot", series=series, project_id=1, drone_id=None, is_default=False)
        return self.client.post("/api/flights/10/plots", json={**body, **fields})

    def names(self, flight_id=10):
        return [p["name"] for p in self.client.get(f"/api/flights/{flight_id}/plots").json["plots"]]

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
        self.con.commit()
        self.assertEqual(self.client.get("/api/flights/10/plots").status_code, 404)  # no longer of their project
        self.sign_in(1)
        self.assertEqual(self.names(), [])

    def test_project_managers_save_for_an_aircraft_that_is_in_their_project_now(self):
        self.assertEqual(self.add(["height"], project_id=None, drone_id=1).status_code, 201)
        self.con.execute("UPDATE drones SET default_project_id=2")
        self.con.commit()
        self.assertEqual(self.add(["height"], project_id=None, drone_id=1).status_code, 403)

    def set_role(self, user_id, role):
        self.con.execute("UPDATE project_members SET role=? WHERE user_id=? AND project_id=1", (role, user_id))
        self.con.commit()

    def test_members_who_may_edit_save_for_the_project(self):
        for role in ("edit", "full"):
            self.set_role(2, role)
            self.sign_in(2)
            self.assertEqual(self.add(["height"], is_default=True).status_code, 201, role)
            self.assertEqual(self.add_set(["gs"], is_default=True).status_code, 201, role)
            plot = self.client.get("/api/flights/10/plots").json["plots"][0]
            self.assertTrue(plot["can_edit"], role)
            self.assertEqual(self.client.put(f"/api/flight-plots/{plot['id']}", json=dict(name="X")).status_code, 200)
            self.assertEqual(self.client.delete(f"/api/flight-plots/{plot['id']}").status_code, 200)
        self.assertEqual(self.add(["height"], project_id=2).status_code, 403)  # not their project

    def test_not_who_only_sees_or_adds_and_who_may_edit_the_aircraft(self):
        self.add(["height"])
        self.set_role(2, "view")
        self.sign_in(2)
        self.assertEqual(self.add(["height"]).status_code, 403)
        self.set_role(2, "add")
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
        series = lambda: self.client.get("/api/flights/10/plots").json["plots"][0]["series"]  # noqa: E731
        self.assertEqual(series(), ["height"])
        self.assertEqual(self.client.put("/api/flight-plots/1", json=dict(name="New", series=[])).status_code, 400)
        self.client.put("/api/flight-plots/1", json=dict(name="New", series=["gs=Speed", "height"]))
        self.assertEqual(series(), ["gs=Speed", "height"])
        self.assertEqual(self.client.delete("/api/flight-plots/1").status_code, 200)
        self.assertEqual(self.names(), [])

    def test_names_of_series(self):
        self.add(["msg:ESC.amps=Motor current", "gs", "msg:ESC.amps", "gs=Speed"])
        plot = self.client.get("/api/flights/10/plots").json["plots"][0]
        self.assertEqual(plot["series"], ["msg:ESC.amps=Motor current", "gs"])  # each once
        self.assertEqual(flight_plots.messages_of(plot["series"]), {"ESC"})
        self.assertEqual(flight_plots.messages_of(["msg:ESC.amps~low5-only=Current"]), {"ESC", "ESC.npz"})

    def test_wrong_input(self):
        for fields in (dict(series=["gs=" + "x" * 160]), dict(series=["gs=<b>"]), dict(name=" "),
                       dict(name="x" * 61), dict(name=5), dict(series=[]), dict(series=["a;b"]),
                       dict(series=['"><b>']), dict(series="height"), dict(is_default=1)):
            self.assertEqual(self.add(**{"series": ["height"], **fields}).status_code, 400, fields)
        self.assertEqual(self.client.post("/api/flights/10/plots", json=[1]).status_code, 400)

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

    def add_set(self, *charts, **fields):
        body = dict(name="Set", charts=[dict(name="", series=series) for series in charts], project_id=1, drone_id=None,
                    is_default=False)
        return self.client.post("/api/flights/10/plot-sets", json={**body, **fields})

    def sets(self):
        found = self.client.get("/api/flights/10/plots").json
        return [s["name"] for s in found["sets"]], found["default_set"]

    def test_set_saved_changed_and_deleted(self):
        charts = [dict(name=" Speed ", series=["height", "gs"]), dict(series=["xy", "gs", "msg:ESC.amps"])]
        self.assertEqual(self.add_set(charts=charts).status_code, 201)
        found = self.client.get("/api/flights/10/plots").json
        saved = [dict(name="Speed", series=["height", "gs"]), dict(name="", series=["xy", "gs", "msg:ESC.amps"])]
        self.assertEqual((found["sets"][0]["charts"], found["default_set"], found["plots"]), (saved, None, []))
        self.assertEqual(self.client.put("/api/flight-plot-sets/1", json=dict(name="New", is_default=True)).status_code, 200)
        self.assertEqual(self.sets(), (["New"], 1))
        self.assertEqual(self.client.get("/api/flights/10/plots").json["sets"][0]["charts"], saved)
        self.client.put("/api/flight-plot-sets/1", json=dict(name="New", charts=[dict(series=["gs"])]))
        self.assertEqual(self.client.get("/api/flights/10/plots").json["sets"][0]["charts"], [dict(name="", series=["gs"])])
        self.assertEqual(self.client.delete("/api/flight-plot-sets/1").status_code, 200)
        self.assertEqual(self.sets(), ([], None))

    def test_one_default_set_and_the_most_specific_opens(self):
        self.con.execute("UPDATE drones SET manager_id=5")
        self.con.commit()
        self.add_set(["gs"], name="Aircraft", project_id=None, drone_id=1, is_default=True)
        self.assertEqual(self.sets()[1], 1)
        self.add_set(["gs"], name="Project", is_default=True)
        self.assertEqual(self.sets()[1], 2)
        self.add_set(["gs"], name="Both", drone_id=1, is_default=True)
        self.assertEqual(self.sets()[1], 3)
        self.add_set(["gs"], name="Not default")
        self.add_set(["gs"], name="Project again", is_default=True)
        defaults = [r["name"] for r in self.con.execute("SELECT name FROM flight_plot_sets WHERE is_default ORDER BY id")]
        self.assertEqual(defaults, ["Aircraft", "Both", "Project again"])
        self.client.put("/api/flight-plot-sets/2", json=dict(name="Project", is_default=True))
        defaults = [r["name"] for r in self.con.execute("SELECT name FROM flight_plot_sets WHERE is_default ORDER BY id")]
        self.assertEqual(defaults, ["Aircraft", "Project", "Both"])

    def test_sets_only_from_who_may_edit_and_with_good_input(self):
        for charts in ([], [["gs"]] * 9, [[]], [["a;b"]]):
            self.assertEqual(self.add_set(*charts).status_code, 400, charts)
        for charts in ("gs", ["gs"], [dict(name=5, series=["gs"])], [dict(name="x" * 61, series=["gs"])]):
            self.assertEqual(self.add_set(charts=charts).status_code, 400, charts)
        self.assertEqual(self.add_set(["gs"], project_id=[1]).status_code, 403)
        self.add_set(["gs"])
        self.assertEqual(self.client.put("/api/flight-plot-sets/1", json=dict(name="X", charts=[])).status_code, 400)
        self.set_role(2, "add")
        self.sign_in(2)
        self.assertEqual(self.add_set(["gs"]).status_code, 403)
        self.assertEqual(self.client.put("/api/flight-plot-sets/1", json=dict(name="X")).status_code, 404)
        self.assertEqual(self.client.delete("/api/flight-plot-sets/1").status_code, 404)
        self.assertEqual(self.sets()[0], ["Set"])

    def test_default_set_is_read_ahead(self):
        self.add_set(["height"], ["msg:GPS_INT.alt"], is_default=True)
        flight_plots.prepare(self.con, 1)
        self.reader.ahead_pool.submit(lambda: None).result()
        self.assertIsNotNone(self.reader.stored("sha", "GPS_INT"))

    def test_gone_with_the_project_and_the_aircraft(self):
        self.add(["height"])
        self.con.execute("INSERT INTO flight_plots(drone_id,name,series,created_at) VALUES (1,'A',?,'now')",
                         (json.dumps(["height"]),))
        self.con.execute("DELETE FROM projects WHERE id=1")
        self.assertEqual([r["name"] for r in self.con.execute("SELECT name FROM flight_plots")], ["A"])


if __name__ == "__main__":
    unittest.main()
