from .test_historical import AppTests


class ResponsibleForTests(AppTests):
    """Issue 225: people see the drones they are the responsible person (manager) of.
    Users: 1 Admin, 2 Pilot and 3 Viewer (project 1), 4 Outsider (no project). Project 2 has no members."""

    def setUp(self):
        super().setUp()
        self.con.executemany("INSERT INTO drones(id,name,unique_id,status,default_project_id,manager_id,created_at)"
                             " VALUES (?,?,?,?,?,?,'now')",
                             [(2, "Quad X1", "TUD00002", "Ready", 1, 4),     # project 1, outsider responsible
                              (3, "Hidden wing", "TUD00003", "Maintenance", 2, 4),  # project 2: no members
                              (4, "Bebop", "TUD00004", None, 1, 2)])
        self.con.commit()

    def person(self, uid):
        r = self.client.get(f"/api/detail/people/{uid}")
        self.assertEqual(r.status_code, 200, r.json)
        return [(d["name"], d["unique_id"], d["status"]) for d in r.json["item"]["responsible_for"]]

    def test_person_page_lists_the_drones(self):
        self.sign_in(4)  # the person themself sees all of theirs, also outside their projects
        self.assertEqual(self.person(4), [("Hidden wing", "TUD00003", "Maintenance"), ("Quad X1", "TUD00002", "Ready")])
        self.sign_in(1)
        self.assertEqual(len(self.person(4)), 2)
        self.sign_in(2)  # others only see the ones of their own projects
        self.assertEqual(self.person(2), [("Bebop", "TUD00004", None)])
        self.assertEqual(self.client.get("/api/detail/people/4").status_code, 404)  # no shared project or flight
        self.sign_in(3)
        self.assertEqual(self.person(2), [("Bebop", "TUD00004", None)])

    def test_fleet_includes_own_drones_outside_my_projects(self):
        self.sign_in(4)
        names = {d["name"]: d for d in self.client.get("/api/drones").json["drones"]}
        self.assertEqual(set(names), {"Quad X1", "Hidden wing"})
        self.assertEqual(names["Hidden wing"]["manager_id"], 4)
        self.assertTrue(names["Hidden wing"]["can_edit"])
        self.assertEqual(self.client.get("/api/detail/aircraft/3").status_code, 200)
        self.sign_in(2)  # not responsible and not on project 2
        self.assertNotIn("Hidden wing", {d["name"] for d in self.client.get("/api/drones").json["drones"]})
        self.assertEqual(self.client.get("/api/detail/aircraft/3").status_code, 404)
        self.sign_in(5)  # no drones of their own: only their project's (same as before)
        self.assertEqual({d["name"] for d in self.client.get("/api/drones").json["drones"]}, {"Quad X1", "Bebop"})

    def test_projects_of_an_aircraft_are_limited_to_the_viewers(self):
        self.con.execute("UPDATE drones SET default_project_id=2, inventory_project='private' WHERE id=4")
        self.con.executemany("INSERT INTO drone_projects(drone_id,project_id,start_date,end_date) VALUES (4,?,?,?)",
                             [(1, None, "2026-01-31"), (2, "2026-02-01", None)])
        self.con.commit()

        def seen():
            listed = next(d for d in self.client.get("/api/drones").json["drones"] if d["id"] == 4)
            return [([p["project_name"] for p in d["projects"]], d["default_project_name"], d["inventory_project"])
                    for d in (listed, self.client.get("/api/detail/aircraft/4").json["item"])]
        self.sign_in(3)
        self.assertEqual(seen(), [(["Research"], None, None)] * 2)
        self.sign_in(1)
        self.assertEqual(seen(), [(["Research", "Private"], "Private", "private")] * 2)
