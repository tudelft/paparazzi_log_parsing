import io
import math
import struct
import tempfile
import unittest
import zipfile
from datetime import datetime
from pathlib import Path

from fleet import fleet
from logbook import mav_parse
from .test_historical import AppTests


def _tiny_ulog(path):
    """Armed PX4 log with GPS, attitude, commander text and a preflight warning."""
    t0 = 1_000_000
    utc0 = 1_784_621_695_000_000  # 2026-07-21-ish, microseconds
    fmt = [
        "vehicle_status:uint64_t timestamp;uint8_t arming_state;uint8_t nav_state;uint8_t system_id;"
        "uint8_t failsafe;uint8_t vehicle_type;",
        "vehicle_control_mode:uint64_t timestamp;bool flag_armed;",
        "vehicle_gps_position:uint64_t timestamp;double latitude_deg;double longitude_deg;"
        "float altitude_msl_m;uint64_t time_utc_usec;float vel_m_s;uint8_t fix_type;",
        "vehicle_attitude:uint64_t timestamp;float[4] q;",
        "battery_status:uint64_t timestamp;float voltage_v;",
    ]
    add = [(0, 1, "vehicle_status"), (0, 2, "vehicle_control_mode"),
           (0, 3, "vehicle_gps_position"), (0, 4, "vehicle_attitude"), (0, 5, "battery_status")]
    logged = [
        (t0, ord("6"), "[commander] Armed by RC"),
        (t0 + 1000, ord("4"), "[health_and_arming_checks] Preflight Fail: Compass 1 fault"),
        (t0 + 8_000_000, ord("6"), "[commander] Disarmed by landing"),
    ]
    samples = []
    q = (1.0, 0.0, 0.0, 0.0)
    for i, armed in ((0, 1), (1, 1), (2, 1), (8, 0)):
        tus = t0 + i * 1_000_000
        samples.append((1, struct.pack("<QBBBBB", tus, 2 if armed else 1, 3, 1, 0, 1)))
        samples.append((2, struct.pack("<Q?", tus, bool(armed))))
        lat, lon = 45.99 + i * 0.0002, 6.37 + i * 0.0002
        samples.append((3, struct.pack("<QddfQfB", tus, lat, lon, 10.0 + i, utc0 + i * 1_000_000, 5.0, 3)))
        samples.append((4, struct.pack("<Qffff", tus, *q)))
        samples.append((5, struct.pack("<Qf", tus, 16.2)))
    mav_parse.write_ulog(
        path, start_us=t0,
        info={"sys_name": "PX4", "sys_uuid": "deadbeefcafebabe", "ver_hw": "TEST_HW", "ver_sw": "abc123"},
        formats=fmt, add=add, logged=logged, samples=samples,
        tagged=[(t0 + 2_000_000, ord("3"), 7, "[navigator] Mission rejected")], changed=[("MPC_XY_VEL_MAX", 6.5)],
    )


def _tiny_ap_log(path):
    Path(path).write_text(
        "FMT, 128, 89, FMT, BBnNZ, Type,Length,Name,Format,Columns\n"
        "FMT, 129, 23, PARM, QNf, TimeUS,Name,Value\n"
        "FMT, 130, 50, MSG, QZ, TimeUS,Message\n"
        "FMT, 131, 9, ARM, QB, TimeUS,ArmState\n"
        "FMT, 132, 23, GPS, QBIHfff, TimeUS,Status,GMS,GWk,Lat,Lng,Alt\n"
        "FMT, 133, 20, ATT, Qfff, TimeUS,Roll,Pitch,Yaw\n"
        "FMT, 134, 25, BAT, QBfff, TimeUS,Inst,Volt,Curr,CurrTot\n"
        "PARM, 0, SYSID_THISMAV, 7\n"
        "MSG, 1000, ArduCopter V4.5.0\n"
        "MSG, 2000, PreArm: Compass not calibrated\n"
        "GPS, 3000000, 3, 123456, 2410, 45.99, 6.37, 12.0\n"
        "ATT, 3100000, 1.0, -2.0, 90.0\n"
        "ARM, 4000000, 1\n"
        "GPS, 5000000, 3, 125000, 2410, 45.9903, 6.3703, 25.0\n"
        "ATT, 5100000, 8.0, 3.0, 95.0\n"
        "BAT, 5200000, 0, 16.2, 21.5, 350\n"
        "ARM, 9000000, 0\n"
        "GPS, 9100000, 3, 129000, 2410, 45.9904, 6.3704, 12.5\n",
        encoding="ascii",
    )


def _navigation_ulog(path, *, gps=(), global_positions=(), local=(),
                     landed=((0, True), (2, False), (8, True)), armed=((0, True), (10, False))):
    formats = [
        "vehicle_control_mode:uint64_t timestamp;bool flag_armed;",
        "vehicle_land_detected:uint64_t timestamp;bool landed;",
        "vehicle_gps_position:uint64_t timestamp;double latitude_deg;double longitude_deg;"
        "float altitude_msl_m;uint8_t fix_type;uint8_t satellites_used;float eph;float epv;",
        "vehicle_global_position:uint64_t timestamp;double lat;double lon;float alt;"
        "float eph;float epv;bool dead_reckoning;uint8_t lat_lon_reset_counter;",
        "vehicle_local_position:uint64_t timestamp;float x;float y;float z;"
        "bool xy_valid;bool z_valid;float vx;float vy;float vz;bool v_xy_valid;bool v_z_valid;",
    ]
    add = [(0, i, fmt.split(":")[0]) for i, fmt in enumerate(formats, 1)]
    rows = [(1, struct.pack("<Q?", 1_000_000 + t * 1_000_000, on)) for t, on in armed]
    for msg_id, fmt, values in ((2, "<Q?", landed), (3, "<QddfBBff", gps),
                                (4, "<Qddfff?B", global_positions), (5, "<Qfff??fff??", local)):
        for t, *fields in values:
            rows.append((msg_id, struct.pack(fmt, 1_000_000 + t * 1_000_000, *fields)))
    rows.sort(key=lambda row: struct.unpack_from("<Q", row[1])[0])
    mav_parse.write_ulog(path, start_us=1_000_000, info={}, formats=formats, add=add, samples=rows, logged=[])


