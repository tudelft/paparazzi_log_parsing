import json

from fleet import configuration
from logbook import mav_parse
from .test_technical_log import TechnicalLogCase

APP = "/api/drones/1"


class NamedConfigurationCase(TechnicalLogCase):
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


class NamedConfigurationTests(NamedConfigurationCase):
    def test_totals_and_the_values_of_a_configuration_go_before_the_parts_by_date(self):
        self.client.post(f"{APP}/parts", json=dict(part="Battery", value="2x", fitted_on="2026-09-01"))
        number = self.add_configuration(description="Four batteries").json["id"]
        self.assertEqual(self.set_on([2, 3], number).status_code, 200)
        self.assertEqual(self.set_on([3], number, [("mass", "24 kg")]).status_code, 200)
        self.assertEqual([(row["id"], row["flights"], row["duration_s"]) for row in self.tab()["configurations"]],
                         [(number, 2, 1200), (None, 1, 600)])
        parts = {part["part"]: part for part in self.tab()["hardware"]}
        self.assertEqual(parts["Battery"]["history"][0]["flights"], 1)
        self.assertEqual(parts["Battery"]["by_configuration"],
                         [dict(value="4x", amount=1, arrangement="", flights=2, duration_s=1200)])
        self.assertEqual({row["value"]: row["flights"] for row in next(
            part for name, part in parts.items() if name.casefold() == "mass")["by_configuration"]},
            {"22.6 kg": 1, "24 kg": 1})
        self.assertEqual(self.hardware_of(1), {"Battery": "2x"})
        self.assertEqual(self.hardware_of(3), {"Battery": "4x", "mass": "24 kg"})
        self.set_on([2], None)
        self.assertEqual(self.hardware_of(2), {"Battery": "2x"})

    def test_a_flight_is_compared_with_the_last_one_before_it(self):
        self.client.post(f"{APP}/parts", json=dict(part="Battery", value="2x", fitted_on="2026-09-01"))
        self.client.post(f"{APP}/parts", json=dict(part="Servo", value="A", fitted_on="2026-09-01"))
        self.set_on([2], self.add_configuration().json["id"])

        def flown(flight_id):
            found = self.client.get(f"/api/flights/{flight_id}/detail").json["configuration"]
            lines = {line["part"]: (line["value"], (line.get("last") or {}).get("value"), line.get("changed"))
                     for line in found["hardware"]}
            return found.get("last_flight"), lines

        self.assertIsNone(flown(1)[0])
        last_flight, lines = flown(2)
        self.assertEqual(last_flight["flight_id"], 1)
        self.assertEqual(lines, {"Battery": ("4x", "2x", True), "Servo": ("A", "A", False),
                                 "Mass": ("22.6 kg", None, True)})
        last_flight, lines = flown(3)
        self.assertEqual(last_flight["flight_id"], 2)
        self.assertEqual(lines["Mass"], (None, "22.6 kg", True))

    def test_a_value_as_fitted_by_date_counts_in_the_history(self):
        self.client.post(f"{APP}/parts", json=dict(part="Battery", value="4X", fitted_on="2026-09-01"))
        self.set_on([1], self.add_configuration().json["id"])
        battery = next(part for part in self.tab()["hardware"] if part["part"] == "Battery")
        self.assertEqual((battery["history"][0]["flights"], battery["by_configuration"]), (3, []))

    def test_the_amount_of_a_line_counts(self):
        self.client.post(f"{APP}/parts", json=dict(part="Battery", value="6S", amount=2, fitted_on="2026-09-01"))
        lines = [dict(part="Battery", value="6S", amount=4), dict(part="Mass", value="23 kg", amount=1)]
        added = self.client.post(f"{APP}/configurations", json=dict(name="B", parts=lines))
        self.assertEqual(self.tab()["configurations"][0]["parts"], [lines[0], dict(part="Mass", value="23 kg")])
        self.set_on([1], added.json["id"])
        battery = next(part for part in self.tab()["hardware"] if part["part"] == "Battery")
        self.assertEqual([(row["value"], row["amount"], row["flights"]) for row in battery["by_configuration"]],
                         [("6S", 4, 1)])
        lines[0]["amount"] = 2  # as fitted by date
        self.client.put(f"/api/drone-configurations/{added.json['id']}", json=dict(name="B", parts=lines))
        battery = next(part for part in self.tab()["hardware"] if part["part"] == "Battery")
        self.assertEqual((battery["history"][0]["flights"], battery["by_configuration"]), (3, []))
        lines[0]["amount"] = 0
        wrong = self.client.post(f"{APP}/configurations", json=dict(name="C", parts=lines))
        self.assertEqual(wrong.status_code, 400)

    def test_the_arrangement_of_a_line_counts(self):
        fitted = dict(part="Battery", value="6S", amount=4, arrangement="12S2P")
        self.client.post(f"{APP}/parts", json=dict(fitted, fitted_on="2026-09-01"))
        lines = [dict(fitted, arrangement="6S4P"), dict(part="Mass", value="23 kg", arrangement="")]
        added = self.client.post(f"{APP}/configurations", json=dict(name="B", parts=lines)).json["id"]
        self.assertEqual(self.tab()["configurations"][0]["parts"], [lines[0], dict(part="Mass", value="23 kg")])
        self.set_on([1], added)
        battery = next(part for part in self.tab()["hardware"] if part["part"] == "Battery")
        self.assertEqual([(row["arrangement"], row["flights"]) for row in battery["by_configuration"]], [("6S4P", 1)])
        self.client.put(f"/api/drone-configurations/{added}", json=dict(name="B", parts=[fitted]))  # as fitted by date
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


