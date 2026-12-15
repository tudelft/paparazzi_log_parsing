import json
import math
import subprocess
import tempfile
import unittest
from pathlib import Path

from .test_simulation import PARSER


@unittest.skipUnless(PARSER.exists(), "parser not built")
class SetpointTests(unittest.TestCase):
    """Requested attitude and position target in the path samples (the ghost of the 3D view)."""

    rotorcraft = {
        "ROTORCRAFT_STATUS": ("ap_mode", "ap_in_flight", "vsupply"),
        "ROTORCRAFT_FP": ("east", "north", "up", "veast", "vnorth", "vup", "phi", "theta", "psi",
                          "carrot_east", "carrot_north", "carrot_up", "carrot_psi"),
    }

    def parse(self, lines, messages):
        protocol = "".join(f'<message name="{name}">\n' + "".join(f'<field name="{f}"/>\n' for f in fields) + "</message>\n"
                           for name, fields in messages.items())
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "fixture.data"
            path.write_text("".join(line + "\n" for line in lines))
            path.with_suffix(".log").write_text(
                '<configuration time_of_day="1751457600">\n<aircraft ac_id="5" name="Synthetic"/>\n'
                '<protocol>\n<msg_class name="telemetry">\n' + protocol + '</msg_class>\n</protocol>\n</configuration>\n')
            result = subprocess.run([str(PARSER), "-r", "5", str(path)], capture_output=True, text=True, check=True)
            return json.loads(result.stdout)["aircraft"][0]["flights"][0]["path"]

    def fly(self, setpoint_lines, messages):
        fp = "ROTORCRAFT_FP 0 0 2560 0 0 0 0 0 0 1280 0 3072 0"  # at 10 m up, target 5 m east and 2 m higher
        return self.parse(["0 5 ROTORCRAFT_STATUS 13 1 120", *setpoint_lines, "1.1 5 " + fp, "2 5 ROTORCRAFT_STATUS 13 0 120"],
                          {**self.rotorcraft, **messages})[0]

    def test_reference_quaternion_and_carrot(self):
        half = math.radians(30) / 2
        q = [round(v * 32768) for v in (math.cos(half), math.sin(half), 0, 0)]
        sample = self.fly([f"1 5 AHRS_REF_QUAT {q[0]} {q[1]} 0 0 32768 0 0 0"],
                          {"AHRS_REF_QUAT": ("ref_qi", "ref_qx", "ref_qy", "ref_qz", "body_qi", "body_qx", "body_qy", "body_qz")})
        self.assertAlmostEqual(sample["setpoint"]["euler_deg"]["roll"], 30, delta=.05)
        self.assertAlmostEqual(sample["setpoint"]["euler_deg"]["pitch"], 0, delta=.05)
        quaternion = sample["setpoint"]["quaternion"]  # also as logged, for the 3D ghost
        self.assertAlmostEqual(quaternion["qi"], math.cos(half), delta=1e-4)
        self.assertAlmostEqual(quaternion["qx"], math.sin(half), delta=1e-4)
        self.assertEqual((quaternion["qy"], quaternion["qz"]), (0, 0))
        self.assertEqual(sample["setpoint"]["offset_m"], {"east": 5, "north": 0, "up": 2})

    def test_stab_attitude_in_radians_and_degrees(self):
        fields = {"STAB_ATTITUDE": ("att_des", "att", "att_ref")}
        rad = self.fly(["1 5 STAB_ATTITUDE 0.2,0,1.5 0.1,0.05,1.4 0.19,0,1.5"], fields)
        self.assertAlmostEqual(rad["setpoint"]["euler_deg"]["roll"], math.degrees(.2), delta=.01)
        self.assertNotIn("quaternion", rad["setpoint"])  # logged as Euler angles only
        deg = self.fly(["1 5 STAB_ATTITUDE 20,0,90 10,5,88 19,0,90"], fields)
        self.assertAlmostEqual(deg["setpoint"]["euler_deg"]["roll"], 20, delta=.01)
        older = self.fly(["1 5 STAB_ATTITUDE 0.1,0.05,1.4 0.3,0,1.5"], {"STAB_ATTITUDE": ("att", "att_ref")})
        self.assertAlmostEqual(older["setpoint"]["euler_deg"]["roll"], math.degrees(.3), delta=.01)

    def test_stale_setpoint_and_old_protocol(self):
        stale = self.parse(["0 5 ROTORCRAFT_STATUS 13 1 120", "0.1 5 STAB_ATTITUDE_INT 4096 0 0",
                            "5 5 ROTORCRAFT_FP 0 0 0 0 0 0 0 0 0", "6 5 ROTORCRAFT_STATUS 13 0 120"],
                           {"ROTORCRAFT_STATUS": self.rotorcraft["ROTORCRAFT_STATUS"],
                            "ROTORCRAFT_FP": self.rotorcraft["ROTORCRAFT_FP"][:9],
                            "STAB_ATTITUDE_INT": ("sp_phi", "sp_theta", "sp_psi")})[0]
        self.assertNotIn("setpoint", stale)

    def test_fixed_wing_desired(self):
        path = self.parse([
            "0 5 NAVIGATION_REF 500000 5800000 31",
            "0.5 5 NAVIGATION 1 0 100 50 1",
            "1 5 DESIRED 0.5 0.1 1.0 130 40 100",
            "1.1 5 ATTITUDE 0.4 0.1 1.1",
            "2 5 NAVIGATION 1 0 100 50 0",
        ], {"NAVIGATION_REF": ("utm_east", "utm_north", "utm_zone"),
            "NAVIGATION": ("cur_block", "cur_stage", "pos_x", "pos_y", "flight_time"),
            "DESIRED": ("roll", "pitch", "course", "x", "y", "altitude"),
            "ATTITUDE": ("phi", "theta", "psi")})
        sp = path[0]["setpoint"]
        self.assertAlmostEqual(sp["euler_deg"]["roll"], math.degrees(.5), delta=.01)
        self.assertAlmostEqual(sp["euler_deg"]["yaw"], math.degrees(1), delta=.01)
        self.assertEqual(sp["offset_m"], {"east": 30, "north": -10, "up": None})


if __name__ == "__main__":
    unittest.main()