class PX4NavigationTests(unittest.TestCase):
    def parse(self, **kwargs):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "navigation.ulg"
            _navigation_ulog(path, **kwargs)
            return mav_parse.parse(path, path_rate=5)["aircraft"][0]["flights"]

    def test_land_detector_boundaries_and_first_good_fix_after_takeoff(self):
        flight = self.parse(gps=[(4, 52, 4, 10, 3, 12, 1, 2),
                                 (8, 52.00001, 4, 10, 3, 12, 1, 2)])[0]
        self.assertEqual(flight["takeoff"]["time_s"], 2)
        self.assertEqual(flight["landing"]["time_s"], 8)
        self.assertEqual(flight["duration_s"], 6)
        self.assertEqual(flight["takeoff"]["location"]["lat"], 52)  # first good fix within 30 s of takeoff
        self.assertEqual(flight["takeoff"]["gps"]["selected"], "later")
        self.assertIsNotNone(flight["landing"]["location"])

    def test_fresh_preceding_position_is_used_and_stale_landing_is_unknown(self):
        flight = self.parse(gps=[(1, 52, 4, 10, 3, 12, 1, 2)])[0]
        self.assertEqual(flight["takeoff"]["location"]["lat"], 52)
        self.assertIsNone(flight["landing"]["location"])
        self.assertIsNone(flight["path"][-1]["position"])

    def test_bad_gps_quality_is_rejected(self):
        for fix, sats, eph, epv in ((2, 12, 1, 2), (3, 4, 1, 2), (3, 12, 61, 2),
                                     (3, 12, 1, 78), (3, 12, float("nan"), 2)):
            with self.subTest(fix=fix, sats=sats, eph=eph, epv=epv):
                flight = self.parse(gps=[(1, 52, 4, 10, fix, sats, eph, epv)])[0]
                self.assertIsNone(flight["takeoff"]["location"])
                self.assertTrue(all(p["position"] is None for p in flight["path"]))

    def test_global_priority_does_not_mix_raw_gps_or_dead_reckoning(self):
        flight = self.parse(
            gps=[(t, 52.01, 4, 10, 3, 12, 1 if t >= 7 else 61, 2) for t in range(1, 10)],
            global_positions=[(3, 52, 4, 10, 1, 2, False, 0),
                              (5, 52, 4, 10, 1, 2, False, 0),
                              (6, 52, 4, 10, 1, 2, True, 0)])[0]
        self.assertEqual(flight["distance_m"], 0)
        positions = [p["position"]["lat"] for p in flight["path"] if p["position"]]
        self.assertIn(52, positions)
        self.assertNotIn(52.01, positions)
        # the estimator positions at 3 s and 5 s are the first/last good ones within 30 s of takeoff/landing
        self.assertEqual(flight["takeoff"]["location"]["lat"], 52)
        self.assertEqual(flight["landing"]["location"]["lat"], 52)
        self.assertEqual(flight["landing"]["gps"]["selected"], "earlier")

    def test_global_reset_does_not_add_distance(self):
        flight = self.parse(global_positions=[
            (1, 52, 4, 10, 1, 2, False, 0), (4, 53, 4, 10, 1, 2, False, 1),
            (7, 53, 4, 10, 1, 2, False, 1)])[0]
        self.assertEqual(flight["distance_m"], 0)

    def test_continuous_raw_gps_restores_endpoints_despite_sparse_estimator(self):
        flight = self.parse(
            gps=[(t, 52 + t * .00001, 4, 10, 3, 12, 1, 2) for t in range(11)],
            global_positions=[(4, 53, 4, 10, 1, 2, False, 0),
                              (6, 53, 4, 10, 1, 2, True, 1)])[0]
        self.assertAlmostEqual(flight["takeoff"]["location"]["lat"], 52.00002)
        self.assertAlmostEqual(flight["landing"]["location"]["lat"], 52.00008)
        self.assertTrue(all(52 <= p["position"]["lat"] < 52.001 for p in flight["path"]))
        self.assertGreater(flight["distance_m"], 5)
        self.assertLess(flight["distance_m"], 10)

    def test_raw_gps_gap_does_not_displace_estimator(self):
        flight = self.parse(
            gps=[(0, 53, 4, 10, 3, 12, 1, 2), (9, 53, 4, 10, 3, 12, 1, 2)],
            global_positions=[(t, 52, 4, 10, 1, 2, False, 0) for t in range(11)])[0]
        self.assertEqual(flight["takeoff"]["location"]["lat"], 52)
        self.assertEqual(flight["landing"]["location"]["lat"], 52)
        self.assertEqual(flight["distance_m"], 0)

    def test_invalid_global_coordinates_or_accuracy_are_not_replaced_with_raw_gps(self):
        for lat, lon, eph, epv in ((91, 4, 1, 2), (52, 181, 1, 2), (0, 0, 1, 2),
                                   (52, 4, 20, 2), (52, 4, 1, 30)):
            with self.subTest(lat=lat, lon=lon, eph=eph, epv=epv):
                flight = self.parse(
                    gps=[(7, 52, 4, 10, 3, 12, 1, 2)],
                    global_positions=[(1, lat, lon, 10, eph, epv, False, 0)])[0]
                self.assertIsNone(flight["takeoff"]["location"])
                self.assertEqual(flight["distance_m"], 0)

    def test_position_gap_does_not_bridge_distance(self):
        flight = self.parse(
            landed=[(0, True), (1, False), (10, True)],
            gps=[(1, 52, 4, 10, 3, 12, 1, 2), (8, 53, 4, 10, 3, 12, 1, 2)])[0]
        self.assertEqual(flight["distance_m"], 0)

    def test_invalid_local_axes_are_not_fabricated(self):
        flight = self.parse(local=[(1, 20000, 3000, -2, False, True, 99, 99, 1, False, True)])[0]
        ins = flight["takeoff"]["ins"]
        self.assertIsNone(ins["position_ned_m"]["north"])
        self.assertIsNone(ins["position_ned_m"]["east"])
        self.assertEqual(ins["position_ned_m"]["down"], -2)
        self.assertIsNone(ins["velocity_ned_ms"]["north"])
        self.assertIsNone(flight["assessment"]["metrics"]["max_speed_ms"])

    def test_armed_ground_recording_has_no_flights(self):
        self.assertEqual(self.parse(landed=[(0, True), (10, True)]), [])
        self.assertEqual(self.parse(armed=[(0, False), (10, False)]), [])

    def test_unfinished_airborne_recording_and_multiple_takeoffs(self):
        flights = self.parse(landed=[(0, True), (2, False), (4, True), (6, False), (8, True)])
        self.assertEqual([f["duration_s"] for f in flights], [2, 2])
        flights = self.parse(landed=[(0, True), (2, False)])
        self.assertEqual(flights[0]["duration_s"], 8)
        self.assertFalse(flights[0]["landed"])
        flights = self.parse(landed=[(0, True), (2, False), (10, False)], armed=[(0, True)])
        self.assertEqual(flights[0]["duration_s"], 8)
        self.assertFalse(flights[0]["landed"])
        flights = self.parse(landed=[])
        self.assertEqual(flights[0]["duration_s"], 10)


