import hashlib
import io
from unittest.mock import patch

from core import db

from .test_links import LinkFixtures


class CategoryTests(LinkFixtures):
    def setUp(self):
        super().setUp()
        self.con.executemany("INSERT INTO operators(id,name,registration,own,created_at) VALUES (?,?,?,?,'now')",
                             [(1, "Our lab", "NLD-OWN-1", 1), (2, "Partner", "NLD-PARTNER-2", 0)])
        self.con.executemany(
            "INSERT INTO authorisations(id,name,category,operator_id,valid_from,valid_until,created_at)"
            " VALUES (?,?,?,?,?,?,'now')",
            [(1, "ROC-light", "national", None, "2017-11-08", "2021-09-30"),
             (2, "ROC", "national", None, "2018-10-15", "2021-12-31"),
             (3, "OA-1", "specific", None, "2022-08-12", "2023-12-31"),
             (4, "Partner OA", "specific", 2, "2020-01-01", None)])
        self.con.commit()

    def entry(self, **match):
        return next(r for r in self.logbook() if all(r.get(k) == v for k, v in match.items()))

    def category_of(self, **match):
        r = self.entry(**match)
        return r["category"], r["authorisation_name"], r["category_source"]

    def on(self, flight_id, day):
        stamp = day + "T12:00:00.000Z"
        self.con.execute("UPDATE flights SET takeoff_utc=? WHERE id=?", (stamp, flight_id))
        self.con.execute("UPDATE logs SET start_utc=? WHERE id=(SELECT a.log_id FROM flights f"
                         " JOIN aircraft a ON a.id=f.aircraft_id WHERE f.id=?)", (stamp, flight_id))
        self.con.commit()

    def edit(self, keys, uid=1, **body):
        self.sign_in(uid)
        return self.client.put("/api/logbook/records", json=dict(record_keys=keys, **body))

    def test_an_admin_key_sets_only_the_annotations(self):
        self.flight(1, "12:00:00")
        original = self.ns["user_for_key"]
        self.addCleanup(self.ns.__setitem__, "user_for_key", original)
        key = {"Authorization": "Bearer test-only"}

        def put(uid, **body):
            self.ns["user_for_key"] = lambda token: self.con.execute("SELECT *, 0 AS key_read_only FROM users WHERE id=?",
                                                                     (uid,)).fetchone()
            return self.client.put("/api/logbook/records", headers=key, json=dict(record_keys=["log:1"], **body))

        self.assertEqual(put(2, category="open").status_code, 403)  # not an admin
        self.assertEqual(put(1, category="open", pic_user_id=2).status_code, 403)  # crew needs a browser session
        self.assertEqual(put(1, hidden=True).status_code, 403)
        self.assertEqual(put(1, category="open", operator_id=2).status_code, 200)
        self.assertEqual(tuple(self.con.execute("SELECT category, operator_id FROM flights WHERE id=1").fetchone()),
                         ("open", 2))
        self.assertEqual(put(1, authorisation_id=3).status_code, 200)
        self.assertEqual(self.category_of(flight_id=1)[:2], ("specific", "OA-1"))

    def test_the_date_gives_national_rules_for_old_flights_and_open_after(self):
        self.flight(1, "12:00:00")
        self.on(1, "2016-06-01")
        self.assertEqual(self.category_of(flight_id=1), ("national", None, "date"))  # before the ROCs
        self.on(1, "2018-03-01")
        self.assertEqual(self.category_of(flight_id=1), ("national", "ROC-light", "date"))
        self.on(1, "2019-03-01")  # both valid: the newest one
        self.assertEqual(self.category_of(flight_id=1), ("national", "ROC", "date"))
        self.on(1, "2022-03-01")  # no authorisation of ours: OPEN
        self.assertEqual(self.category_of(flight_id=1), ("open", None, "default"))
        self.on(1, "2023-03-01")  # an EU authorisation was valid: still OPEN unless a slot, project or place says so
        self.assertEqual(self.category_of(flight_id=1), ("open", None, "default"))
        self.assertIsNone(self.entry(flight_id=1)["category_check"])
        self.con.execute("UPDATE flights SET operator_id=2 WHERE id=1")  # not ours: our catalog says nothing
        self.on(1, "2022-03-01")
        self.assertEqual(self.category_of(flight_id=1), ("open", None, "default"))
        self.on(1, "2019-03-01")
        self.assertEqual(self.category_of(flight_id=1), ("national", None, "date"))

    def test_without_a_catalog_only_the_eu_date_applies(self):
        self.con.execute("DELETE FROM authorisations")
        self.flight(1, "12:00:00")
        self.on(1, "2022-03-01")
        self.assertEqual(self.category_of(flight_id=1), ("open", None, "default"))
        self.on(1, "2020-12-30")
        self.assertEqual(self.category_of(flight_id=1), ("national", None, "date"))

    def test_flight_indoor_project_place_and_date_in_that_order(self):
        self.flight(1, "12:00:00")
        self.on(1, "2023-03-01")
        self.con.execute("UPDATE places SET category='specific', authorisation_id=3 WHERE id=1")
        self.assertEqual(self.category_of(flight_id=1), ("specific", "OA-1", "place"))
        self.con.execute("UPDATE projects SET category='open' WHERE id=1")  # OPEN on the project: the place's wins
        self.assertEqual(self.category_of(flight_id=1), ("specific", "OA-1", "place"))
        self.con.execute("UPDATE projects SET category='luc' WHERE id=1")  # both say something else: the project's
        self.assertEqual(self.category_of(flight_id=1), ("luc", None, "project"))
        self.on(1, "2024-03-01")  # the place's authorisation only counts while valid; the project's LUC still applies
        self.con.execute("UPDATE projects SET category=NULL WHERE id=1")
        self.assertEqual(self.category_of(flight_id=1), ("open", None, "default"))
        self.on(1, "2023-03-01")
        self.con.execute("UPDATE projects SET category='luc' WHERE id=1")
        self.con.execute("UPDATE places SET indoor=1 WHERE id=1")
        self.assertEqual(self.category_of(flight_id=1), ("indoor", None, "indoor"))
        self.con.execute("UPDATE flights SET category='specific', authorisation_id=3 WHERE id=1")
        self.assertEqual(self.category_of(flight_id=1), ("specific", "OA-1", "flight"))
        detail = self.client.get("/api/detail/aircraft/1").json["flights"][0]
        self.assertEqual((detail["category"], detail["authorisation_name"]), ("specific", "OA-1"))

    def test_specific_without_authorisation_or_outside_its_validity_is_marked(self):
        self.flight(1, "12:00:00")
        self.on(1, "2023-03-01")
        self.con.execute("UPDATE flights SET category='specific' WHERE id=1")
        self.assertEqual(self.entry(flight_id=1)["category_check"], "SPECIFIC without an authorisation")
        self.con.execute("UPDATE flights SET authorisation_id=3 WHERE id=1")
        self.assertIsNone(self.entry(flight_id=1)["category_check"])
        self.on(1, "2024-03-01")
        self.assertEqual(self.entry(flight_id=1)["category_check"], "Flown outside the validity of OA-1")
        self.con.execute("UPDATE flights SET operator_id=2 WHERE id=1")  # another operator's flight: theirs to check
        self.assertIsNone(self.entry(flight_id=1)["category_check"])

    def test_logbook_edit_sets_category_from_the_authorisation_and_clears_it(self):
        self.flight(1, "12:00:00", kind="onboard_sd")
        self.flight(2, "12:00:01", duration=99, kind="gcs")
        self.assertEqual(self.edit(["log:1", "log:2"], authorisation_id=3).status_code, 200)
        self.assertEqual([tuple(r) for r in self.con.execute("SELECT category, authorisation_id FROM flights ORDER BY id")],
                         [("specific", 3), ("specific", 3)])
        self.assertEqual(self.edit(["log:1"], category="open", authorisation_id=3).status_code, 400)  # mismatch
        self.assertEqual(self.edit(["log:1"], category="sometimes").status_code, 400)
        self.assertEqual(self.edit(["log:1"], authorisation_id=99).status_code, 400)
        self.assertEqual(self.edit(["log:1", "log:2"], category="open").status_code, 200)
        self.assertEqual(self.category_of(flight_id=1), ("open", None, "flight"))
        self.assertEqual(self.edit(["log:1", "log:2"], category=None, authorisation_id=None).status_code, 200)
        self.assertEqual(self.category_of(flight_id=1)[2], None)  # no date known: no rule applies

    def test_reparse_keeps_the_category_set_on_a_flight(self):
        self.flight(1, "12:00:00")
        self.con.execute("UPDATE flights SET category='specific', authorisation_id=3 WHERE id=1")
        kept = self.ns["snapshot_flight_edits"](self.con, 1)
        self.con.execute("DELETE FROM aircraft WHERE log_id=1")
        self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id) VALUES(9,1,1,'Drone',7)")
        self.con.execute("INSERT INTO flights(id,aircraft_id,idx,duration_s,takeoff_utc) VALUES(19,9,1,100,?)",
                         (self.at("12:00:00"),))
        self.ns["assign_log_flights"](self.con, 1, kept)
        self.assertEqual(tuple(self.con.execute("SELECT category, authorisation_id FROM flights WHERE id=19").fetchone()),
                         ("specific", 3))

    def test_paper_record_category_also_applies_to_the_linked_log_and_csv_columns(self):
        self.flight(1, "12:00:00")
        record = self.create(category="open").json["id"]
        self.assertEqual(self.category_of(flight_id=1), ("open", None, "flight"))
        self.assertEqual(self.edit(["log:1"], authorisation_id=2).status_code, 200)
        self.assertEqual(tuple(self.con.execute("SELECT category, authorisation_id FROM flight_records WHERE id=?",
                                                (record,)).fetchone()), ("national", 2))
        self.assertEqual(self.create(date="2010-01-06", category="never").status_code, 400)
        self.sign_in(1)
        header = "aircraft,pic,project,date,duration_minutes,flight_count,kind,reference"
        line = "Drone,Pilot,Research,2010-01-05,30,3,daily,Book 1"

        def csv(text):
            response = self.client.post("/api/historical/import",
                                        data={"file": (io.BytesIO(text.encode()), "paper.csv")})
            response.request.input_stream.close()
            return response
        self.assertEqual(csv(f"{header},category\n{line},National rules (ROC / ROC-light)\n").status_code, 201)
        stored = lambda: tuple(self.con.execute(  # noqa: E731
            "SELECT category, authorisation_id FROM flight_records WHERE reference='Book 1'").fetchone())
        self.assertEqual(stored(), ("national", None))
        self.assertEqual(csv(f"{header},authorisation\n{line},roc-light\n").status_code, 200)
        self.assertEqual(stored(), ("national", 1))
        again = csv(f"{header}\n{line}\n")  # without the columns: kept
        self.assertEqual((again.json["imported"], again.json["unchanged"]), (0, 1))
        self.assertEqual(stored(), ("national", 1))
        self.assertEqual(csv(f"{header},category,authorisation\n{line},open,ROC\n").status_code, 400)  # mismatch
        self.assertEqual(csv(f"{header},authorisation\n{line},Nothing\n").status_code, 400)

    def test_an_exemption_only_applies_where_it_is_set(self):
        self.flight(1, "12:00:00")
        self.flight(2, "13:00:00", log=2)
        self.on(1, "2018-04-01")
        self.on(2, "2018-04-01")
        self.sign_in(1)
        for name, category in (("BVLOS exemption", "national"), ("Remote-ID exemption", "specific")):
            response = self.client.post("/api/admin/authorisations", json=dict(
                name=name, category=category, valid_from="2018-03-15", valid_until="2018-05-01", exemption=True))
            self.assertEqual(response.status_code, 200, response.json)
        exemption = next(
            a["id"] for a in self.client.get("/api/authorisations").json["authorisations"] if a["name"] == "BVLOS exemption")
        # the date default keeps the newest regular authorisation; a specific exemption does not make it unknown
        self.assertEqual(self.category_of(flight_id=1), ("national", "ROC-light", "date"))
        self.assertEqual(self.edit(["log:2"], authorisation_id=exemption).status_code, 200)
        self.assertEqual(self.category_of(flight_id=2), ("national", "BVLOS exemption", "flight"))
        self.assertEqual(self.category_of(flight_id=1), ("national", "ROC-light", "date"))
        self.assertEqual(self.client.put(f"/api/admin/authorisations/{exemption}", json=dict(exemption=False)).status_code, 200)
        self.assertEqual(self.category_of(flight_id=1), ("national", "BVLOS exemption", "date"))
        self.assertEqual(self.client.put(f"/api/admin/authorisations/{exemption}", json=dict(exemption="yes")).status_code, 400)

    def test_admin_manages_the_authorisation_catalog(self):
        self.assertEqual(self.client.get("/api/authorisations").json["authorisations"][0]["name"], "ROC-light")
        self.assertEqual(self.client.post("/api/admin/authorisations", json=dict(name="X", category="luc")).status_code, 403)
        self.sign_in(1)
        new = self.client.post("/api/admin/authorisations",
                               json=dict(name="OA-2", category="specific", valid_from="2026-08-26", valid_until="2031-08-26"))
        self.assertEqual(new.status_code, 200, new.json)
        for bad in (dict(name="OA-2", category="specific"), dict(name="Y", category="open"),
                    dict(name="Y", category="luc", valid_from="2026-02-30"),
                    dict(name="Y", category="luc", valid_from="2026-02-01", valid_until="2025-01-01")):
            self.assertIn(self.client.post("/api/admin/authorisations", json=bad).status_code, (400, 409), bad)
        for bad, field in ((dict(valid_from="2026-02-30"), "valid_from"), (dict(name="OA-2"), None),
                           (dict(valid_from="2026-02-01", valid_until="2025-01-01"), "valid_until")):
            answer = self.client.post("/api/admin/authorisations", json=dict(dict(name="Y", category="luc"), **bad))
            self.assertEqual(answer.json["field"], field, bad)  # where the dialog shows the error
        self.flight(1, "12:00:00")
        self.con.execute("UPDATE flights SET category='specific', authorisation_id=3 WHERE id=1")
        self.con.commit()
        # Changing the category of an authorisation moves what names it along.
        self.assertEqual(self.client.put("/api/admin/authorisations/3", json=dict(category="luc")).status_code, 200)
        self.assertEqual(self.con.execute("SELECT category FROM flights WHERE id=1").fetchone()[0], "luc")
        self.assertEqual(self.client.delete("/api/admin/authorisations/3").status_code, 409)
        self.assertEqual(self.client.delete(f"/api/admin/authorisations/{new.json['id']}").status_code, 200)

    def test_the_catalog_counts_where_each_authorisation_is_set(self):
        self.sign_in(1)
        self.flight(1, "12:00:00")
        self.con.execute("UPDATE flights SET authorisation_id=3 WHERE id=1")
        self.con.execute("UPDATE projects SET authorisation_id=3 WHERE id=1")
        self.con.execute("UPDATE places SET authorisation_id=4 WHERE id=1")
        self.con.commit()
        used = {a["name"]: a["used"] for a in self.client.get("/api/authorisations").json["authorisations"]}
        self.assertEqual(used["OA-1"], dict(flights=1, projects=1))
        self.assertEqual(used["Partner OA"], dict(locations=1))
        self.assertEqual(used["ROC"], {})

    def test_project_and_place_defaults_through_the_api(self):
        self.sign_in(1)
        self.assertEqual(self.client.put("/api/admin/projects/1", json=dict(authorisation_id=3)).status_code, 200)
        self.assertEqual(tuple(self.con.execute("SELECT category, authorisation_id FROM projects WHERE id=1").fetchone()),
                         ("specific", 3))
        self.assertEqual(self.client.put("/api/admin/projects/1", json=dict(category="bad")).status_code, 400)
        self.assertEqual(self.client.put("/api/admin/places/1", json=dict(name="Field", category="open")).status_code, 200)
        self.assertEqual(self.con.execute("SELECT category FROM places WHERE id=1").fetchone()[0], "open")

    def test_category_filter_of_the_places_overview(self):
        self.sign_in(1)
        self.assertEqual(self.client.get("/api/places?category=open").status_code, 200)
        self.assertEqual(self.client.get("/api/places?category=bogus").status_code, 400)

    def test_schema_migration_adds_the_category_columns(self):
        for table in ("flights", "places"):  # (SQLite cannot drop the last column after a commented one in projects)
            self.con.execute(f"ALTER TABLE {table} DROP COLUMN authorisation_id")
            self.con.execute(f"ALTER TABLE {table} DROP COLUMN category")
        self.con.commit()
        with patch.object(db, "connect", return_value=self.con):
            db.init("unused")
            db.init("unused")
        for table in ("flights", "flight_records", "projects", "places"):
            columns = {r[1] for r in self.con.execute(f"PRAGMA table_info({table})")}
            self.assertTrue({"category", "authorisation_id"} <= columns, table)


