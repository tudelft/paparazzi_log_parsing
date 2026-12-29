"""Servo values in pprz units: old logs, limits for moving parts, and saved parts from before."""
import gzip
import json
from unittest.mock import patch

from core import db
from fleet import servo_units

from .test_historical import AppTests

AIRFRAME = ('<servos><servo name="STEER" no="0" min="1100" neutral="1500" max="1900"/>'
            '<servo name="FLAP" no="1" min="1900" neutral="1400" max="1100"/>'  # reversed, unequal travel
            '<servo name="AIL" no="2" min="-900" neutral="0" max="900"/>'
            '<servo name="TILT" no="3" min="900" neutral="1500" max="2100"/>'
            '<servo name="MOTOR" no="4" min="0" neutral="0" max="8191"/>'
            '<servo name="ESC" no="5" min="1000" neutral="1100" max="1900"/></servos>')
SERVOS = {servo["name"]: servo for servo in servo_units.airframe_servos(AIRFRAME)}
OLD_LOG = b'<protocol><message name="ACTUATORS" id="105"></message></protocol>'
NEW_LOG = b'<message name="ACTUATORS_RAW" id="105"></message><message name="ACTUATORS" id="172"></message>'


def tilt(actuator, low, neutral, high, **more):
    return {"actuator": actuator, "motion": "tilt", "min": low, "neutral": neutral, "max": high, "curve": None, **more}


def correct(part):
    return servo_units.parts_in_pprz([part], [SERVOS])[0]


class ServoUnitsTests(AppTests):
    def setUp(self):
        super().setUp()
        self.con.execute("ALTER TABLE flights ADD COLUMN path_gz BLOB")  # as db.init does
        columns = patch.dict(self.ns, HAVE_PATH_GZ=True)
        columns.start()
        self.addCleanup(columns.stop)

    def test_servo_value_in_pprz(self):
        for name, value, pprz in (("STEER", 1100, -9600), ("STEER", 1500, 0), ("STEER", 1700, 4800),
                                  ("FLAP", 1900, -9600), ("FLAP", 1650, -4800), ("FLAP", 1250, 4800),
                                  ("MOTOR", 0, 0), ("MOTOR", 8191, 9600)):
            with self.subTest(name=name, value=value):
                self.assertAlmostEqual(servo_units.to_pprz(value, SERVOS[name]), pprz)

    def test_parts_with_servo_values_are_corrected(self):
        limits = lambda part: (part["min"], part["neutral"], part["max"])  # noqa: E731
        self.assertEqual(limits(correct(tilt("STEER", 1100, 1500, 1900))), (-9600, 0, 9600))
        self.assertEqual(limits(correct(tilt("STEER", 1300, 1500, 1700))), (-4800, 0, 4800))
        self.assertEqual(limits(correct(tilt("AIL", -900, 0, 900))), (-9600, 0, 9600))
        self.assertEqual(limits(correct({**tilt("MOTOR", 0, None, 8191), "motion": "spin"})), (0, None, 9600))
        self.assertEqual(limits(correct({**tilt("ESC", 1000, None, 1900), "motion": "spin"})), (0, None, 9600))
        curve = correct(tilt("FLAP", 1100, None, 1900, curve=[[1100, 30], [1900, -50]]))
        self.assertEqual(curve["curve"], [[-9600, -50], [0, 0], [9600, 30]])
        self.assertEqual(limits(curve), (-9600, None, 9600))

    def test_parts_in_pprz_or_unknown_stay(self):
        for part in (tilt("TILT", -4900, None, 9600, curve=[[-4900, 94], [-4350, 90], [9600, 0]]),
                     tilt("STEER", -9600, 0, 9600), tilt("NO_SERVO", 1100, 1500, 1900), tilt("STEER", None, None, None),
                     {"actuator": "STEER"}, {"actuator": ["STEER"]}, "text"):
            with self.subTest(part=part):
                self.assertIs(correct(part), part)

    def add_flight(self, name, log_text, day="2026-01-01"):
        self.ns["STORAGE_DIR"].mkdir(parents=True, exist_ok=True)
        (self.ns["STORAGE_DIR"] / name).write_bytes(gzip.compress(log_text))
        log = self.con.execute(
            "INSERT INTO logs(name,sha256,data_path,log_path,status,uploaded_at,uploaded_by,project_id,start_utc)"
            " VALUES (?,?,'d',?,'done','2026-01-01T00:00:00Z',1,1,'2026-01-01T00:00:00Z')", (name, name, name)).lastrowid
        aircraft = self.con.execute("INSERT INTO aircraft(log_id, ac_id, drone_id, config_gz) VALUES (?, 5, 1, ?)",
                                    (log, db.pack({"xml": {"airframe": AIRFRAME}}))).lastrowid
        path = [{"time_s": 1, "actuators": {"STEER": 1700, "FLAP": 1900, "OTHER": 7}}, {"time_s": 2, "actuators": None}]
        flight = self.con.execute(
            "INSERT INTO flights(aircraft_id, idx, duration_s, takeoff_utc, landing_utc, verdict, project_id,"
            " has_gps_position, path_gz)"
            " VALUES (?, 1, 60, ?, ?, 'flight', 1, 0, ?)", (aircraft, f"{day}T12:00:00Z", f"{day}T12:01:00Z", db.pack(path))).lastrowid
        self.con.commit()
        return flight

    def test_old_log_is_converted_when_read(self):
        self.sign_in(1)
        servo_units.logs_servo_values.cache_clear()
        for name, text, day, actuators in (
                ("old.log.gz", OLD_LOG, "2026-01-01", {"STEER": 4800, "FLAP": -9600, "OTHER": 7}),
                ("new.log.gz", NEW_LOG, "2026-01-02", {"STEER": 1700, "FLAP": 1900, "OTHER": 7})):
            flight = self.add_flight(name, text, day)
            for url in (f"/api/flights/{flight}/path", f"/api/flights/{flight}/detail"):
                with self.subTest(url=url):
                    answer = self.client.get(url).json
                    path = answer if isinstance(answer, list) else answer["path"]
                    self.assertEqual([point["actuators"] for point in path], [actuators, None])

    def test_saved_parts_once_and_a_description(self):
        self.add_flight("old.log.gz", OLD_LOG)
        parts = [tilt("STEER", 1100, 1500, 1900), tilt("TILT", -4900, None, 9600)]
        saved = lambda: json.loads(self.con.execute("SELECT model_parts FROM drones WHERE id=1").fetchone()[0])  # noqa: E731
        self.con.execute("DELETE FROM data_migrations WHERE name=?", (servo_units.MIGRATION,))
        self.con.execute("UPDATE drones SET model_parts=? WHERE id=1", (json.dumps(parts),))
        self.assertEqual(servo_units.correct_saved_parts(self.con), 1)
        self.assertEqual(saved(), [tilt("STEER", -9600, 0, 9600), parts[1]])
        self.assertEqual(servo_units.correct_saved_parts(self.con), 0)
        url = "/api/drones/1/model-parts-in-pprz"
        self.sign_in(1)
        self.assertEqual(self.client.post(url, json={"parts": parts}).json["parts"], saved())
        self.assertEqual(self.client.post(url, json={"parts": "x"}).status_code, 400)
        self.sign_in(3)
        self.assertEqual(self.client.post(url, json={"parts": parts}).status_code, 403)
