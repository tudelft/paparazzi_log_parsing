"""Waypoints moved during a flight (parser 1.22.0): WP_MOVED (UTM, fixed wing), WP_MOVED_ENU (rotorcraft, from the
navigation origin) and WP_MOVED_LLA become a per-aircraft timeline of moves; periodic re-sends of an unchanged
position are left out. The flight page gets the timeline from the stored configuration."""
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from core import db

from . import test_historical

PARSER = Path(__file__).resolve().parents[2] / "cpp/build/paparazzi_log_parsing"
PROTOCOL = """<protocol>
<msg_class name="telemetry">
<message name="ROTORCRAFT_STATUS">
<field name="ap_mode"/>
<field name="ap_in_flight"/>
</message>
<message name="NAVIGATION_REF">
<field name="utm_east"/>
<field name="utm_north"/>
<field name="utm_zone"/>
<field name="ground_alt"/>
</message>
<message name="WP_MOVED">
<field name="wp_id"/>
<field name="utm_east" unit="m"/>
<field name="utm_north" unit="m"/>
<field name="alt" unit="m"/>
<field name="utm_zone"/>
</message>
<message name="WP_MOVED_ENU">
<field name="wp_id"/>
<field name="east" unit="2^8m"/>
<field name="north" unit="2^8m"/>
<field name="up" unit="2^8m"/>
</message>
<message name="WP_MOVED_LLA">
<field name="wp_id"/>
<field name="lat" unit="1e7deg"/>
<field name="lon" unit="1e7deg"/>
<field name="alt" unit="mm"/>
</message>
</msg_class>
</protocol>"""
LOG = f"""<configuration time_of_day="1795083900.00" data_file="26_11_19__10_25_00.data">
<aircraft name="Hex" ac_id="5">
<flight_plan lat0="52" lon0="4" alt="20" ground_alt="5" name="Rotorcraft">
<waypoints>
<waypoint name="HOME" x="0" y="0"/>
<waypoint name="TD" x="10" y="10" height="3"/>
<waypoint name="FAR" lat="52.001" lon="4.001" alt="25"/>
</waypoints>
</flight_plan>
</aircraft>
<aircraft name="Plane" ac_id="7">
<flight_plan lat0="52" lon0="4" alt="30" ground_alt="5" name="Fixed wing">
<waypoints>
<waypoint name="A" x="0" y="0"/>
</waypoints>
</flight_plan>
</aircraft>
{PROTOCOL}
</configuration>
"""
DATA = """0 5 ROTORCRAFT_STATUS 0 0
0 7 ROTORCRAFT_STATUS 0 0
0.5 7 NAVIGATION_REF 600000 5760000 31 5
1 5 WP_MOVED_ENU 0 0 0 0
1 5 WP_MOVED_ENU 1 0 0 3840
2 5 WP_MOVED_ENU 2 2560 2560 768
3 7 WP_MOVED 1 600000. 5760000. 30. 31
10 5 WP_MOVED_ENU 2 5120 2560 768
11 5 WP_MOVED_ENU 2 5120 2560 768
12 5 WP_MOVED_LLA 3 520020000 40010000 25000
13 7 WP_MOVED 1 600050. 5760000. 35. 31
14 7 WP_MOVED 1 600050. 5760000. 35. 31
20 5 ROTORCRAFT_STATUS 0 0
20 7 ROTORCRAFT_STATUS 0 0
"""


class WaypointMoveParserTests(unittest.TestCase):
    @unittest.skipUnless(PARSER.exists(), "build the C++ parser first (make -C cpp)")
    def test_moves_of_each_form(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "26_11_19__10_25_00.data"
            path.write_text(DATA)
            path.with_suffix(".log").write_text(LOG)
            out = subprocess.run([str(PARSER), str(path)], capture_output=True, text=True, check=True)
        aircraft = {a["ac_id"]: a for a in json.loads(out.stdout)["aircraft"]}
        hex_moves, plane_moves = aircraft[5]["waypoint_moves"], aircraft[7]["waypoint_moves"]
        # rotorcraft: the dummy (id 0) and the first reports at the flight-plan position are no moves; TD moves
        # 10 m east (ENU in 1/256 m from the plan's reference without INS_REF), FAR is reported elsewhere (LLA)
        self.assertEqual([(m["time_s"], m["wp_id"], m["name"]) for m in hex_moves], [(10, 2, "TD"), (12, 3, "FAR")])
        self.assertAlmostEqual(hex_moves[0]["lat"], 52 + 10 / 111250, places=5)
        self.assertGreater(hex_moves[0]["lon"], aircraft[5]["flight_plan"]["waypoints"][1]["lon"])
        self.assertEqual(hex_moves[0]["alt_m"], 8)  # ground_alt + up; the plan's height="3" gives the same
        self.assertEqual(aircraft[5]["flight_plan"]["waypoints"][1]["alt_m"], 8)
        self.assertEqual((hex_moves[1]["lat"], hex_moves[1]["lon"], hex_moves[1]["alt_m"]), (52.002, 4.001, 25))
        self.assertIsNotNone(hex_moves[0]["utc"])
        # fixed wing: UTM, compared with the plan through NAVIGATION_REF; the repeat is left out
        self.assertEqual([(m["time_s"], m["wp_id"], m["name"], m["alt_m"]) for m in plane_moves], [(13, 1, "A", 35)])
        self.assertAlmostEqual(plane_moves[0]["lon"], 4.457, places=3)  # 100 km east of the zone 31 meridian


class WaypointMoveDetailTests(test_historical.AppTests):
    def test_detail_has_the_moves(self):
        log = self.con.execute(
            "INSERT INTO logs(name,sha256,data_path,log_path,status,uploaded_at,uploaded_by,project_id,log_type)"
            " VALUES ('a.data','beef','a.data.gz','a.log.gz','done','now',2,1,'gcs')").lastrowid
        moves = [{"time_s": 10, "utc": "2010-01-01T12:00:10.000Z", "wp_id": 2, "name": "TD", "lat": 52, "lon": 4,
                  "alt_m": 8}]
        aircraft = self.con.execute("INSERT INTO aircraft(log_id,ac_id,name,config_gz) VALUES (?,5,'Quad',?)",
                                    (log, db.pack({"waypoint_moves": moves}))).lastrowid
        flight = self.con.execute(
            "INSERT INTO flights(aircraft_id,idx,duration_s,takeoff_utc,landing_utc,verdict,project_id,has_gps_position)"
            " VALUES (?,1,60,'2010-01-01T12:00:00.000Z','2010-01-01T12:01:00.000Z','flight',1,0)", (aircraft,)).lastrowid
        self.con.commit()
        self.assertEqual(self.client.get(f"/api/flights/{flight}/detail").json["waypoint_moves"], moves)


if __name__ == "__main__":
    unittest.main()