def _tiny_tlog(path, board=None, versions=(), board_at_us=20_000, extra=(), armed=True):
    """versions: (component ID, 64-bit uid) for AUTOPILOT_VERSION messages, in that order (MAVLink 1: no uid2), from
    30 ms; the board line at board_at_us. extra: (offset µs, system ID, component ID, build(mav) -> message)."""
    from pymavlink import mavutil

    mav = mavutil.mavlink.MAVLink(None, srcSystem=1, srcComponent=1)
    mav.robust_parsing = True
    chunks = []
    t0 = 1_784_621_695_000_000

    def add(offset_us, msg, sender=mav):
        chunks.append(struct.pack(">Q", t0 + offset_us) + msg.pack(sender))

    add(0, mav.heartbeat_encode(2, 3, 128 if armed else 0, 0, 4))
    add(10_000, mav.statustext_encode(6, b"ArduCopter ready"))
    if board:
        add(board_at_us, mav.statustext_encode(6, board))
    for i, (compid, uid) in enumerate(versions):
        sender = mavutil.mavlink.MAVLink(None, srcSystem=1, srcComponent=compid)
        add(30_000 + i * 1_000, mav.autopilot_version_encode(0, 0, 0, 0, 0, [0] * 8, [0] * 8, [0] * 8, 0, 0, uid), sender)
    add(1_000_000, mav.gps_raw_int_encode(t0, 3, 519900000, 43700000, 12000, 65535, 65535, 200, 0, 12))
    add(1_100_000, mav.attitude_encode(1100, 0.1, -0.05, 1.2, 0, 0, 0))
    add(2_000_000, mav.gps_raw_int_encode(t0 + 2_000_000, 3, 519903000, 43700300, 25000, 65535, 65535, 800, 0, 12))
    add(5_000_000, mav.heartbeat_encode(2, 3, 0, 0, 3))
    for offset_us, sysid, compid, build in extra:
        add(offset_us, build(mav), mavutil.mavlink.MAVLink(None, srcSystem=sysid, srcComponent=compid))
    chunks.sort(key=lambda c: c[:8])  # by time
    Path(path).write_bytes(b"".join(chunks))


class SniffTests(unittest.TestCase):
    def test_sniff_ulog_magic_and_paparazzi_xml(self):
        with tempfile.TemporaryDirectory() as d:
            ulg = Path(d) / "x.ulg"
            ulg.write_bytes(mav_parse.ULOG_MAGIC + b"\x00" * 20)
            self.assertEqual(mav_parse.sniff(ulg), mav_parse.LOG_PX4)
            xml = Path(d) / "ac.log"
            xml.write_text('<?xml version="1.0"?><protocol></protocol>')
            self.assertIsNone(mav_parse.sniff(xml))
            self.assertTrue(mav_parse.looks_paparazzi_xml(xml))
            ap = Path(d) / "flash.log"
            ap.write_text("FMT, 128, 89, FMT, BBnNZ, Type,Length,Name,Format,Columns\n")
            self.assertEqual(mav_parse.sniff(ap), mav_parse.LOG_AP)
            raw = Path(d) / "x.bin"
            raw.write_bytes(mav_parse.DF_HEAD + b"\x00" * 8)
            self.assertEqual(mav_parse.sniff(raw), mav_parse.LOG_AP)
            tlog = Path(d) / "link.tlog"
            tlog.write_bytes(struct.pack(">Q", 1) + b"\xfd" + b"\x00" * 20)
            self.assertEqual(mav_parse.sniff(tlog), mav_parse.LOG_TLOG)
            bf = Path(d) / "stock.bfl"
            bf.write_bytes(
                b"H Product:Blackbox flight data recorder by Nicholas Sherlock\n"
                b"H Data version:2\n"
                b"H Firmware type:Cleanflight\n"
                b"H Firmware revision:Betaflight 4.5.0\n")
            self.assertEqual(mav_parse.sniff(bf), mav_parse.LOG_BLACKBOX)
            self.assertEqual(mav_parse._blackbox_kind(mav_parse._blackbox_headers(bf)),
                             (mav_parse.LOG_BF, "Betaflight Blackbox"))
            indi = Path(d) / "indi.bbl"
            indi.write_bytes(
                b"H Product:Blackbox flight data recorder by Nicholas Sherlock\n"
                b"H Firmware revision:Indiflight 5.0.0\n")
            self.assertEqual(mav_parse.sniff(indi), mav_parse.LOG_BLACKBOX)
            self.assertEqual(mav_parse._blackbox_kind(mav_parse._blackbox_headers(indi))[0],
                             mav_parse.LOG_INDI)