class ChecklistConfigurationTests(NamedConfigurationCase):
    """The configuration of a flight from "[PFC] configuration: ..." in its log; every takeoff is at 10 s."""

    def answer(self, flight_id, *answers, item="configuration"):
        checks = [dict(time_s=time_s, text=f"{item}: {value}") for time_s, value in answers]
        self.con.execute("UPDATE aircraft SET preflight_checks=? WHERE id=?", (json.dumps(checks), flight_id))
        self.con.commit()

    def rows(self):
        return [(row["id"] or row.get("unknown"), row["flights"]) for row in self.tab()["configurations"]]

    def flight(self, flight_id):
        flights = self.client.get(f"{APP}/flight-configurations").json["flights"]
        found = next(flight for flight in flights if flight["flight_id"] == flight_id)
        return found["configuration_id"], found["source"], found["unknown"]

    def test_the_last_answer_before_the_takeoff_counts(self):
        a, b = self.add_configuration("A", []).json["id"], self.add_configuration("Big  one").json["id"]
        self.answer(1, (1, "A: Two"), (9, " big ONE : other text"), (11, "A: Two"))
        self.answer(2, (11, "A: Two"))
        self.answer(3, (1, "A"), (2, ""))
        self.assertEqual([self.flight(number) for number in (1, 2, 3)],
                         [(b, "checklist", None), (None, None, None), (a, "checklist", None)])
        self.assertEqual(self.rows(), [(a, 1), (b, 1), (None, 1)])
        self.assertEqual(self.hardware_of(1), {"Battery": "4x", "Mass": "22.6 kg"})

    def test_each_flight_of_a_log_has_the_answer_before_its_own_takeoff(self):
        a, b = self.add_configuration("A").json["id"], self.add_configuration("B").json["id"]
        self.con.execute("INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_time_s,takeoff_utc,project_id,"
                         "landed,has_gps_position) VALUES (9,1,2,600,2000,'2026-10-01T10:33:20Z',1,1,0)")
        self.answer(1, (1, "A"), (1500, "B"))
        self.assertEqual((self.flight(1)[0], self.flight(9)[0]), (a, b))

    def test_by_hand_goes_before_the_checklist_also_when_set_to_none(self):
        a, b = self.add_configuration("A").json["id"], self.add_configuration("B").json["id"]
        self.answer(1, (1, "A"))
        self.set_on([1], b)
        self.assertEqual(self.flight(1), (b, "hand", None))
        self.set_on([1], None)
        self.assertEqual(self.flight(1), (None, "hand", None))
        self.assertEqual(self.hardware_of(1), {})
        kept = self.ns["snapshot_flight_edits"](self.con, 1)
        self.con.execute("UPDATE flights SET configuration_parts=NULL")
        self.ns["assign_log_flights"](self.con, 1, kept)
        self.con.commit()
        self.assertEqual(self.flight(1), (None, "hand", None))
        self.assertEqual(self.set_on([1], "checklist").status_code, 200)
        self.assertEqual(self.flight(1), (a, "checklist", None))
        self.assertEqual(self.set_on([1], "checklist", [("Mass", "1")]).status_code, 400)

    def test_an_unknown_one_has_its_own_line_until_it_is_added(self):
        self.answer(1, (1, "B7: Four"))
        self.answer(2, (1, "b7"))
        self.assertEqual([flights for _, flights in self.rows()], [2, 1])
        self.assertEqual(self.rows()[0][0].split(":")[0].casefold(), "b7")
        self.assertEqual(self.flight(2), (None, "checklist", "b7"))
        number = self.add_configuration("B7").json["id"]
        self.assertEqual(self.rows(), [(number, 2), (None, 1)])
        self.assertEqual(self.client.delete(f"/api/drone-configurations/{number}").status_code, 409)

    def test_other_items_and_other_autopilots_do_not_count(self):
        self.add_configuration("A")
        self.answer(1, (1, "A"), item="configuration file")
        self.answer(2, (1, "A"))
        self.con.execute("UPDATE logs SET parser_name=? WHERE id=2", (mav_parse.PARSER_NAME,))
        self.con.commit()
        self.assertEqual((self.flight(1)[1], self.flight(2)[1]), (None, None))
