"""Settings with named values (values="KILL|FAILSAFE|NAV"): the parser keeps min and the names (parser 1.21.0) and
the Web UI names each change's from/to value with them."""
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from logbook import flights

PARSER = Path(__file__).resolve().parents[2] / "cpp/build/paparazzi_log_parsing"
LOG = """<configuration time_of_day="1795083900.00" data_file="26_11_19__10_25_00_SD.data">
<aircraft name="Hex" ac_id="5">
<settings>
<dl_settings>
<dl_settings name="System">
<dl_setting var="autopilot.mode" min="0" step="1" max="2" shortname="mode" values="KILL|FAILSAFE|NAV"/>
<dl_setting var="nav.radius" min="-50" step="0.5" max="50" shortname="radius" unit="m"/>
</dl_settings>
</dl_settings>
</settings>
</aircraft>
<protocol>
<msg_class name="telemetry">
<message name="ROTORCRAFT_STATUS">
<field name="ap_mode"/>
<field name="ap_in_flight"/>
</message>
<message name="DL_VALUE">
<field name="index"/>
<field name="value"/>
</message>
</msg_class>
</protocol>
</configuration>
"""
DATA = "0 5 ROTORCRAFT_STATUS 0 0\n1 5 DL_VALUE 0 0\n2 5 DL_VALUE 0 2\n2 5 DL_VALUE 1 3.5\n61 5 ROTORCRAFT_STATUS 0 0\n"


class SettingValueNameTests(unittest.TestCase):
    @unittest.skipUnless(PARSER.exists(), "build the C++ parser first (make -C cpp)")
    def test_parser_keeps_value_names(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "26_11_19__10_25_00_SD.data"
            path.write_text(DATA)
            path.with_suffix(".log").write_text(LOG)
            out = subprocess.run([str(PARSER), str(path)], capture_output=True, text=True, check=True)
        settings = json.loads(out.stdout)["aircraft"][0]["settings"]
        self.assertEqual((settings[0]["min"], settings[0]["values"]), (0, ["KILL", "FAILSAFE", "NAV"]))
        self.assertNotIn("values", settings[1])  # no named values: as before

    def test_changes_get_names(self):
        settings = [{"var": "autopilot.mode", "min": 0, "values": ["KILL", "FAILSAFE", "NAV"]},
                    {"var": "nav.radius", "min": -50, "values": None}]
        changes = [{"var": "autopilot.mode", "from_value": "0", "to_value": "2.0"},
                   {"var": "autopilot.mode", "from_value": "2", "to_value": "7"},    # beyond the names
                   {"var": "autopilot.mode", "from_value": "0.5", "to_value": "x"},  # not a whole step
                   {"var": "nav.radius", "from_value": "1", "to_value": "2"}]
        flights.name_setting_values(changes, settings)
        self.assertEqual([(c.get("from_name"), c.get("to_name")) for c in changes],
                         [("KILL", "NAV"), ("NAV", None), (None, None), (None, None)])
        flights.name_setting_values(changes, None)  # logs parsed before 1.21.0: numbers only


if __name__ == "__main__":
    unittest.main()
