import gzip
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from .test_historical import AppTests
from .test_simulation import PARSER

try:
    import numpy as np
    import h5py  # noqa: F401
except ImportError:  # h5py and numpy are optional server dependencies
    np = None
from logbook import message_series

PROTOCOL = """<configuration>
<protocol>
<msg_class name="telemetry">
 <message name="ESC" id="5"><field name="motor_id" type="uint8"/><field name="rpm" type="float" unit="RPM"/>
  <field name="amps" type="float" unit="A"/><field name="bat_volts" type="float" unit="V"/></message>
 <message name="ESC_NODES" id="6"><field name="rpm" type="float"/><field name="node_id" type="uint8"/>
  <field name="motor_id" type="uint8"/></message>
 <message name="SERVO_TELEMETRY" id="7"><field name="idx" type="uint8[]"/>
  <field name="age" type="uint8[]" unit="cs" alt_unit="s" alt_unit_coef="0.01"/>
  <field name="position" type="float[]" unit="rad" alt_unit="deg" alt_unit_coef="10"/></message>
 <message name="GPS_INT" id="8"><field name="alt" type="int32" unit="mm" alt_unit="m" alt_unit_coef="0.001"/>
  <field name="values" type="int16[]"/><field name="note" type="char[]"/></message>
 <message name="AHRS_REF_QUAT" id="9">QUATERNIONS</message>
 <message name="INFO_MSG" id="1"><field name="msg" type="char[]"/></message>
</msg_class>
</protocol>
<aircraft name="Quad" ac_id="5"></aircraft>
</configuration>
""".replace("QUATERNIONS", "".join(f'<field name="{which}_q{part}" type="int32"/>' for which in ("ref", "body")
                                    for part in "ixyz"))
ROWS = [
    "90.0 5 ESC 0 1 1 10",  # long before takeoff
    "100.00 5 ESC 0 1000 2 10", "100.01 5 ESC 1 1100 3 10",
    "100.05 5 ESC 0 1010 2 10",  # the same 1/5 s: replaces the first one
    "100.30 5 ESC 0 1020 4 10", "100.30 7 ESC 0 9999 9 9",
    "101.0 5 SERVO_TELEMETRY 0,1 10,255 0.5,0.7", "102.0 5 SERVO_TELEMETRY 1,0 0,0 0.8,0.6",
    '103.0 5 GPS_INT 1500 1,2 "a"', '104.0 5 GPS_INT 2500 3,4 "b"', '105.0 5 INFO_MSG "hello"',
    "106.0 5 ESC_NODES 900 2 1", "106.01 5 ESC_NODES 0 6 1", "106.02 5 ESC_NODES 800 3 2",
    "107.0 5 AHRS_REF_QUAT 32768 0 0 0 23170 23170 0 0",
    "300.0 5 ESC 0 1 1 10"]