class ParseTests(unittest.TestCase):
    def test_ulog_flights_path_and_all_messages(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "sample.ulg"
            _tiny_ulog(path)
            doc = mav_parse.parse(path, path_rate=2)
        self.assertEqual(doc["parser"]["name"], mav_parse.PARSER_NAME)
        self.assertEqual(doc["log"]["type"], mav_parse.LOG_PX4)
        ac = doc["aircraft"][0]
        self.assertIn("cafebabe", ac["name"].lower())
        self.assertNotIn("TEST_HW", ac["name"])
        self.assertTrue(ac["autopilot_versions"])
        self.assertGreaterEqual(len(ac["flights"]), 1)
        flight = ac["flights"][0]
        self.assertTrue(flight["path"])
        self.assertIsNotNone(flight["path"][0]["position"]["lat"])
        self.assertIsNotNone(flight["path"][0]["attitude"]["euler_deg"])
        texts = [m["text"] for m in ac["info_messages"]]
        # Only the logged text, with its level; data topics (vehicle_control_mode, …) are no messages.
        self.assertEqual(texts, ["[commander] Armed by RC",
                                 "[WARNING] [health_and_arming_checks] Preflight Fail: Compass 1 fault",
                                 "[ERROR] [navigator] Mission rejected", "[commander] Disarmed by landing"])
        changes = ac["settings_changes"]["timeline"]
        self.assertEqual([(c["var"], c["to"]) for c in changes], [("MPC_XY_VEL_MAX", 6.5)])
        self.assertTrue(ac["preflight_checks"])
        self.assertGreater(ac["info_messages"][0]["time_s"] or 0, -0.001)

    def test_ardupilot_text_log_messages_and_arming(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "flash.log"
            _tiny_ap_log(path)
            doc = mav_parse.parse(path, path_rate=1)
        ac = doc["aircraft"][0]
        self.assertEqual(doc["log"]["type"], mav_parse.LOG_AP)
        # Only the MSG text; ARM, PARM, GPS, ATT and BAT stay data (PARM: setting changes).
        self.assertEqual([m["text"] for m in ac["info_messages"]],
                         ["ArduCopter V4.5.0", "PreArm: Compass not calibrated"])
        self.assertEqual([(c["var"], c["to"]) for c in ac["settings_changes"]["timeline"]], [("SYSID_THISMAV", 7.0)])
        self.assertTrue(ac["preflight_checks"])
        self.assertGreaterEqual(len(ac["flights"]), 1)
        self.assertTrue(any(p.get("position") for p in ac["flights"][0]["path"]))
        battery = [p for p in ac["flights"][0]["path"] if "battery_current_a" in p]
        self.assertTrue(battery)
        self.assertAlmostEqual(battery[0]["battery_current_a"], 21.5)
        self.assertAlmostEqual(battery[0]["battery_charge_ah"], 0.35)

    def test_ardupilot_board_id_from_the_boot_line(self):
        """The flight controller's unique ID links the log to its aircraft, not the name (ArduPilot-<SYSID>)."""
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "flash.log"
            _tiny_ap_log(path)
            doc = mav_parse.parse(path, path_rate=1)
            self.assertIsNone(doc["aircraft"][0]["mcu_uid"])  # no boot line: no board ID
            text = path.read_text().replace("MSG, 1000, ArduCopter V4.5.0\n",
                                            "MSG, 1000, ArduCopter V4.5.0\nMSG, 1100, CubeOrangePlus 0042003D 30325114 33383839\n")
            path.write_text(text)
            ac = mav_parse.parse(path, path_rate=1)["aircraft"][0]
        self.assertEqual(ac["name"], "ArduPilot-7")
        self.assertEqual(ac["mcu_uid"], "0042003d3032511433383839")
        self.assertIn("CubeOrangePlus 0042003D 30325114 33383839", ac["autopilot_versions"])

    def test_board_id_helpers(self):
        self.assertEqual(mav_parse.ap_board_id("CubeOrange 00300032 32385111 31393631"), ("CubeOrange", "003000323238511131393631"))
        for text in ("ArduCopter V4.5.7 (2a3dc4b7)", "ChibiOS: 6a85082c", "Cube 00000000 00000000 00000000", "Cube 0042003d 30325114 33383839"):
            self.assertIsNone(mav_parse.ap_board_id(text), text)
        raw = struct.pack("<III", 0x0042003D, 0x30325114, 0x33383839) + bytes(6)
        self.assertEqual(mav_parse.mavlink_uid_board_id(list(raw)), "0042003d3032511433383839")  # same as the boot line
        self.assertEqual(mav_parse.mavlink_uid_board_id([0] * 18, 0x1234), "0000000000001234")
        self.assertIsNone(mav_parse.mavlink_uid_board_id([0] * 18, 0))
        self.assertIsNone(mav_parse.mavlink_uid_board_id(None))

    def test_tlog_board_id_from_statustext(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "link.tlog"
            _tiny_tlog(path, board=b"CubeOrangePlus 0042003D 30325114 33383839")
            ac = mav_parse.parse(path, path_rate=1)["aircraft"][0]
        self.assertEqual(ac["mcu_uid"], "0042003d3032511433383839")

    def test_tlog_96_bit_board_id_beats_an_earlier_64_bit_uid(self):
        """A uid-only AUTOPILOT_VERSION (MAVLink 1) before the boot line: the boot line's ID, as in the .bin."""
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "link.tlog"
            _tiny_tlog(path, board=b"CubeOrangePlus 0042003D 30325114 33383839", board_at_us=40_000,
                       versions=[(1, 0x1111222233334444)])
            ac = mav_parse.parse(path, path_rate=1)["aircraft"][0]
        self.assertEqual(ac["mcu_uid"], "0042003d3032511433383839")

    def test_tlog_name_and_board_of_the_vehicle_not_the_ground_station_or_another_vehicle(self):
        """The ground station's own heartbeat (system 255) last in the tlog does not name it; a second vehicle's board
        is not given to the recording named after the first."""
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "link.tlog"
            _tiny_tlog(path, extra=[
                (25_000, 2, 1, lambda mav: mav.autopilot_version_encode(0, 0, 0, 0, 0, [0] * 8, [0] * 8, [0] * 8, 0, 0, 0x2222)),
                (26_000, 2, 1, lambda mav: mav.heartbeat_encode(2, 3, 0, 0, 3)),
                (6_000_000, 255, 190, lambda mav: mav.heartbeat_encode(6, 8, 0, 0, 4))])
            ac = mav_parse.parse(path, path_rate=1)["aircraft"][0]
        self.assertEqual(ac["name"], "MAVLink-1")  # the last autopilot message is from system 1
        self.assertIsNone(ac["mcu_uid"])  # only vehicle 2 sent a board ID

    def test_tlog_board_id_only_from_the_autopilot_component(self):
        """A gimbal or companion computer with the same system ID sends its own AUTOPILOT_VERSION: not the board ID."""
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "link.tlog"
            _tiny_tlog(path, versions=[(154, 0x1111222233334444), (1, 0x0042003D30325114)])
            ac = mav_parse.parse(path, path_rate=1)["aircraft"][0]
        self.assertEqual(ac["mcu_uid"], "0042003d30325114")

    def test_tlog_heartbeats_of_the_ground_station_gimbal_or_another_vehicle_do_not_split_the_flight(self):
        armed = lambda mav: mav.heartbeat_encode(2, 3, 128, 0, 4)  # noqa: E731
        never_armed = lambda mav: mav.heartbeat_encode(6, 8, 0, 0, 4)  # noqa: E731
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "link.tlog"
            _tiny_tlog(path, extra=[beat for i in range(1, 5) for beat in (
                (i * 1_000_000, 1, 1, armed), (i * 1_000_000 + 200_000, 255, 190, never_armed),
                (i * 1_000_000 + 300_000, 1, 154, never_armed), (i * 1_000_000 + 400_000, 2, 1, never_armed))]
                + [(5_500_000, 1, 1, never_armed)])
            flights = mav_parse.parse(path, path_rate=1)["aircraft"][0]["flights"]
            self.assertEqual(len(flights), 1)
            # QGroundControl always says it is armed; the vehicle disarmed at 5 s
            _tiny_tlog(path, extra=[(i * 1_000_000 + 200_000, 255, 190, armed) for i in range(8)]
                       + [(i * 1_000_000, 1, 1, never_armed) for i in range(6, 8)])
            flights = mav_parse.parse(path, path_rate=1)["aircraft"][0]["flights"]
        self.assertEqual([round(f["duration_s"]) for f in flights], [5])

    def test_a_tlog_in_which_the_vehicle_was_never_armed_has_no_flights(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "link.tlog"
            _tiny_tlog(path, armed=False, extra=[  # QGroundControl always says it is armed
                (i * 1_000_000 + 200_000, 255, 190, lambda mav: mav.heartbeat_encode(6, 8, 128, 0, 4)) for i in range(8)])
            ac = mav_parse.parse(path, path_rate=1)["aircraft"][0]
        self.assertEqual((ac["name"], ac["flights"]), ("MAVLink-1", []))
        self.assertIn("ArduCopter ready", [m["text"] for m in ac["info_messages"]])

    def test_tlog_statustext_and_heartbeat_arming(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "link.tlog"
            _tiny_tlog(path, extra=[(3_000_000, 1, 1, lambda mav: mav.statustext_encode(4, b"Battery low")),
                                    (4_000_000, 1, 1, lambda mav: mav.statustext_encode(2, b"Crash: Disarming"))])
            doc = mav_parse.parse(path, path_rate=1)
        ac = doc["aircraft"][0]
        self.assertEqual(doc["log"]["type"], mav_parse.LOG_TLOG)
        # Only STATUSTEXT, with its severity; heartbeats, GPS and attitude stay data.
        self.assertEqual([m["text"] for m in ac["info_messages"]],
                         ["ArduCopter ready", "[WARNING] Battery low", "[CRITICAL] Crash: Disarming"])
        self.assertGreaterEqual(len(ac["flights"]), 1)


class BlackboxParseTests(unittest.TestCase):
    def test_stock_and_indiflight_csv_mapping(self):
        path = Path("stock.bfl")
        headers = {
            "Product": "Blackbox flight data recorder by Nicholas Sherlock",
            "Firmware revision": "Betaflight 4.5.0",
            "Log start datetime": "2026-01-02T12:00:00Z",
            "Craft name": "Quad",
            "motorOutput": "158,2048",
        }
        rows = [
            {"time": "1000", "flightModeFlags": "1", "GPS_coord[0]": "45.99",
             "GPS_coord[1]": "6.37", "GPS_numSat": "10", "GPS_altitude": "12",
             "GPS_speed": "250", "vbatLatest": "2511", "motor[0]": "1000",
             "quat[0]": "8127", "quat[1]": "0", "quat[2]": "0", "quat[3]": "0"},
            {"time": "2001000", "flightModeFlags": "1", "GPS_coord[0]": "45.9902",
             "GPS_coord[1]": "6.3702", "GPS_numSat": "10", "GPS_altitude": "20",
             "GPS_speed": "400", "vbatLatest": "2500", "motor[0]": "1200",
             "quat[0]": "8127", "quat[1]": "0", "quat[2]": "0", "quat[3]": "0"},
            {"time": "3001000", "flightModeFlags": "0", "GPS_coord[0]": "45.9902",
             "GPS_coord[1]": "6.3702", "GPS_numSat": "10", "GPS_altitude": "12",
             "GPS_speed": "0", "vbatLatest": "2490", "motor[0]": "158",
             "quat[0]": "8127", "quat[1]": "0", "quat[2]": "0", "quat[3]": "0"},
        ]
        doc = mav_parse._blackbox_document(path, "abc", 100, headers, rows, path_rate=1)
        self.assertEqual(doc["parser"]["name"], mav_parse.BLACKBOX_PARSER_NAME)
        self.assertEqual(doc["parser"]["version"], mav_parse.BLACKBOX_PARSER_VERSION)
        self.assertEqual(doc["log"]["type"], mav_parse.LOG_BF)
        ac = doc["aircraft"][0]
        self.assertEqual(ac["name"], "Quad")
        self.assertGreaterEqual(len(ac["flights"]), 1)
        flight = ac["flights"][0]
        self.assertTrue(any(p.get("position") and p["position"]["lat"] for p in flight["path"]))
        self.assertAlmostEqual(flight["path"][0]["battery_voltage_v"], 25.11)
        self.assertAlmostEqual(flight["path"][0]["groundspeed_ms"], 2.5)
        self.assertAlmostEqual(flight["path"][0]["actuators"][0], (1000 - 158) / (2048 - 158), places=3)
        indi_headers = dict(headers, **{"Firmware revision": "Indiflight 5.0.0", "Craft name": ""})
        indi_rows = [{**row, "ekf_pos[0]": "1500", "ekf_pos[1]": "-2000", "ekf_pos[2]": "3000"} for row in rows]
        indi = mav_parse._blackbox_document(Path("LOG00031.BFL"), "def", 100, indi_headers, indi_rows, 1)
        self.assertEqual(indi["log"]["type"], mav_parse.LOG_INDI)
        self.assertEqual(indi["aircraft"][0]["name"], "LOG00031")
        ins = indi["aircraft"][0]["flights"][0]["path"][0]["ins"]["position_ned_m"]
        self.assertAlmostEqual(ins["north"], 1.5)
        self.assertAlmostEqual(ins["east"], -2.0)
        self.assertAlmostEqual(ins["down"], 3.0)

    def test_wrapped_ekf_pos_falls_back_to_pos_and_signed_gps_alt(self):
        headers = {
            "Product": "Blackbox flight data recorder by Nicholas Sherlock",
            "Firmware revision": "Indiflight 5.0.0",
            "Log start datetime": "2026-01-02T12:00:00Z",
            "Craft name": "Quad",
        }
        rows = [
            {"time": "0", "flightModeFlags": "1", "GPS_coord[0]": "52.16",
             "GPS_coord[1]": "4.41", "GPS_numSat": "12", "GPS_altitude": "4294967262",
             "baroAlt": "-3400", "ekf_pos[0]": "-32000", "ekf_pos[1]": "100",
             "ekf_pos[2]": "32000", "pos[0]": "1000", "pos[1]": "2000", "pos[2]": "-22000"},
            {"time": "1000000", "flightModeFlags": "1", "GPS_coord[0]": "52.1601",
             "GPS_coord[1]": "4.4101", "GPS_numSat": "12", "GPS_altitude": "200",
             "baroAlt": "2230", "ekf_pos[0]": "32000", "ekf_pos[1]": "-100",
             "ekf_pos[2]": "-32000", "pos[0]": "1100", "pos[1]": "2100", "pos[2]": "-22450"},
        ]
        doc = mav_parse._blackbox_document(Path("LOG00039.BFL"), "x", 100, headers, rows, 1)
        path = doc["aircraft"][0]["flights"][0]["path"]
        ins = path[0]["ins"]["position_ned_m"]
        self.assertAlmostEqual(ins["north"], 1.0)
        self.assertAlmostEqual(ins["east"], 2.0)
        self.assertAlmostEqual(ins["down"], -22.0)
        self.assertAlmostEqual(path[0]["position"]["baro_alt_m"], -34.0)
        self.assertAlmostEqual(path[0]["position"]["gps_alt_m"], -34.0)
        self.assertIsNone(path[1]["position"]["gps_alt_m"])

    def test_ekf_range_without_jump_keeps_ekf_and_motor_output(self):
        headers = {
            "Product": "Blackbox flight data recorder by Nicholas Sherlock",
            "Firmware revision": "Indiflight 5.0.0",
            "Log start datetime": "2026-01-02T12:00:00Z",
            "Craft name": "Quad",
            "motorOutput": "0,1000",
        }
        rows = [
            {"time": str(i * 1_000_000), "flightModeFlags": "1", "motor[0]": "500",
             "ekf_pos[0]": str(v), "ekf_pos[1]": "0", "ekf_pos[2]": "0",
             "pos[0]": "1000", "pos[1]": "0", "pos[2]": "0"}
            for i, v in enumerate((-35000, -10000, 10000, 35000))
        ]
        doc = mav_parse._blackbox_document(Path("wide.BFL"), "x", 100, headers, rows, 1)
        norths = [p["ins"]["position_ned_m"]["north"] for p in doc["aircraft"][0]["flights"][0]["path"]]
        self.assertAlmostEqual(norths[0], -35.0)
        self.assertAlmostEqual(norths[-1], 35.0)
        self.assertAlmostEqual(doc["aircraft"][0]["flights"][0]["path"][0]["actuators"][0], 0.5)

    def test_indoor_indiflight_flight_is_assessed_from_local_position(self):
        headers = {
            "Product": "Blackbox flight data recorder by Nicholas Sherlock",
            "Firmware revision": "Indiflight 5.0.0",
            "Log start datetime": "2026-01-02T12:00:00Z",
            "Craft name": "Quad",
        }
        rows = [  # no GPS: 10 s, climbs 4 m, moves 5 m north at up to 3 m/s
            {"time": str(i * 1_000_000), "flightModeFlags": "1", "ekf_pos[0]": str(i * 500), "ekf_pos[1]": "10",
             "ekf_pos[2]": str(-400 * i), "ekf_vel[0]": "300" if 0 < i < 10 else "0", "ekf_vel[1]": "0", "ekf_vel[2]": "-40"}
            for i in range(11)
        ]
        flight = mav_parse._blackbox_document(Path("indoor.BFL"), "x", 100, headers, rows, 1)["aircraft"][0]["flights"][0]
        metrics = flight["assessment"]["metrics"]
        self.assertEqual(flight["assessment"]["verdict"], "flight")
        self.assertAlmostEqual(metrics["ins_up_range_m"], 4.0)
        self.assertAlmostEqual(metrics["gps_horizontal_m"], 5.0)
        self.assertAlmostEqual(metrics["max_speed_ms"], 3.0)

    def test_state_flags_arm_when_box_is_off(self):
        headers = {
            "Product": "Blackbox flight data recorder by Nicholas Sherlock",
            "Firmware revision": "Betaflight 4.5.0",
            "Log start datetime": "2026-01-02T12:00:00Z",
            "Craft name": "Quad",
        }
        rows = [
            {"time": "0", "flightModeFlags": "0", "stateFlags": "1",
             "GPS_coord[0]": "45.99", "GPS_coord[1]": "6.37", "GPS_numSat": "10"},
            {"time": "2000000", "flightModeFlags": "0", "stateFlags": "0",
             "GPS_coord[0]": "45.9902", "GPS_coord[1]": "6.3702", "GPS_numSat": "10"},
        ]
        doc = mav_parse._blackbox_document(Path("arm.bfl"), "x", 100, headers, rows, 1)
        self.assertGreaterEqual(len(doc["aircraft"][0]["flights"]), 1)
        self.assertAlmostEqual(doc["aircraft"][0]["flights"][0]["duration_s"], 2.0)

    @unittest.skipUnless(Path(mav_parse.blackbox_decode_bin()).is_file(), "blackbox_decode not built")
    def test_tiny_indiflight_file(self):
        path = Path(__file__).parent / "fixtures" / "blackbox_tiny.bfl"
        doc = mav_parse.parse(path, path_rate=5)
        self.assertEqual(doc["log"]["type"], mav_parse.LOG_INDI)
        self.assertTrue(doc["aircraft"][0]["flights"])
        self.assertTrue(any("Indiflight" in (m["text"] or "") for m in doc["aircraft"][0]["info_messages"]))
        self.assertEqual(doc["parser"]["name"], mav_parse.BLACKBOX_PARSER_NAME)

    def test_headers_at_log_offset(self):
        first = (b"H Product:Blackbox flight data recorder by Nicholas Sherlock\n"
                 b"H Log start datetime:2026-01-01T00:00:00Z\n"
                 b"H motorOutput:158,2048\nI\n")
        second = (b"H Product:Blackbox flight data recorder by Nicholas Sherlock\n"
                  b"H Log start datetime:2026-01-01T01:00:00Z\n"
                  b"H motorOutput:0,1000\nI\n")
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "two.bfl"
            path.write_bytes(first + second)
            h0 = mav_parse._blackbox_headers(path, 0)
            h1 = mav_parse._blackbox_headers(path, len(first))
        self.assertEqual(h0["motorOutput"], "158,2048")
        self.assertEqual(h1["motorOutput"], "0,1000")
        self.assertEqual(h0["Log start datetime"], "2026-01-01T00:00:00Z")
        self.assertEqual(h1["Log start datetime"], "2026-01-01T01:00:00Z")

    @unittest.skipUnless(Path(mav_parse.blackbox_decode_bin()).is_file(), "blackbox_decode not built")
    def test_concatenated_file_decodes_each_log(self):
        src = Path(__file__).parent / "fixtures" / "blackbox_tiny.bfl"
        stamp = b"H Log start datetime:2026-10-29T16:45:12.347+00:00"
        later = b"H Log start datetime:2026-10-29T17:45:12.347+00:00"
        raw = src.read_bytes()
        self.assertIn(stamp, raw)
        with tempfile.TemporaryDirectory() as d:
            two = Path(d) / "two.bfl"
            two.write_bytes(raw + raw.replace(stamp, later, 1))
            doc = mav_parse.parse(two, path_rate=5)
        flights = doc["aircraft"][0]["flights"]
        self.assertGreaterEqual(len(flights), 2)
        self.assertAlmostEqual(
            datetime.fromisoformat(flights[1]["takeoff"]["utc"].replace("Z", "+00:00")).timestamp()
            - datetime.fromisoformat(flights[0]["takeoff"]["utc"].replace("Z", "+00:00")).timestamp(),
            3600, delta=120)
        self.assertTrue(any("Log 2 Log start datetime:" in (m["text"] or "")
                            and "2026-10-29T17:45:12.347" in (m["text"] or "")
                            for m in doc["aircraft"][0]["info_messages"]))

    @unittest.skipUnless(Path(mav_parse.blackbox_decode_bin()).is_file(), "blackbox_decode not built")
    def test_decoder_hang_times_out(self):
        src = Path(__file__).parent / "fixtures" / "blackbox_tiny.bfl"
        with tempfile.TemporaryDirectory() as d:
            hang = Path(d) / "hang"
            hang.write_text("#!/bin/sh\nexec sleep 30\n")
            hang.chmod(0o755)
            old = mav_parse.BLACKBOX_DECODE_TIMEOUT_S
            mav_parse.BLACKBOX_DECODE_TIMEOUT_S = 0.2
            try:
                with self.assertRaises(RuntimeError) as ctx:
                    list(mav_parse._iter_blackbox_csv(src, str(hang)))
            finally:
                mav_parse.BLACKBOX_DECODE_TIMEOUT_S = old
        self.assertIn("timed out", str(ctx.exception).lower())


class UploadGroupingTests(AppTests):
    def post_files(self, names_and_bytes):
        files = [(io.BytesIO(data), name) for name, data in names_and_bytes]
        names = [name for name, _ in names_and_bytes]
        response = self.client.post("/api/upload", data={"names": names, "files": files})
        response.request.input_stream.close()
        return response

    def test_ulg_is_accepted_and_paparazzi_pair_still_is(self):
        with tempfile.TemporaryDirectory() as d:
            ulg = Path(d) / "one.ulg"
            _tiny_ulog(ulg)
            r = self.post_files([("one.ulg", ulg.read_bytes())])
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(r.json["results"][0]["status"], "accepted")
        pair = self.post_files([("ac.data", b"payload"), ("ac.log", b"<protocol/>")])
        self.assertEqual(pair.json["results"][0]["status"], "accepted")
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM ingest").fetchone()[0], 2)

    def test_orphan_paparazzi_log_rejected_after_ingest_sniff(self):
        r = self.post_files([("lonely.log", b'<?xml version="1.0"?><protocol></protocol>')])
        self.assertEqual(r.json["results"][0]["status"], "accepted")
        iid = r.json["results"][0]["ingest_id"]
        row = self.con.execute("SELECT * FROM ingest WHERE id=?", (iid,)).fetchone()
        self.ns["ingest_pair"](self.con, row)
        got = self.con.execute("SELECT status, error FROM ingest WHERE id=?", (iid,)).fetchone()
        self.assertEqual(got["status"], "rejected")
        self.assertIn("matching .data", got["error"])

    def test_zip_with_pair_and_ulg(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("ac.data", b"payload")
            z.writestr("ac.log", b"<protocol/>")
            with tempfile.TemporaryDirectory() as d:
                ulg = Path(d) / "q.ulg"
                _tiny_ulog(ulg)
                z.writestr("q.ulg", ulg.read_bytes())
        r = self.post_files([("mix.zip", buf.getvalue())])
        self.assertEqual(r.json["results"][0]["status"], "accepted")
        iid = r.json["results"][0]["ingest_id"]
        row = self.con.execute("SELECT * FROM ingest WHERE id=?", (iid,)).fetchone()
        self.ns["explode_zip"](self.con, row)
        kinds = {r["kind"] for r in self.con.execute("SELECT kind, name FROM ingest WHERE id!=?", (iid,))}
        names = {r["name"] for r in self.con.execute("SELECT name FROM ingest WHERE id!=?", (iid,))}
        self.assertIn("pair", kinds)
        self.assertIn("file", kinds)
        self.assertTrue(any(n.endswith(".ulg") for n in names))

    def test_bfl_is_accepted_and_zipped(self):
        header = b"H Product:Blackbox flight data recorder by Nicholas Sherlock\nH Data version:2\n"
        r = self.post_files([("LOG00031.BFL", header)])
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(r.json["results"][0]["status"], "accepted")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("inside.bbl", header)
        zipped = self.post_files([("logs.zip", buf.getvalue())])
        iid = zipped.json["results"][0]["ingest_id"]
        row = self.con.execute("SELECT * FROM ingest WHERE id=?", (iid,)).fetchone()
        self.ns["explode_zip"](self.con, row)
        names = {r["name"] for r in self.con.execute("SELECT name FROM ingest WHERE id!=?", (iid,))}
        self.assertTrue(any(n.lower().endswith(".bbl") for n in names))


class FleetLinkTests(AppTests):
    def fleet(self):
        """fleet_payload as an administrator sees it (it reads the signed-in user)."""
        from flask import g
        with self.app.test_request_context():
            g.user = self.con.execute("SELECT * FROM users WHERE is_admin=1 ORDER BY id").fetchone()
            return fleet.fleet_payload(self.con, include_unlinked=True)

    def test_unique_folder_links_and_later_logs_use_board_id(self):
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Alpha Ranger 1600','TUD00904','now')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES (1,'Ranger 1600/a.ulg','aa','a.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (1, 1, 'standard_plane 003e003d')")
        self.con.commit()
        self.ns["link_log_aircraft"](self.con, 1)
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=1").fetchone()[0], 10)
        aliases = {r[0] for r in self.con.execute("SELECT alias FROM drone_aliases WHERE drone_id=10")}
        self.assertIn("standard_plane 003e003d", aliases)
        self.assertIn("003e003d", aliases)
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES (2,'a.ulg','bb','b.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (2, 1, 'standard_plane 003e003d')")
        self.ns["link_log_aircraft"](self.con, 2)
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=2").fetchone()[0], 10)

    def test_generic_quad_folder_does_not_pick_a_fleet_quad(self):
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Alpha Quad','TUD00903','now')")
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (11,'Bravo Quad','TUD00901','now')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES (1,'Quadrotor/a.ulg','aa','a.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (1, 1, 'quad_x 00500040')")
        self.con.commit()
        self.ns["link_log_aircraft"](self.con, 1)
        self.assertIsNone(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=1").fetchone()[0])
        payload = self.fleet()
        row = next(e for e in payload["unlinked"] if e["name"] == "quad_x 00500040")
        self.assertEqual(row["count"], 1)
        self.assertEqual(row["folders"], ["Quadrotor"])
        self.assertIn("00500040", row["board_ids"])
        self.assertEqual(row["candidates"], [])
        self.assertEqual(row.get("names") or [row["name"]], ["quad_x 00500040"])

    def test_unlinked_groups_same_board_id(self):
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Alpha Quad','TUD00903','now')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES (1,'Quadrotor/a.ulg','aa','a.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (1, 1, 'quad_x 00500040')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES (2,'Quadrotor/b.ulg','bb','b.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (2, 1, 'airframe_1001 00500040')")
        self.con.commit()
        payload = self.fleet()
        rows = [e for e in payload["unlinked"] if "00500040" in (e.get("board_ids") or [])]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["count"], 2)
        self.assertEqual(set(rows[0]["names"]), {"quad_x 00500040", "airframe_1001 00500040"})

    def test_linking_unlinked_board_id_covers_later_logs(self):
        self.sign_in(1)
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Alpha Quad','TUD00903','now')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES (1,'Quadrotor/a.ulg','aa','a.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (1, 1, 'quad_x 00500040')")
        self.con.commit()
        r = self.client.post("/api/admin/drone-aliases", json={"drone_id": 10, "alias": "quad_x 00500040"})
        self.assertEqual(r.status_code, 200, r.json)
        aliases = {row[0] for row in self.con.execute("SELECT alias FROM drone_aliases WHERE drone_id=10")}
        self.assertIn("quad_x 00500040", aliases)
        self.assertIn("00500040", aliases)
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=1").fetchone()[0], 10)
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES (2,'lonely.ulg','bb','b.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (2, 1, 'quad_x 00500040')")
        self.ns["link_log_aircraft"](self.con, 2)
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=2").fetchone()[0], 10)

    def test_nested_unique_folder_links_and_skips_log_filename_alias(self):
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Modular Hex 1','TUD00905','now')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) "
            "VALUES (1,'Modular Hex 1/2026-10-13/LOG00030.BFL','aa','a.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (1, 1, 'LOG00030')")
        self.con.commit()
        self.ns["link_log_aircraft"](self.con, 1)
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=1").fetchone()[0], 10)
        aliases = {r[0] for r in self.con.execute("SELECT alias FROM drone_aliases WHERE drone_id=10")}
        self.assertNotIn("LOG00030", aliases)
        payload = self.fleet()
        self.assertFalse(any(e["name"] == "LOG00030" for e in payload["unlinked"]))

    def test_nested_generic_folder_does_not_pick_a_fleet_quad(self):
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Alpha Quad','TUD00903','now')")
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (11,'Bravo Quad','TUD00901','now')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) "
            "VALUES (1,'Quadrotor/2026-10-13/a.ulg','aa','a.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (1, 1, 'quad_x 00500040')")
        self.con.commit()
        self.ns["link_log_aircraft"](self.con, 1)
        self.assertIsNone(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=1").fetchone()[0])
        payload = self.fleet()
        row = next(e for e in payload["unlinked"] if e["name"] == "quad_x 00500040")
        self.assertEqual(row["folders"], ["Quadrotor"])
        self.assertEqual(row["candidates"], [])

    def test_ambiguous_inner_folder_still_uses_unique_outer_folder(self):
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (9,'Quad 1','TUD00902','now')")
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Quad 2','TUD00903','now')")
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (11,'Modular Hex 1','TUD00905','now')")
        self.assertEqual(len(self.ns["matching_drones_for_folder"](self.con, "Quad")), 2)
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) "
            "VALUES (1,'Modular Hex 1/Quad/a.ulg','aa','a.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (1, 1, 'quad_x 00500040')")
        self.con.commit()
        self.ns["link_log_aircraft"](self.con, 1)
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=1").fetchone()[0], 11)

    def test_deepest_unique_folder_wins_over_outer_unique_folder(self):
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'DarkO 2','TUD00906','now')")
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (11,'Modular Hex 1','TUD00905','now')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) "
            "VALUES (1,'DarkO 2/Modular Hex 1/a.ulg','aa','a.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (1, 1, 'LOG00001')")
        self.con.commit()
        self.ns["link_log_aircraft"](self.con, 1)
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=1").fetchone()[0], 11)

    def add_log(self, log_id, name, log_type, ac_name="LOG00001", drone_id=None):
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,log_type) "
                         "VALUES (?,?,?,'a.gz','done','now',?)", (log_id, name, f"sha{log_id}", log_type))
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name, drone_id) VALUES (?, 1, ?, ?)", (log_id, ac_name, drone_id))
        self.con.commit()

    def drone_of_log(self, log_id):
        return self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=?", (log_id,)).fetchone()[0]

    def test_folder_guess_skips_an_aircraft_that_flies_another_autopilot(self):
        """Aircraft do not switch autopilots: a PX4 log in a folder named after a Paparazzi aircraft is not its."""
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Modular Hex 1','TUD00905','now')")
        self.add_log(5, 'old/hex_SD.data', 'onboard_sd', 'Hex', drone_id=10)
        self.add_log(1, 'Modular Hex 1/a.ulg', 'px4_ulog', drone_id=10)  # linked earlier by that folder
        self.ns["link_log_aircraft"](self.con, 1)
        self.assertIsNone(self.drone_of_log(1))  # its own earlier link does not count as flying PX4
        self.add_log(2, 'Modular Hex 1/b.BFL', None, 'LOG00002')  # a legacy log without a type is a Paparazzi one
        self.ns["link_log_aircraft"](self.con, 2)
        self.assertEqual(self.drone_of_log(2), 10)

    def test_folder_guess_picks_the_one_aircraft_of_the_same_autopilot(self):
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (9,'Quad 1','TUD00902','now')")
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Quad 2','TUD00903','now')")
        self.add_log(5, 'q1.ulg', 'px4_ulog', 'Q1', drone_id=9)
        self.add_log(6, 'q2.bin', 'ardupilot', 'Q2', drone_id=10)
        self.add_log(1, 'Quad/a.ulg', 'px4_ulog')
        self.ns["link_log_aircraft"](self.con, 1)
        self.assertEqual(self.drone_of_log(1), 9)
        self.add_log(2, 'Quad/b.tlog', 'mavlink_tlog')  # a tlog may be either: still both match, no guess
        self.ns["link_log_aircraft"](self.con, 2)
        self.assertIsNone(self.drone_of_log(2))
        payload = self.fleet()
        self.assertEqual({d["id"]: d["autopilots"] for d in payload["drones"] if d["id"] in (9, 10)},
                         {9: ["PX4"], 10: ["ArduPilot"]})
        row = next(e for e in payload["unlinked"] if e["name"] == "LOG00001")
        self.assertEqual(row["autopilots"], [])  # only the tlog is still unlinked under that name

    def test_startup_relink_picks_up_nested_folder_uploads(self):
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'Modular Hex 1','TUD00905','now')")
        self.con.execute(
            "INSERT INTO drones(id,name,unique_id,created_at) VALUES (11,'DarkO 2','TUD00906','now')")
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES "
            "(1,'Modular Hex 1/2026-10-13/LOG00030.BFL','aa','a.gz','done','now'),"
            "(2,'DarkO 2/a.data','bb','b.gz','done','now')")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name, drone_id) VALUES (1, 1, 'LOG00030', NULL)")
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name, drone_id) VALUES (2, 5, 'DarkO 2', 11)")
        self.con.commit()
        self.ns["relink_unlinked_aircraft"](self.con)
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=1").fetchone()[0], 10)
        self.assertEqual(self.con.execute("SELECT drone_id FROM aircraft WHERE log_id=2").fetchone()[0], 11)


