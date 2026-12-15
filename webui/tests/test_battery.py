import unittest

from core import db
from logbook import battery

from . import test_historical


class AirframeBatteryTests(unittest.TestCase):
    def test_defines_of_the_airframe(self):
        xml = """<airframe name="Quad">
          <section name="BAT">
            <define name="BAT_NB_CELLS" value="4"/>
            <define name="BAT_CAPACITY" value="5.5" unit="Ah"/>
            <define name="BAT_TYPE" value="LiPo_HV"/>
            <define name="LOW_BAT_LEVEL" value="14.0" unit="V"/>
            <define name="CATASTROPHIC_BAT_LEVEL" value="12.0"/>
          </section>
          <section name="MISC" prefix="BAT_"><define name="CELL_RESISTANCE" value="0.008" unit="Ohm"/></section>
        </airframe>"""
        self.assertEqual(battery.airframe_battery(xml), {
            "cells": 4, "chemistry": "lihv", "capacity_mah": 5500.0, "resistance_mohm": 8.0,
            "low_v": 14.0, "critic_v": None, "catastrophic_v": 12.0})

    def test_unset_unknown_or_broken(self):
        self.assertIsNone(battery.airframe_battery(None))
        self.assertEqual(battery.airframe_battery("<airframe"), dict.fromkeys(
            ("cells", "chemistry", "capacity_mah", "resistance_mohm", "low_v", "critic_v", "catastrophic_v")))
        unknown = battery.airframe_battery('<airframe><section><define name="BAT_TYPE" value="NiMH"/></section></airframe>')
        self.assertIsNone(unknown["chemistry"])


class FlightDetailBatteryTests(test_historical.AppTests):
    def test_detail_has_the_airframe_battery(self):
        log = self.con.execute(
            "INSERT INTO logs(name,sha256,data_path,log_path,status,uploaded_at,uploaded_by,project_id,log_type)"
            " VALUES ('a.data','beef','a.data.gz','a.log.gz','done','now',2,1,'gcs')").lastrowid
        airframe = '<airframe><section name="BAT"><define name="BAT_NB_CELLS" value="6"/></section></airframe>'
        aircraft = self.con.execute("INSERT INTO aircraft(log_id,ac_id,name,config_gz) VALUES (?,5,'Quad',?)",
                                    (log, db.pack({"xml": {"airframe": airframe}}))).lastrowid
        flight = self.con.execute(
            "INSERT INTO flights(aircraft_id,idx,duration_s,takeoff_utc,landing_utc,verdict,project_id,has_gps_position)"
            " VALUES (?,1,60,'2010-01-01T12:00:00.000Z','2010-01-01T12:01:00.000Z','flight',1,0)", (aircraft,)).lastrowid
        self.con.commit()
        battery_settings = self.client.get(f"/api/flights/{flight}/detail").json["battery"]
        self.assertEqual(battery_settings["cells"], 6)
        self.assertIsNone(battery_settings["capacity_mah"])
