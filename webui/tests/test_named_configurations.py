from fleet import configuration
from .test_technical_log import TechnicalLogCase

APP = "/api/drones/1"


class NamedConfigurationTests(TechnicalLogCase):
    def setUp(self):
        super().setUp()
        self.add_flight(1, "2026-10-01")
        self.add_flight(2, "2026-10-02")
        self.add_flight(3, "2026-10-03")

    def add_configuration(self, name="B", parts=(("Battery", "4x"), ("Mass", "22.6 kg")), **fields):
        body = dict(name=name, parts=[dict(part=part, value=value) for part, value in parts], **fields)
        return self.client.post(f"{APP}/configurations", json=body)

    def set_on(self, flight_ids, configuration_id, parts=()):
        body = dict(flight_ids=flight_ids, configuration_id=configuration_id,
                    parts=[dict(part=part, value=value) for part, value in parts])
        return self.client.put(f"{APP}/flight-configurations", json=body)

    def tab(self):
        return self.client.get(f"{APP}/configuration").json

    def hardware_of(self, flight_id):
        flown = configuration.of_flight(self.con, dict(drone_id=1, takeoff_utc=f"2026-10-0{flight_id}T10:00:10Z",
                                                       sources=[dict(flight_id=flight_id)]))
        return {item["part"]: item["value"] for item in flown["hardware"]}

    def test_totals_and_the_values_of_a_configuration_go_before_the_parts_by_date(self):
        self.client.post(f"{APP}/parts", json=dict(part="Battery", value="2x", fitted_on="2026-09-01"))
        number = self.add_configuration(description="Four batteries").json["id"]
        self.assertEqual(self.set_on([2, 3], number).status_code, 200)
        self.assertEqual(self.set_on([3], number, [("mass", "24 kg")]).status_code, 200)
        self.assertEqual([(row["id"], row["flights"], row["duration_s"]) for row in self.tab()["configurations"]],
                         [(number, 2, 1200), (None, 1, 600)])
        parts = {part["part"]: part for part in self.tab()["hardware"]}
        self.assertEqual(parts["Battery"]["history"][0]["flights"], 1)
        self.assertEqual(parts["Battery"]["by_configuration"], [dict(value="4x", flights=2, duration_s=1200)])
        self.assertEqual({row["value"]: row["flights"] for row in next(
            part for name, part in parts.items() if name.casefold() == "mass")["by_configuration"]},
            {"22.6 kg": 1, "24 kg": 1})
        self.assertEqual(self.hardware_of(1), {"Battery": "2x"})
        self.assertEqual(self.hardware_of(3), {"Battery": "4x", "mass": "24 kg"})
        self.set_on([2], None)
        self.assertEqual(self.hardware_of(2), {"Battery": "2x"})

    def test_a_value_as_fitted_by_date_counts_in_the_history(self):
        self.client.post(f"{APP}/parts", json=dict(part="Battery", value="4X", fitted_on="2026-09-01"))
        self.set_on([1], self.add_configuration().json["id"])
        battery = next(part for part in self.tab()["hardware"] if part["part"] == "Battery")
        self.assertEqual((battery["history"][0]["flights"], battery["by_configuration"]), (3, []))

    def test_names_and_lines_are_checked(self):
        number = self.add_configuration().json["id"]
        self.assertEqual(self.add_configuration("b").status_code, 409)
        self.assertEqual(self.add_configuration("B: x").status_code, 400)
        self.assertEqual(self.add_configuration("C", [("Mass", "")]).status_code, 400)
        self.assertEqual(self.add_configuration("C", [("Mass", "1"), ("mass", "2")]).status_code, 400)
        changed = self.client.put(f"/api/drone-configurations/{number}", json=dict(name="b", parts=[]))
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(self.tab()["configurations"][0]["name"], "b")

    def test_one_that_flights_have_is_not_deleted(self):
        number = self.add_configuration().json["id"]
        self.set_on([1], number)
        self.assertEqual(self.client.delete(f"/api/drone-configurations/{number}").status_code, 409)
        self.set_on([1], None)
        self.assertEqual(self.client.delete(f"/api/drone-configurations/{number}").status_code, 200)

    def test_rename_part_also_in_configurations(self):
        self.set_on([1], self.add_configuration().json["id"], [("Mass", "23 kg")])
        self.assertEqual(self.client.put(f"{APP}/parts", json=dict(part="Mass", name="Battery")).status_code, 409)
        self.assertEqual(self.client.put(f"{APP}/parts", json=dict(part="mass", name="Weight")).status_code, 200)
        self.assertEqual(self.hardware_of(1), {"Battery": "4x", "Weight": "23 kg"})

    def test_who_may_set_one_and_only_on_flights_of_the_aircraft(self):
        number = self.add_configuration().json["id"]
        self.assertEqual(self.set_on([99], number).status_code, 404)
        self.assertEqual(self.set_on([1], 99).status_code, 400)
        self.assertEqual(self.set_on([1], None, [("Mass", "1")]).status_code, 400)
        self.sign_in(3)  # view only
        self.assertEqual(self.add_configuration("C").status_code, 403)
        self.assertEqual(self.set_on([1], number).status_code, 403)
        flights = self.client.get(f"{APP}/flight-configurations").json["flights"]
        self.assertFalse(any(flight["can_edit"] for flight in flights))

    def test_a_reparse_keeps_it(self):
        self.set_on([1], self.add_configuration().json["id"], [("Mass", "23 kg")])
        kept = self.ns["snapshot_flight_edits"](self.con, 1)
        self.con.execute("UPDATE flights SET configuration_id=NULL, configuration_parts=NULL")
        self.ns["assign_log_flights"](self.con, 1, kept)
        self.con.commit()
        self.assertEqual(self.hardware_of(1), {"Battery": "4x", "Mass": "23 kg"})