class DistanceHelperTests(unittest.TestCase):
    def test_haversine_nearby(self):
        m = mav_parse._haversine_m(45.99, 6.37, 45.9903, 6.3703)
        self.assertTrue(20 < m < 80)
        self.assertTrue(math.isfinite(m))


if __name__ == "__main__":
    unittest.main()


class FileNameAliasTests(AppTests):
    """Issue 211: a logged name that is only the log's file name is not an alias and not a 'name in logs'."""

    def add_log(self, log_id, path, logged):
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at) VALUES (?,?,?,'x.gz','done','now')",
                         (log_id, path, f"s{log_id}"))
        self.con.execute("INSERT INTO aircraft(log_id, ac_id, name) VALUES (?, 1, ?)", (log_id, logged))
        self.con.commit()

    def test_file_names_are_not_remembered_or_listed(self):
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'CINERAT T2','TUD00907','now')")
        self.add_log(1, "CINERAT T2/LOG00159_manualShakedown.BFL", "LOG00159_manualShakedown")
        self.add_log(2, "CINERAT T2/flight_a.bbl", "flight_a")
        self.add_log(3, "CINERAT T2/LOG00200.BFL", "CINERAT T2 frame")  # a real craft name
        for log_id in (1, 2, 3):
            self.ns["link_log_aircraft"](self.con, log_id)
        self.assertEqual({r[0] for r in self.con.execute("SELECT drone_id FROM aircraft")}, {10})
        aliases = {r[0] for r in self.con.execute("SELECT alias FROM drone_aliases WHERE drone_id=10")}
        self.assertEqual(aliases, {"CINERAT T2 frame"})
        self.sign_in(1)
        response = self.client.get("/api/detail/aircraft/10")  # detail_aircraft needs the signed-in user (g.user)
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(response.json["item"]["logged_names"], ["CINERAT T2 frame"])

    def test_old_file_name_aliases_are_removed_at_start(self):
        self.con.execute("INSERT INTO drones(id,name,unique_id,created_at) VALUES (10,'CINERAT T2','TUD00907','now')")
        self.add_log(1, "CINERAT T2/LOG00160_forgotDynAgn_crash_oopsie.BFL", "LOG00160_forgotDynAgn_crash_oopsie")
        self.con.execute("UPDATE aircraft SET drone_id=10")
        self.con.executemany("INSERT INTO drone_aliases(drone_id, alias) VALUES (10, ?)",
                             [("LOG00160_forgotDynAgn_crash_oopsie",), ("Cinerat second frame",)])
        self.con.commit()
        self.assertEqual(self.ns["remove_file_name_aliases"](self.con), 1)
        self.assertEqual({r[0] for r in self.con.execute("SELECT alias FROM drone_aliases")}, {"Cinerat second frame"})
        self.assertEqual(self.ns["remove_file_name_aliases"](self.con), 0)