class PicQualificationTests(LinkFixtures):
    """The PIC (user 2) of outdoor flights needs a listed qualification valid on the day of the flight."""
    on = CategoryTests.on
    entry = CategoryTests.entry

    def setUp(self):
        super().setUp()
        self.con.execute("INSERT INTO operators(id,name,own,created_at) VALUES (1,'Our lab',1,'now')")
        self.con.executemany("INSERT INTO qualification_types(id,name,requires_evidence) VALUES (?,?,0)",
                             [(901, "T-A1/A3"), (902, "T-A2"), (903, "T-STS")])
        self.con.execute("INSERT INTO authorisations(id,name,category,created_at) VALUES (3,'OA-1','specific','now')")
        self.con.executemany("INSERT INTO choice_qualifications(kind,ref,type_id) VALUES (?,?,?)",
                             [("category", "open", 901), ("category", "open", 902), ("authorisation", "3", 903)])
        self.flight(1, "12:00:00")
        self.con.execute("UPDATE flights SET pic_user_id=2 WHERE id=1")
        self.on(1, "2023-03-01")
        self.sign_in(1)

    def hold(self, type_id, start, until, status="approved"):
        self.con.execute("INSERT INTO qualification_submissions(user_id,type_id,status,valid_from,valid_until,submitted_at)"
                         " VALUES (2,?,?,?,?,'now')", (type_id, status, start, until))
        self.con.commit()

    def check(self):
        entry = self.entry(flight_id=1)
        self.assertEqual(entry["pic_check"], entry["category_check"])  # OPEN: only the PIC is checked
        return entry["category_check"]

    def test_the_validity_on_the_day_of_the_flight_counts(self):
        self.assertEqual(self.check(), "PIC had no valid T-A1/A3 or T-A2 on 2023-03-01")
        self.hold(901, "2018-01-01", "2023-02-28")
        self.assertEqual(self.check(), "PIC had no valid T-A1/A3 or T-A2 on 2023-03-01 (T-A1/A3 ended 2023-02-28)")
        self.on(1, "2023-02-28")  # the last day counts, although it has expired since
        self.assertIsNone(self.check())
        self.on(1, "2023-03-01")
        self.hold(902, "2023-03-02", None)
        self.assertIn("T-A2 only from 2023-03-02", self.check())
        self.on(1, "2023-03-02")
        self.assertIsNone(self.check())
        self.con.execute("UPDATE qualification_submissions SET status='pending'")
        self.assertIsNotNone(self.check())

    def test_a_revoked_one_counts_until_the_day_it_was_revoked(self):
        self.hold(901, "2018-01-01", None, "revoked")
        self.con.execute("UPDATE qualification_submissions SET revoked_at='2023-03-01T09:00:00Z'")
        self.con.commit()
        self.assertIsNone(self.check())
        self.on(1, "2023-03-02")
        self.assertEqual(self.check(), "PIC had no valid T-A1/A3 or T-A2 on 2023-03-02 (T-A1/A3 ended 2023-03-01)")

    def test_one_replaced_by_a_renewal_counts_for_its_own_dates(self):
        self.hold(901, "2021-01-01", "2026-01-01", "superseded")
        self.hold(901, "2026-01-02", "2031-01-01")
        self.assertIsNone(self.check())
        self.on(1, "2020-12-31")
        self.assertIn("T-A1/A3 only from 2021-01-01", self.check())

    def test_revoking_a_renewal_also_ends_the_one_it_replaced(self):
        self.hold(901, "2021-01-01", None, "superseded")
        self.hold(901, "2022-01-01", None, "revoked")
        self.con.execute("UPDATE qualification_submissions SET reviewed_at='2021-01-01T09:00:00Z'")
        self.con.execute("UPDATE qualification_submissions SET revoked_at='2023-02-01T09:00:00Z' WHERE status='revoked'")
        self.con.commit()
        self.assertIn("ended 2023-02-01", self.check())
        self.on(1, "2023-02-01")
        self.assertIsNone(self.check())

    def test_a_missing_date_is_no_limit(self):
        self.hold(902, None, None)
        self.assertIsNone(self.check())

    def test_the_list_of_the_authorisation(self):
        self.hold(901, None, None)
        self.con.execute("UPDATE flights SET category='specific', authorisation_id=3 WHERE id=1")
        self.assertEqual(self.check(), "PIC had no valid T-STS on 2023-03-01")
        self.hold(903, "2023-01-01", "2023-12-31")
        self.assertIsNone(self.check())

    def test_an_inactive_type_stays_listed_while_a_rule_needs_it(self):
        """Without it the dialogs could not show it, and a save would drop it: everyone could then choose."""
        self.con.execute("INSERT INTO operators(id,name,own,created_at) VALUES (2,'Partner',0,'now')")
        self.con.execute("INSERT INTO choice_qualifications(kind,ref,type_id) VALUES ('operator','2',901)")
        self.con.execute("INSERT INTO qualification_types(id,name,requires_evidence) VALUES (904,'T-unused',0)")
        self.con.execute("UPDATE qualification_types SET active=0 WHERE id IN (901,903,904)")
        self.con.commit()

        def listed(url):
            return {t["id"]: t["active"] for t in self.client.get(url).json["qualification_types"] if t["id"] > 900}

        for url in ("/api/operators", "/api/authorisations"):
            self.assertEqual(listed(url), {901: 0, 902: 1, 903: 0}, url)
        saved = self.client.put("/api/admin/operators/2", json=dict(note="New note", qualification_types=[901]))
        self.assertEqual(saved.status_code, 200, saved.json)
        self.assertEqual(self.client.get("/api/operators").json["operators"][1]["qualification_types"], [901])
        self.client.put("/api/admin/authorisations/3", json=dict(qualification_types=[]))  # removed on purpose
        self.assertEqual(listed("/api/authorisations"), {901: 0, 902: 1})

    def test_what_is_not_checked(self):
        self.assertIsNotNone(self.check())
        for change, back in (("UPDATE places SET indoor=1", "UPDATE places SET indoor=0"),
                             ("UPDATE flights SET verdict='ground'", "UPDATE flights SET verdict='flight'"),
                             ("UPDATE aircraft SET simulation='{\"detected\": true, \"evidence\": []}'", "UPDATE aircraft SET simulation=NULL"),
                             ("UPDATE flights SET pic_user_id=NULL; UPDATE aircraft SET pic='Nobody'",  # no account
                              "UPDATE flights SET pic_user_id=2; UPDATE aircraft SET pic=NULL")):
            self.con.executescript(change)
            self.assertIsNone(self.check(), change)
            self.con.executescript(back)
            self.assertIsNotNone(self.check(), back)
        self.on(1, "2020-06-01")
        self.assertIsNone(self.check())
        self.on(1, "2023-03-01")
        self.con.execute("DELETE FROM choice_qualifications")
        self.assertIsNone(self.check())

    def test_the_uploader_assumed_as_pic_is_named_as_such(self):
        self.con.execute("UPDATE flights SET pic_user_id=NULL WHERE id=1")
        self.assertTrue(self.check().endswith("(no PIC in the log: the uploader is assumed)"))

    def test_the_pic_is_marked_only_for_their_own_part_of_the_check(self):
        self.con.execute("UPDATE flights SET category='specific' WHERE id=1")  # and no authorisation
        self.con.execute("DELETE FROM choice_qualifications")
        self.con.commit()
        entry = self.entry(flight_id=1)
        self.assertEqual((entry["category_check"], entry["pic_check"]), ("SPECIFIC without an authorisation", None))

    def test_paper_records_are_checked(self):
        self.assertEqual(self.create(date="2023-05-01").status_code, 201)
        paper = self.entry(source_type="paper")
        self.assertEqual(paper["category_check"], "PIC had no valid T-A1/A3 or T-A2 on 2023-05-01")

    def test_only_administrators_and_the_pic_see_it(self):
        self.con.execute("INSERT INTO project_members(project_id,user_id,role) SELECT 1,3,'view'"
                         " WHERE NOT EXISTS (SELECT 1 FROM project_members WHERE project_id=1 AND user_id=3)")
        self.con.commit()
        self.sign_in(2)
        self.assertIsNotNone(self.check())
        self.sign_in(3)
        self.assertIsNone(self.check())

    def test_another_operator_is_not_checked(self):
        self.con.execute("INSERT INTO operators(id,name,own,created_at) VALUES (2,'Company',0,'now')")
        self.con.execute("UPDATE flights SET operator_id=2 WHERE id=1")
        self.assertIsNone(self.check())

    def test_an_api_key_never_gets_it(self):
        self.con.execute("INSERT INTO api_keys(user_id,name,key_hash,prefix,created_at) VALUES (1,'k',?,'logdb_x','now')",
                         (hashlib.sha256(b"logdb_test").hexdigest(),))
        self.con.commit()
        self.assertIsNotNone(self.check())
        rows = self.app.test_client().get("/api/logbook", headers={"Authorization": "Bearer logdb_test"}).json
        self.assertEqual([(r["category_check"], r["pic_check"]) for r in rows if r.get("flight_id") == 1], [(None, None)])
