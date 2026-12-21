"""Waypoints in the 3D view are drawn at the height the aircraft flies to: measured from the navigation origin (INS_REF,
nav_origins, parser 1.24.0) like the path and the position target, not from the first GPS altitude."""
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from core import db

from . import test_historical
from .test_waypoint_moves import LOG, PARSER

STATIC = Path(__file__).resolve().parents[1] / "static"
NODE = shutil.which("node")
INS_REF = """<message name="INS_REF">
<field name="ecef_x0"/>
<field name="ecef_y0"/>
<field name="ecef_z0"/>
<field name="lat0"/>
<field name="lon0"/>
<field name="alt0"/>
<field name="hmsl0"/>
</message>
</msg_class>"""
DATA = """0 5 ROTORCRAFT_STATUS 0 0
1 5 INS_REF 392529918 27448373 500293709 520000000 40000000 50920 3920
2 5 INS_REF 392529918 27448373 500293709 520000000 40000000 50920 3920
3 5 WP_MOVED_ENU 2 5120 2560 19472
4 5 INS_REF 392529918 27448373 500293709 520000000 40000000 49000 2000
20 5 ROTORCRAFT_STATUS 0 0
"""


class NavOriginParserTests(unittest.TestCase):
    @unittest.skipUnless(PARSER.exists(), "build the C++ parser first (make -C cpp)")
    def test_origins_are_the_changes(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "26_11_19__10_25_00.data"
            path.write_text(DATA)
            path.with_suffix(".log").write_text(LOG.replace("</msg_class>", INS_REF))
            out = subprocess.run([str(PARSER), str(path)], capture_output=True, text=True, check=True)
        aircraft = json.loads(out.stdout)["aircraft"][0]
        self.assertEqual(aircraft["nav_origins"], [{"time_s": 1, "lat": 52, "lon": 4, "alt_m": 3.92},
                                                   {"time_s": 4, "lat": 52, "lon": 4, "alt_m": 2}])
        self.assertAlmostEqual(aircraft["waypoint_moves"][0]["alt_m"], 3.92 + 76.06, places=1)


@unittest.skipUnless(NODE, "needs node")
class WaypointHeightTests(unittest.TestCase):
    # As flight 59573: the origin 3.92 m above sea level, the GPS at -0.2 m at takeoff
    PATH = [{"time_s": 100, "position": {"lat": 52, "lon": 4, "gps_alt_m": -.2},
             "ins": {"lat": 52, "lon": 4, "position_ned_m": {"down": .23}}}]
    ORIGINS = [{"time_s": 1, "alt_m": 5.7}, {"time_s": 50, "alt_m": 3.92}, {"time_s": 150, "alt_m": 9}]

    def heights(self, waypoints, **detail):
        source = (STATIC / "flight-3d-scene.js").read_text()
        track = (STATIC / "flight-track.js").read_text()
        start = source.index("function waypointHeights() {")
        function = source[start:source.index("\n}\n", start) + 3]
        alt = track[track.index("const alt = p =>"):]
        data = {"path": self.PATH, "nav_origins": self.ORIGINS, "flight_plan": {"ground_alt_m": 0}, **detail}
        script = (f"const D = {json.dumps(data)}, mapPos = p => p.ins || p.position, geographicPosition = p => p?.lat != null;\n"
                  f"{alt[:alt.index(';') + 1]}\n{function}\n"
                  f"console.log(JSON.stringify({json.dumps(waypoints)}.map(waypointHeights())));")
        out = subprocess.run([NODE, "-e", script], capture_output=True, text=True, check=True)
        return [None if h is None else round(h, 2) for h in json.loads(out.stdout)]

    def test_from_the_navigation_origin(self):
        # moved to 76.06 m above the origin, the height of the position target; HOME at its 20 m in plan and report;
        # a lat/lon waypoint at its altitude above sea level
        self.assertEqual(self.heights([{"alt_m": 79.98}, {"alt_m": 20, "x": 0}, {"alt_m": 23.92}, {"alt_m": 20},
                                       {"alt_m": None}]), [76.29, 20.23, 20.23, 16.31, None])
        self.assertEqual(self.heights([{"alt_m": 25, "x": 0}], flight_plan={"ground_alt_m": 5}), [20.23])

    def test_without_origin_or_ins_from_the_gps_altitude(self):
        self.assertEqual(self.heights([{"alt_m": 79.98}, {"alt_m": 20, "x": 0}], nav_origins=[]), [80.18, 20.2])
        gps = [{"time_s": 100, "position": {"lat": 52, "lon": 4, "gps_alt_m": -.2}}]
        self.assertEqual(self.heights([{"alt_m": 20, "x": 0}], path=gps), [20.2])


class NavOriginDetailTests(test_historical.AppTests):
    def test_detail_has_the_origins(self):
        log = self.con.execute(
            "INSERT INTO logs(name,sha256,data_path,log_path,status,uploaded_at,uploaded_by,project_id,log_type)"
            " VALUES ('a.data','beef','a.data.gz','a.log.gz','done','now',2,1,'gcs')").lastrowid
        origins = [{"time_s": 1, "lat": 52, "lon": 4, "alt_m": 3.92}]
        aircraft = self.con.execute("INSERT INTO aircraft(log_id,ac_id,name,config_gz) VALUES (?,5,'Quad',?)",
                                    (log, db.pack({"nav_origins": origins}))).lastrowid
        flight = self.con.execute(
            "INSERT INTO flights(aircraft_id,idx,duration_s,takeoff_utc,landing_utc,verdict,project_id,has_gps_position)"
            " VALUES (?,1,60,'2010-01-01T12:00:00.000Z','2010-01-01T12:01:00.000Z','flight',1,0)", (aircraft,)).lastrowid
        self.con.commit()
        self.assertEqual(self.client.get(f"/api/flights/{flight}/detail").json["nav_origins"], origins)


if __name__ == "__main__":
    unittest.main()
