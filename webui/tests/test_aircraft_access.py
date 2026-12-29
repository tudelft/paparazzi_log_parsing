"""Who may open an aircraft and its papers: a project it is in or a flight in one, not a record anyone can make."""
from .test_historical import AppTests

PARTS = ("technical-log", "documents", "configuration")


class AircraftAccessTests(AppTests):
    def setUp(self):
        super().setUp()
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at,default_project_id)"
                         " VALUES (2,'Other','UID2','now',2)")
        self.con.commit()

    def add_flight(self, uploader, log_project=None, flight_project=None):
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id)"
                         " VALUES (9,'a.data','9','9','done','now',?,?)", (uploader, log_project))
        self.con.execute("INSERT INTO aircraft(id,log_id,ac_id,name,drone_id) VALUES (9,9,1,'Other',2)")
        self.con.execute("INSERT INTO flights(id,aircraft_id,idx,takeoff_utc,landing_utc,duration_s,project_id,"
                         "has_gps_position) VALUES (9,9,1,'2024-01-01T10:00:00Z','2024-01-01T10:10:00Z',600,?,0)",
                         (flight_project,))
        self.con.commit()

    def statuses(self):
        urls = ["/api/detail/aircraft/2"] + [f"/api/drones/2/{part}" for part in PARTS]
        return {self.client.get(url).status_code for url in urls}

    def add_entry(self):
        return self.client.post("/api/drones/2/technical-log", data={"date": "2024-01-02", "text": "x"}).status_code

    def test_paper_record_takes_only_aircraft_of_its_project(self):
        refused = self.create(drone_id=2)
        self.assertEqual(refused.status_code, 403, refused.json)
        record = self.create()
        self.assertEqual(record.status_code, 201, record.json)
        changed = self.client.put(f"/api/historical/{record.json['id']}", json={**self.body, "drone_id": 2})
        self.assertEqual(changed.status_code, 403, changed.json)
        self.con.execute("INSERT INTO drone_projects(drone_id,project_id,start_date,end_date)"
                         " VALUES (2,1,'2009-01-01','2009-02-01')")
        self.con.commit()
        self.assertEqual(self.create(drone_id=2).status_code, 201)  # it was in the project once

    def test_existing_record_of_another_aircraft_can_still_be_corrected(self):
        self.sign_in(1)
        record = self.create(drone_id=2)
        self.assertEqual(record.status_code, 201, record.json)  # administrators may choose any
        self.sign_in(2)
        changed = self.client.put(f"/api/historical/{record.json['id']}",
                                  json={**self.body, "drone_id": 2, "goal": "Corrected"})
        self.assertEqual(changed.status_code, 200, changed.json)

    def test_paper_record_does_not_open_the_aircraft(self):
        self.sign_in(1)
        self.assertEqual(self.create(drone_id=2).status_code, 201)
        self.sign_in(2)
        self.assertEqual(self.statuses(), {404})
        self.assertEqual(self.add_entry(), 404)

    def test_own_upload_without_a_project_does_not_open_the_aircraft(self):
        self.add_flight(uploader=2)
        self.assertEqual(self.statuses(), {404})
        self.assertEqual(self.add_entry(), 404)

    def test_flight_in_a_project_opens_it_and_lets_its_editors_write(self):
        self.add_flight(uploader=1, flight_project=1)
        self.assertEqual(self.statuses(), {200})
        self.assertEqual(self.add_entry(), 201)
        for viewer in (3, 5):  # view and add: read only
            self.sign_in(viewer)
            self.assertEqual(self.statuses(), {200})
            self.assertEqual(self.add_entry(), 403)
        self.sign_in(4)
        self.assertEqual(self.statuses(), {404})

    def test_flight_moved_to_another_project_does_not_count_for_the_log_project(self):
        self.add_flight(uploader=1, log_project=1, flight_project=2)
        self.assertEqual(self.statuses(), {404})
