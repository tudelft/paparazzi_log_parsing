"""The shared date and time formatter (window.Times in static/theme.js): local time by default, UTC on request.

Runs the formatter in Node with a fixed time zone (TZ); skipped when Node is not installed."""
import json
import os
import shutil
import subprocess
import unittest
from pathlib import Path

THEME = Path(__file__).resolve().parents[1] / "static" / "theme-times.js"
NODE = shutil.which("node")


def times_source():
    source = THEME.read_text()
    start = source.index("window.Times = (() => {")
    end = source.index("\n})();\n", start) + len("\n})();\n")
    return source[start:end]


def run(calls, *, mode="local", tz="Europe/Amsterdam"):
    """The results of JavaScript expressions on Times, with localStorage logdbTimes = mode."""
    script = f"""
const store = {{logdbTimes: {json.dumps(mode)}}};
const window = {{}}, localStorage = {{getItem: k => store[k] ?? null, setItem: (k, v) => {{ store[k] = v; }}}};
{times_source()}
const Times = window.Times;
console.log(JSON.stringify([{', '.join(calls)}]));
"""
    out = subprocess.run([NODE, "-e", script], capture_output=True, text=True, env={**os.environ, "TZ": tz}, check=True)
    return json.loads(out.stdout)


@unittest.skipUnless(NODE, "Node is not installed")
class LocalTimesTest(unittest.TestCase):
    def test_local_is_the_default_and_moves_the_day(self):
        self.assertEqual(run([
            "Times.utc()", "Times.zone()", "Times.head('Date')",
            "Times.date('2026-12-13T23:42:10Z')", "Times.dateTime('2026-12-13T23:42:10Z')",
            "Times.time('2026-12-13T23:42:10Z', {seconds: true})", "Times.dateTime('2026-12-13T23:42:10Z', {label: true})",
        ], mode=None), [False, "Europe/Amsterdam", "Date (local)", "2026-12-14", "2026-12-14 00:42", "00:42:10", "2026-12-14 00:42"])

    def test_summer_time(self):
        self.assertEqual(run(["Times.dateTime('2026-07-03T12:10:00Z')"]), ["2026-07-03 14:10"])

    def test_utc_mode(self):
        self.assertEqual(run([
            "Times.utc()", "Times.head('Takeoff')", "Times.date('2026-12-13T23:42:10Z')",
            "Times.dateTime('2026-12-13T23:42:10Z', {seconds: true, label: true})", "Times.time('2026-12-13T23:42:10Z', {label: true})",
            "Times.format('2026-12-13T23:42:10Z', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', label: true})",
        ], mode="utc"), [True, "Takeoff (UTC)", "2026-12-13", "2026-12-13 23:42:10 UTC", "23:42 UTC", "13 Dec, 23:42 UTC"])

    def test_stored_forms(self):
        # no zone means UTC (the database's); microseconds, a space and an offset are read too
        self.assertEqual(run([
            "Times.dateTime('2026-12-13T23:42:10')", "Times.dateTime('2026-12-13 23:42:10.123456Z')",
            "Times.dateTime('2026-12-13T23:42:10+00:00')",
        ]), ["2026-12-14 00:42", "2026-12-14 00:42", "2026-12-14 00:42"])

    def test_calendar_dates_and_rubbish_stay(self):
        self.assertEqual(run([
            "Times.date('2026-12-13')", "Times.dateTime('2026-12-13')", "Times.time('2026-12-13')",
            "Times.format('2026-12-13', {day: 'numeric', month: 'short', year: 'numeric'})",
            "Times.date('')", "Times.date(null)", "Times.dateTime('unknown')",
            "Times.format('2026-12-14T03:00:00Z', {day: 'numeric', month: 'short'}, 'en-US')",
        ], tz="America/Los_Angeles"), ["2026-12-13", "2026-12-13", "", "13 Dec 2026", "", "", "unknown", "Dec 13"])

    def test_other_zone(self):
        self.assertEqual(run(["Times.date('2026-12-14T03:00:00Z')", "Times.zone()"], tz="America/Los_Angeles"),
                         ["2026-12-13", "America/Los_Angeles"])


if __name__ == "__main__":
    unittest.main()