class LogTests(AppTests):
    """AppTests with a Paparazzi log (flight 10) and a PX4 log (flight 20)."""

    def setUp(self):
        super().setUp()
        self.enterContext(self.patched_app())
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,log_path,status,uploaded_at,uploaded_by,project_id,log_type,"
            "size_bytes) VALUES (1,'a.data','sha','a.data.gz','a.log.gz','done','now',2,1,'gcs',100),"
            " (2,'px4.ulg','sha2','b.ulg.gz',NULL,'done','now',2,1,'px4_ulog',100)")
        self.con.execute("INSERT INTO aircraft(id,log_id,drone_id,name,ac_id) VALUES (1,1,1,'Drone',5),"
                         " (2,2,1,'Drone',1)")
        self.con.execute("INSERT INTO flights(id,aircraft_id,idx,takeoff_time_s,landing_time_s,verdict,"
                         "has_gps_position) VALUES (10,1,0,99.0,110.0,'flight',0), (20,2,0,0,9,'flight',0)")
        self.con.commit()

    def patched_app(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (folder / "a.data.gz").write_bytes(gzip.compress(("\n".join(ROWS) + "\n").encode()))
        (folder / "a.log.gz").write_bytes(gzip.compress(PROTOCOL.encode()))
        self.reader = message_series.Reader(folder / "series", folder / "tmp", 1 << 20)
        self.addCleanup(self.reader.pool.shutdown)
        self.addCleanup(self.reader.ahead_pool.shutdown)
        import web
        self.enterContext(patch.object(web, "STORAGE_DIR", folder))
        self.enterContext(patch.object(message_series, "reader", lambda: self.reader))
        return patch.dict(self.ns, FASTREADER=str(PARSER), TMP_DIR=folder / "tmp")

    def ready(self, url):
        for _ in range(200):
            answer = self.client.get(url)
            if answer.status_code != 202:
                self.assertEqual(answer.status_code, 200, answer.data)
                return answer.json
            time.sleep(.02)
        self.fail("the log was not read in time")


@unittest.skipUnless(np is not None and PARSER.exists(), "needs h5py and a built cpp parser")
class MessageSeriesTests(LogTests):
    def test_list_has_the_messages_of_this_aircraft_and_the_plots(self):
        found = self.ready("/api/flights/10/messages")
        self.assertEqual(found["status"], "ready")
        rows = {m["name"]: m["rows"] for m in found["messages"]}
        self.assertEqual(rows, {"ESC": 6, "SERVO_TELEMETRY": 2, "GPS_INT": 2, "ESC_NODES": 3, "AHRS_REF_QUAT": 1})  # INFO_MSG has nothing to draw
        fields = {m["name"]: [(f["name"], f["unit"]) for f in m["fields"]] for m in found["messages"]}
        self.assertEqual(fields["GPS_INT"], [("alt", "m"), ("values", "")])
        self.assertEqual(fields["SERVO_TELEMETRY"], [("position", "deg")])
        self.assertEqual([f for f, _ in fields["ESC"]], ["rpm", "amps", "bat_volts"])
        plots = {p["key"]: p for p in found["plots"] if p["group"] != "Attitude"}
        self.assertEqual(sorted(plots), ["motor_current", "motor_power", "motor_rpm", "servo_position"])
        self.assertEqual((plots["motor_rpm"]["filter"], plots["motor_rpm"]["message"]), ("median0.2", "ESC"))
        self.assertEqual(sum(p["group"] == "Attitude" for p in found["plots"]), 9)
        self.assertEqual(plots["motor_power"]["fields"], ["bat_volts", "amps"])  # no power field in this form

    def test_a_line_per_motor_thinned_to_the_flight(self):
        groups = self.ready("/api/flights/10/messages/ESC")["groups"]
        self.assertEqual([g["id"] for g in groups], [0, 1])
        self.assertEqual(groups[0]["t"], [90.0, 100.05, 100.3])  # MARGIN_S before takeoff at 99, not 300
        self.assertEqual(groups[0]["fields"]["rpm"], [[1, 1010, 1020]])
        self.assertEqual(groups[1]["fields"]["amps"], [[3]])

    def test_indexed_form_leaves_out_stale_servos_and_uses_the_age(self):
        groups = self.ready("/api/flights/10/messages/SERVO_TELEMETRY")["groups"]
        self.assertEqual([(g["id"], g["t"], g["fields"]["position"]) for g in groups],
                         [(0, [100.9, 102.0], [[5, 6]]), (1, [102.0], [[8]])])

    def test_nodes_with_the_same_motor_number_stay_apart(self):
        groups = self.ready("/api/flights/10/messages/ESC_NODES")["groups"]
        self.assertEqual([(g["id"], g["fields"]["rpm"]) for g in groups],
                         [("1 (node 2)", [[900]]), ("1 (node 6)", [[0]]), (2, [[800]])])

    def test_any_message_with_units_and_array_elements(self):
        group, = self.ready("/api/flights/10/messages/GPS_INT")["groups"]
        self.assertIsNone(group["id"])
        self.assertEqual(group["fields"], {"alt": [[1.5, 2.5]], "values": [[1, 3], [2, 4]]})

    def test_angles_of_the_quaternions(self):
        group, = self.ready("/api/flights/10/messages/AHRS_REF_QUAT")["groups"]
        self.assertEqual([round(group["fields"][name][0][0], 2) for name in ("roll", "target_roll", "error_roll")],
                         [90, 0, -90])

    def test_filtered_values(self):
        url = "/api/flights/10/messages/ESC/filtered?fields=rpm&filter="
        whole = self.ready(url + "median0.2")
        self.assertEqual([(g["id"], list(g["fields"])) for g in whole["groups"]], [(0, ["value"]), (1, ["value"])])
        self.assertEqual(whole["groups"][0]["t"], [90.0, 100.05, 100.3])  # as without a filter
        self.ns["FASTREADER"] = "/nonexistent"  # the read for the filter also keeps the logged line behind it
        self.assertEqual(len(self.ready("/api/flights/10/messages/ESC")["groups"]), 2)
        group, = self.ready(url + "low1&from=100.02&to=100.3")["groups"]
        self.assertEqual(group["t"], [100.05, 100.3])
        power = self.ready("/api/flights/10/messages/ESC/filtered?fields=amps,bat_volts&filter=low1")
        self.assertEqual(power["groups"][1]["fields"]["value"], [[30]])
        self.assertEqual(self.client.get(url + "high5").status_code, 400)
        self.assertEqual(self.client.get(url.replace("rpm", "nothing") + "low5").status_code, 404)

    def test_every_value_of_a_part_of_the_flight(self):
        whole = self.ready("/api/flights/10/messages/ESC?from=0&to=1000")
        self.assertIsNone(whole["rate"])
        self.assertEqual([(g["id"], g["t"]) for g in whole["groups"]],
                         [(0, [90.0, 100.0, 100.05, 100.3]), (1, [100.01])])  # not outside the flight (300)
        self.ns["FASTREADER"] = "/nonexistent"  # from the stored file now
        group, = self.ready("/api/flights/10/messages/ESC?from=100.02&to=100.3")["groups"]
        self.assertEqual((group["id"], group["t"], group["fields"]["rpm"]), (0, [100.05, 100.3], [[1010, 1020]]))
        self.assertEqual(self.ready("/api/flights/10/messages/ESC?from=102&to=103")["groups"], [])
        with patch.object(message_series, "MAX_POINTS", 2):
            thinned = self.ready("/api/flights/10/messages/ESC?from=99.9&to=100.4")
        self.assertAlmostEqual(thinned["rate"], 4)
        self.assertEqual(thinned["groups"][0]["t"], [100.05, 100.3])

    def test_every_value_with_elements_and_servos(self):
        group, = self.ready("/api/flights/10/messages/GPS_INT?from=99&to=110")["groups"]
        self.assertEqual((group["id"], group["fields"]), (None, {"alt": [[1.5, 2.5]], "values": [[1, 3], [2, 4]]}))
        groups = self.ready("/api/flights/10/messages/SERVO_TELEMETRY?from=99&to=110")["groups"]
        self.assertEqual([(g["id"], g["t"]) for g in groups], [(0, [100.9, 102.0]), (1, [102.0])])

    def test_a_part_needs_two_times(self):
        for part in ("from=1", "to=2", "from=2&to=1", "from=a&to=2", "from=nan&to=2", "from=1&to=inf"):
            self.assertEqual(self.client.get("/api/flights/10/messages/ESC?" + part).status_code, 400, part)

    def test_spectrum_of_a_message(self):
        self.ready("/api/flights/10/messages")
        with patch.object(message_series.spectrum, "MIN_PIECE", 3):
            answer = self.ready("/api/flights/10/messages/ESC/spectrum?fields=amps,bat_volts&from=99.9&to=100.4")
        self.assertEqual([(g["id"], len(g["elements"])) for g in answer["groups"]], [(0, 1)])  # motor 1: one value
        self.assertEqual(self.ready("/api/flights/10/messages/ESC/spectrum?fields=rpm")["groups"], [])  # too few
        for part in ("", "?fields=rpm,nothing", "?fields=motor_id"):
            self.assertEqual(self.client.get("/api/flights/10/messages/ESC/spectrum" + part).status_code, 404, part)

    def test_second_time_from_the_stored_file(self):
        self.ready("/api/flights/10/messages/GPS_INT")
        self.ns["FASTREADER"] = "/nonexistent"
        self.assertEqual(self.client.get("/api/flights/10/messages/GPS_INT").status_code, 200)
        self.reader.path("sha", "GPS_INT").write_bytes(b"damaged")
        self.assertEqual(self.ready("/api/flights/10/messages/GPS_INT")["status"], "failed")
        every = self.reader.path("sha", "GPS_INT.npz")
        every.write_bytes(b"damaged")
        self.assertIsNone(self.reader.stored("sha", "GPS_INT.npz"))
        self.assertFalse(every.exists())
        self.reader.drop("sha")
        self.assertIsNone(self.reader.stored("sha"))

    def test_other_logs_and_unknown_names(self):
        self.assertEqual(self.client.get("/api/flights/20/messages").json["status"], "unsupported")
        self.assertEqual(self.client.get("/api/flights/20/messages/ESC").status_code, 404)
        self.ready("/api/flights/10/messages")
        self.assertEqual(self.client.get("/api/flights/10/messages/NOT_THERE").status_code, 404)

    def test_only_for_who_may_see_the_log(self):
        self.con.execute("DELETE FROM project_members")
        self.con.execute("UPDATE logs SET uploaded_by=1")
        self.con.execute("UPDATE users SET is_admin=0")
        self.con.commit()
        self.assertEqual(self.client.get("/api/flights/10/messages").status_code, 404)
        self.assertEqual(self.client.get("/api/flights/10/messages/ESC").status_code, 404)


class ReaderTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_one_read_for_two_requests_and_the_oldest_files_go(self):
        reader = message_series.Reader(self.folder, self.folder / "tmp", 1)
        self.addCleanup(reader.pool.shutdown)
        self.addCleanup(reader.ahead_pool.shutdown)
        go, reads = threading.Event(), []

        def read(progress):
            reads.append(1)
            go.wait(5)
            return {"A": [1]}
        self.assertEqual(reader.get("sha", "A", read)[1]["status"], "reading")
        self.assertEqual(reader.get("sha", "A", read)[1]["status"], "reading")
        go.set()
        reader.pool.submit(lambda: None).result()
        self.assertEqual((reader.get("sha", "A", read), len(reads)), (([1], None), 1))
        reader.get("sha", "B", lambda progress: {"B": [2]})
        reader.pool.submit(lambda: None).result()
        self.assertIsNone(reader.stored("sha", "A"))  # above max_bytes
        self.assertEqual(reader.stored("sha", "B"), [2])


if __name__ == "__main__":
    unittest.main()
