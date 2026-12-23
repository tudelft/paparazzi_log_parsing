import copy
import gzip
import io
import json
import os
import sqlite3
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from core import db
from core import config
from logbook import firmware
from .test_clock import START, StoredClockTests, gps_line, parse_fixture
from .test_historical import AppTests


def fixture(revision="abcdef1234", start=datetime(1980, 1, 9, tzinfo=timezone.utc)):
    lines = []
    for t in (0, 20, 40, 60):
        parts = gps_line(t, START + timedelta(seconds=t)).split()
        parts[4] = "0"
        lines.append(" ".join(parts) + "\n")
    lines += [f'60 5 AUTOPILOT_VERSION 70100 "v7.1-1-g{revision}-dirty"\n',
              "61 5 ROTORCRAFT_STATUS 0 1\n", "121 5 ROTORCRAFT_STATUS 0 0\n"]
    return parse_fixture(lines, start)


class ParserAutopilotVersionTests(unittest.TestCase):
    """Newer pprzlink adds the full git hash, build time and MCU unique ID after desc in AUTOPILOT_VERSION."""
    FIELDS = (("AUTOPILOT_VERSION", ("version", "desc", "sha1", "build_time", "mcu_uid")),)

    def test_new_fields_are_read_by_name_and_older_protocols_keep_their_output(self):
        sha1 = ",".join(str(b) for b in range(171, 191))
        lines = [f'60 5 AUTOPILOT_VERSION 70100 "v7.1-1-gabcdef1234-dirty" {sha1} 1793000000 1,2,3,4,5,6,7,8,9,10,11,255\n',
                 '61 5 AUTOPILOT_VERSION 70100 "v7.1 local build" ' + ",".join(["0"] * 20) + " 0\n",
                 "62 5 ROTORCRAFT_STATUS 0 1\n", "122 5 ROTORCRAFT_STATUS 0 0\n"]
        doc = parse_fixture(lines, extra_messages=self.FIELDS)
        versions = {v["raw"]: v for v in doc["log"]["timing"]["firmware"]}
        built = versions['70100 "v7.1-1-gabcdef1234-dirty"']
        full = "".join(f"{b:02x}" for b in range(171, 191))
        self.assertEqual((built["sha1"], built["revision"], built["dirty"]), (full, full, True))
        self.assertEqual(built["build_time_utc"], "2026-10-26T07:33:20.000Z")
        self.assertEqual(built["mcu_uid"], "0102030405060708090a0bff")
        local = versions['70100 "v7.1 local build"']  # quoted desc with spaces; zero hash and time mean unknown
        self.assertEqual((local["sha1"], local["revision"], local["build_time_utc"], local["mcu_uid"]),
                         (None, None, None, None))
        self.assertEqual(sorted(doc["aircraft"][0]["autopilot_versions"]), sorted(versions))
        old = fixture()["log"]["timing"]["firmware"][0]  # protocol without the new fields: as before
        self.assertEqual((old["raw"], old["revision"], old["sha1"], old["mcu_uid"]),
                         ('70100 "v7.1-1-gabcdef1234-dirty"', "abcdef1234", None, None))


METADATA = {"resolution": "resolved", "commit": "a" * 40,
            "committed_at": "2023-09-05T12:00:00.000Z", "authored_at": "2023-09-04T12:00:00.000Z"}


class FirmwareEvidenceTests(unittest.TestCase):
    def test_persistent_resolution_cache_and_configuration_scope(self):
        full = "abcdef1234" + "a" * 30
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "cache.db"
            db.init(path)
            con = sqlite3.connect(path)
            with patch.object(firmware, "lookup", return_value={**METADATA, "commit": full}) as lookup:
                resolved = firmware.resolve(con, full[:10], "team/private", "test-token")
                self.assertEqual(resolved["commit"], full)
                self.assertEqual(lookup.call_count, 1)
            con.close()
            con = sqlite3.connect(path)
            self.addCleanup(con.close)
            with patch.object(firmware, "lookup", return_value=METADATA) as lookup:
                self.assertEqual(firmware.resolve(con, full[:10], "team/private", "test-token"), resolved)
                lookup.assert_not_called()
                self.assertEqual(firmware.resolve(con, full[:10], "team/other", "changed-token"), resolved)
                lookup.assert_not_called()
            stored = repr(con.execute("SELECT * FROM firmware_cache").fetchall())
            self.assertNotIn("test-token", stored)
            self.assertNotIn("changed-token", stored)
        self.assertEqual(firmware.resolve(None, full[:10], enabled=False)["resolution"], "lookup_disabled")
        self.assertEqual(firmware.resolve(None, "--bad")["resolution"], "revision_missing")

    def test_github_lookup_order_and_nondefault_public_private_repositories(self):
        full = "abcdef1234" + "a" * 30
        commit = {"sha": full, "commit": {"committer": {"date": METADATA["committed_at"]},
                                         "author": {"date": METADATA["authored_at"]}}}
        empty = {"items": [], "total_count": 0, "incomplete_results": False}
        for target in ("upstream", "global", "public", "private"):
            paths = []

            def request(path, token):
                self.assertEqual(token, "fixture-token")
                paths.append(path)
                if path == f"/repos/paparazzi/paparazzi/commits/{full[:10]}":
                    return commit if target == "upstream" else None
                if path.startswith("/search/commits?"):
                    return {"items": [{"sha": full, "repository": {"full_name": "found/paparazzi"}}],
                            "total_count": 1, "incomplete_results": False} if target == "global" else empty
                if path == "/repos/found/paparazzi":
                    return {"source": {"full_name": "paparazzi/paparazzi"}}
                if path == f"/repos/found/paparazzi/commits/{full[:10]}":
                    return commit
                if path == f"/repos/team/public/commits/{full[:10]}":
                    return commit if target == "public" else None
                if path == f"/repos/team/private/commits/{full[:10]}":
                    return commit if target == "private" else None
                self.fail(path)

            with self.subTest(target=target), patch.object(firmware, "request_json", side_effect=request):
                result = firmware.lookup(full[:10], ["team/public", "team/private"], "fixture-token")
                self.assertEqual(result["commit"], full)
                self.assertEqual(result["repository"], {"upstream": "paparazzi/paparazzi", "global": "found/paparazzi",
                                                       "public": "team/public", "private": "team/private"}[target])
                self.assertEqual(len(paths), {"upstream": 1, "global": 6, "public": 2, "private": 3}[target])

    def test_a_failing_repository_does_not_stop_the_others(self):
        full = "abcdef1234" + "a" * 30
        commit = {"sha": full, "commit": {"committer": {"date": METADATA["committed_at"]},
                                         "author": {"date": METADATA["authored_at"]}}}
        used = {}

        def request(path, token):
            used[path.split("/commits")[0]] = token
            if path.startswith("/repos/team/broken"):
                raise firmware.LookupError("github_error", "HTTP 500")
            return commit if path.startswith("/repos/team/private") and token == "module-token" else None

        def tokens(names):
            return {"team/private": "module-token"}

        with patch.object(firmware, "request_json", side_effect=request):
            result = firmware.lookup(full[:10], ["team/broken", "team/private"], "general", tokens)
            self.assertEqual(result["repository"], "team/private")
            self.assertEqual(used["/repos/team/broken"], "general")
        with patch.object(firmware, "request_json", side_effect=[None, firmware.LookupError("github_error", "HTTP 500"),
                                                                {"items": [], "total_count": 0,
                                                                 "incomplete_results": False}]):
            with self.assertRaises(firmware.LookupError) as error:
                firmware.lookup(full[:10], ["team/broken"], None)
            self.assertEqual(error.exception.resolution, "repository_unavailable")  # no pause for other hashes

    def test_a_rate_limited_search_is_paused_but_direct_lookups_go_on(self):
        self.addCleanup(setattr, firmware, "_search_paused_until", 0)
        paths = []

        def request(path, _token):
            paths.append(path)
            if path.startswith("/search"):
                raise firmware.LookupError("github_access_or_rate_limit", "slow down", 300)

        with patch.object(firmware, "request_json", side_effect=request):
            for _ in range(2):
                with self.assertRaises(firmware.LookupError) as error:
                    firmware.lookup("abcdef1234", ["team/one"], None)
                self.assertEqual(error.exception.resolution, "search_rate_limited")
        self.assertEqual(sum(path.startswith("/search") for path in paths), 1)
        self.assertEqual(len(paths), 5)

    def test_the_search_limit_ends_when_github_says(self):
        now = 1_800_000_000
        for headers, delay in (({"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(now + 89)}, 90),
                               ({"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(now + 5)}, 60),
                               ({"Retry-After": "120"}, 120),
                               ({"X-RateLimit-Remaining": "20", "X-RateLimit-Reset": str(now + 3000)}, 300)):
            error = HTTPError("https://api.github.com", 429, "", headers, io.BytesIO(b"{}"))
            with self.subTest(headers=headers), patch.object(firmware, "build_opener") as opener, \
                    patch.object(firmware.time, "time", return_value=now):
                opener.return_value.open.side_effect = error
                with self.assertRaises(firmware.LookupError) as raised:
                    firmware.request_json("/search/commits", None)
                self.assertEqual(raised.exception.retry_after, delay)

    def test_an_unknown_hash_is_a_miss_and_not_an_ambiguous_one(self):
        """GitHub answers 422 for a hash that is not in the repository."""
        def answer(status, message, headers=None):
            return HTTPError("https://api.github.com", status, "", headers or {},
                             io.BytesIO(json.dumps({"message": message}).encode()))

        with patch.object(firmware, "build_opener") as opener:
            opener.return_value.open.side_effect = answer(422, "No commit found for SHA: abcdef1234")
            self.assertIsNone(firmware.request_json("/repos/a/b/commits/abcdef1234", None))
            for error, expected in ((answer(422, "Validation failed"), "revision_ambiguous"),
                                    (answer(403, "Forbidden"), "github_access_denied"),
                                    (answer(403, "limit", {"X-RateLimit-Remaining": "0"}),
                                     "github_access_or_rate_limit")):
                opener.return_value.open.side_effect = error
                with self.subTest(expected=expected), self.assertRaises(firmware.LookupError) as raised:
                    firmware.request_json("/repos/a/b/commits/abcdef1234", None)
                self.assertEqual(raised.exception.resolution, expected)

    def test_search_ambiguity_incomplete_unrelated_and_malformed_responses(self):
        full = "abcdef1234" + "a" * 30
        item = {"sha": full, "repository": {"full_name": "unrelated/project"}}
        for search, expected in (
                ({"items": [item, {**item, "sha": full[:-1] + "b"}], "total_count": 2,
                  "incomplete_results": False}, "revision_ambiguous"),
                ({"items": [], "total_count": 1, "incomplete_results": True}, "search_incomplete"),
                ({"items": [None], "total_count": 1, "incomplete_results": False}, "invalid_response"),
                ({"items": [item], "total_count": "bad", "incomplete_results": False}, "invalid_response")):
            with self.subTest(expected=expected), patch.object(firmware, "request_json", side_effect=[None, search]):
                with self.assertRaises(firmware.LookupError) as error:
                    firmware.lookup(full[:10], [], None)
                self.assertEqual(error.exception.resolution, expected)
        with patch.object(firmware, "request_json", side_effect=[
                None, {"items": [item], "total_count": 1, "incomplete_results": False},
                {"source": {"full_name": "other/project"}}]):
            self.assertEqual(firmware.lookup(full[:10], [], None)["resolution"], "revision_unresolved")

    def test_http_errors_redaction_and_response_validation(self):
        for failure, expected in (
                (HTTPError("https://api.github.com", 429, "secret-response", {"Retry-After": "600"}, None),
                 "github_access_or_rate_limit"),
                (HTTPError("https://api.github.com", 401, "secret-response", {}, None), "github_error"),
                (URLError("secret-response"), "github_unavailable")):
            with self.subTest(expected=expected), patch.object(firmware, "build_opener") as opener:
                opener.return_value.open.side_effect = failure
                with self.assertRaises(firmware.LookupError) as error:
                    firmware.request_json("/repos/paparazzi/paparazzi/commits/abcdef1234", "fixture-token")
                self.assertEqual(error.exception.resolution, expected)
                self.assertNotIn("secret", str(error.exception))
                request = opener.return_value.open.call_args.args[0]
                self.assertEqual(request.full_url, "https://api.github.com/repos/paparazzi/paparazzi/commits/abcdef1234")
                self.assertEqual(request.get_header("Authorization"), "Bearer fixture-token")
        with patch.object(firmware, "build_opener") as opener:
            opener.return_value.open.return_value.__enter__.return_value = io.BytesIO(b'{"ok": true}')
            self.assertEqual(firmware.request_json("/test", None), {"ok": True})
        with self.assertRaises(firmware.LookupError):
            firmware.commit_metadata({"sha": "f" * 40}, "abcdef1234", "team/fork")
        self.assertIsNone(firmware.NoRedirects().redirect_request(None, None, 302, None, None, "https://example.invalid"))

    def test_misses_expire_and_outages_back_off_across_hashes(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.executescript(db.SCHEMA)
        missing = {"resolution": "revision_unresolved", "lookup_warning": "not found"}
        with patch.object(firmware.time, "time", return_value=1000), patch.object(
                firmware, "lookup", return_value=missing) as lookup, self.assertLogs("logbook.firmware"):
            self.assertEqual(firmware.resolve(con, "abcdef1234"), missing)
            self.assertEqual(firmware.resolve(con, "abcdef1234"), missing)
            self.assertEqual(lookup.call_count, 1)
        with patch.object(firmware.time, "time", return_value=5000), patch.object(
                firmware, "lookup", side_effect=firmware.LookupError("github_unavailable", "offline")) as lookup:
            with self.assertLogs("logbook.firmware"):
                first = firmware.resolve(con, "abcdef1234")
            self.assertEqual(firmware.resolve(con, "bbbbbbb"), first)
            self.assertEqual(lookup.call_count, 1)
        with patch.object(firmware.time, "time", return_value=6000), patch.object(
                firmware, "lookup", return_value=METADATA) as lookup:
            self.assertEqual(firmware.resolve(con, "abcdef1234"), METADATA)
            self.assertEqual(lookup.call_count, 1)

    def test_repository_configuration_is_names_only(self):
        self.assertEqual(firmware.repositories("team/public, team/private\nteam/public"), ["team/public", "team/private"])
        for bad in ("https://github.com/team/repo", "token@team/repo", "team/..", "team/repo?token=abc"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                firmware.repositories(bad)

    def test_config_check_hides_token(self):
        output = io.StringIO()
        with tempfile.TemporaryDirectory() as folder:
            with patch.dict(os.environ, LOGDB_FIRMWARE_GITHUB_TOKEN="fixture-only-token",
                            LOGDB_WEB_DATA=folder, LOGDB_LOG_DIR=folder, LOGDB_BACKUP_DIR=""), patch(
                    "sys.stdout", output):
                config.check()
        self.assertIn("LOGDB_FIRMWARE_GITHUB_TOKEN", output.getvalue())
        self.assertNotIn("fixture-only-token", output.getvalue())
        self.assertIn("(hidden)", output.getvalue())

    def test_week_estimate_updates_all_timestamps_but_not_durations(self):
        doc = fixture()
        aircraft = doc["aircraft"][0]
        aircraft["info_messages"] = [{"time_s": 65, "utc": None, "text": "Fixture"}]
        aircraft["flights"][0]["path"] = [{"time_s": 66, "utc": None, "lat": 52, "lon": 4}]
        aircraft["settings_changes"] = {"timeline": [{"time_s": 67, "utc": None}]}
        flight = doc["aircraft"][0]["flights"][0]
        duration = flight["duration_s"]
        original = doc["log"]["start_utc"]
        with patch.object(firmware, "resolve", return_value=METADATA):
            firmware.enrich(doc, "/fixture")
        timing = doc["log"]["timing"]
        self.assertEqual(doc["log"]["start_utc"], START.isoformat(timespec="milliseconds").replace("+00:00", "Z"))
        self.assertEqual(timing["status"], "estimated")
        self.assertEqual(timing["source"], "firmware_gps_estimated")
        self.assertEqual(timing["original_start_utc"], original)
        self.assertTrue(timing["estimate"]["week_uncertain"])
        self.assertEqual(timing["estimate"]["alternative_interval_days"], 7)
        self.assertEqual(flight["takeoff"]["utc"], "2023-09-08T14:26:01.000Z")
        self.assertEqual(flight["landing"]["utc"], "2023-09-08T14:27:01.000Z")
        self.assertEqual(flight["duration_s"], duration)
        self.assertEqual(doc["aircraft"][0]["data_span"]["last_utc"], doc["log"]["end_utc"])
        self.assertEqual(aircraft["info_messages"][0]["utc"], "2023-09-08T14:26:05.000Z")
        self.assertEqual(flight["path"][0]["utc"], "2023-09-08T14:26:06.000Z")
        self.assertEqual(aircraft["settings_changes"]["timeline"][0]["utc"], "2023-09-08T14:26:07.000Z")

    def test_missing_header_can_be_estimated(self):
        doc = fixture(start=None)
        with patch.object(firmware, "resolve", return_value=METADATA):
            firmware.enrich(doc, "/fixture")
        self.assertTrue(doc["log"]["timing"]["estimated"])
        self.assertIsNone(doc["log"]["timing"]["original_start_utc"])
        self.assertEqual(doc["aircraft"][0]["flights"][0]["takeoff"]["utc"], "2023-09-08T14:26:01.000Z")

    def test_plausible_dates_are_never_replaced_even_when_conflicting(self):
        doc = fixture(start=datetime(2020, 1, 1, tzinfo=timezone.utc))
        before = doc["log"]["start_utc"]
        with patch.object(firmware, "resolve", return_value=METADATA):
            firmware.enrich(doc, "/fixture")
        self.assertEqual(doc["log"]["start_utc"], before)
        self.assertEqual(doc["log"]["timing"]["status"], "conflicting")
        self.assertIn("recorded_date_predates_firmware", doc["log"]["timing"]["reasons"])

    def test_unresolved_inconsistent_and_future_evidence_do_not_estimate(self):
        base = fixture()
        for change in ("unresolved", "too_short", "spread", "nonzero_week", "aircraft_conflict", "future", "ancient"):
            doc = copy.deepcopy(base)
            evidence = doc["log"]["timing"]["gps_evidence"]
            metadata = dict(METADATA)
            if change == "unresolved":
                metadata = {"resolution": "revision_unresolved"}
            elif change == "too_short":
                evidence[0]["week_zero_span_s"] = 29
            elif change == "spread":
                evidence[0]["week_zero_offset_spread_s"] = 5.01
            elif change == "nonzero_week":
                evidence[0]["weeks"].append({"value": 1, "samples": 1})
            elif change == "aircraft_conflict":
                other = {**evidence[0], "ac_id": 6, "week_zero_start_tow_s": evidence[0]["week_zero_start_tow_s"] + 6}
                evidence.append(other)
                doc["log"]["timing"]["firmware"].append({**doc["log"]["timing"]["firmware"][0], "ac_id": 6})
            elif change == "future":
                metadata["committed_at"] = "2099-01-01T00:00:00.000Z"
            else:
                metadata["committed_at"] = "1980-01-01T00:00:00.000Z"
            with self.subTest(change=change), patch.object(firmware, "resolve", return_value=metadata):
                firmware.enrich(doc, "/fixture")
                self.assertEqual(doc["log"]["start_utc"], base["log"]["start_utc"])
                self.assertNotEqual(doc["log"]["timing"]["status"], "estimated")

    def test_week_boundary_and_historical_leap_seconds(self):
        for utc in (datetime(2010, 1, 2, 23, 59, 50, tzinfo=timezone.utc),
                    datetime(2023, 9, 9, 23, 59, 50, tzinfo=timezone.utc)):
            offset = sum(utc.timestamp() >= leap for leap in firmware.LEAPS)
            tow = (utc.timestamp() + offset - firmware.GPS_EPOCH) % firmware.WEEK
            doc = fixture()
            evidence = doc["log"]["timing"]["gps_evidence"][0]
            evidence["week_zero_start_tow_s"] = tow
            metadata = {**METADATA, "committed_at": firmware.iso(utc.timestamp() - 3600)}
            with patch.object(firmware, "resolve", return_value=metadata):
                firmware.enrich(doc, "/fixture")
            self.assertEqual(doc["log"]["start_utc"], firmware.iso(utc.timestamp()))


class UnknownDateReparseTests(AppTests):
    def add_log(self, name, start=None, status="done", override=None, estimated=False, project=1):
        log_id = self.con.execute(
            "INSERT INTO logs(name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,"
            "start_utc,date_override,date_estimated,parser_version) VALUES (?,?,?,?,'now',2,?,?,?,?,?)",
            (name, name, name, status, project, start, override, estimated, "1.9.0")).lastrowid
        self.con.commit()
        return log_id

    def test_retries_only_completed_unknown_dates_regardless_of_version(self):
        expected = [self.add_log("missing"), self.add_log("epoch", "1980-01-01T00:00:00Z"),
                    self.add_log("future", "2099-01-01T00:00:00Z"),
                    self.add_log("invalid", "not-a-date")]
        self.add_log("valid", "2023-09-08T00:00:00Z")
        self.add_log("estimated", "2023-09-08T00:00:00Z", estimated=True)
        self.add_log("confirmed", override="2023-09-08")
        for status in ("error", "queued", "parsing"):
            self.add_log(status, status=status)
        self.sign_in(1)
        with patch.object(self.ns["jobs"], "put") as put:
            response = self.client.post("/api/reparse-unknown-dates")
            self.assertEqual(response.status_code, 200)
            self.assertCountEqual(response.json["queued"], expected)
            self.assertCountEqual([call.args[0] for call in put.call_args_list], expected)
            put.reset_mock()
            self.assertEqual(self.client.post("/api/reparse-unknown-dates").json["queued"], [])
            put.assert_not_called()
        for row in self.con.execute("SELECT id,status FROM logs"):
            if row["id"] in expected:
                self.assertEqual(row["status"], "queued")
        self.assertEqual(self.con.execute(
            "SELECT status FROM logs WHERE name='confirmed'").fetchone()[0], "done")

    def test_admin_only(self):
        self.add_log("missing")
        with patch.object(self.ns["jobs"], "put") as put:
            self.assertEqual(self.client.post("/api/reparse-unknown-dates").status_code, 403)
            put.assert_not_called()
        self.assertEqual(self.con.execute("SELECT status FROM logs").fetchone()[0], "done")

    def test_project_scope_is_preserved(self):
        expected = self.add_log("research", project=1)
        self.add_log("private", project=2)
        self.sign_in(1)
        with patch.object(self.ns["jobs"], "put"):
            response = self.client.post("/api/reparse-unknown-dates?project=1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["queued"], [expected])


class StoredFirmwareTests(AppTests):
    insert_log = StoredClockTests.insert_log

    def test_unresolved_commits_are_found_later_without_parsing(self):
        doc = fixture(start=datetime(2024, 1, 1, tzinfo=timezone.utc))
        missing = {"resolution": "revision_unresolved", "lookup_warning": "not found"}
        with patch.object(firmware, "resolve", return_value=missing):
            firmware.enrich(doc, None)
        log_id = self.insert_log("later", doc)
        start = self.con.execute("SELECT start_utc FROM logs WHERE id=?", (log_id,)).fetchone()[0]
        self.assertEqual(self.client.post("/api/retry-firmware-commits").status_code, 403)
        found = {**METADATA, "repository": "team/private"}
        progress = []
        with patch.object(firmware, "resolve", return_value=found):
            self.assertEqual(firmware.retry_stored(self.con, [log_id], lambda *now: progress.append(now)), 1)
        self.assertEqual(progress, [(0, 0, 0), (1, 1, 0)])
        row = self.con.execute("SELECT * FROM logs WHERE id=?", (log_id,)).fetchone()
        version = json.loads(row["timing"])["firmware"][0]
        self.assertEqual((version["repository"], row["status"], row["start_utc"]), ("team/private", "done", start))
        self.assertNotIn("lookup_warning", version)
        self.sign_in(1)
        self.assertEqual(self.client.post("/api/retry-firmware-commits").json, {"logs": 0})

    def stored_unresolved(self, revision):
        doc = fixture(revision)
        with patch.object(firmware, "resolve", return_value={"resolution": "revision_unresolved"}):
            firmware.enrich(doc, None)
        return self.insert_log(revision, doc)

    def test_the_retry_waits_for_the_search_limit(self):
        self.addCleanup(setattr, firmware, "_search_paused_until", 0)
        log_id = self.stored_unresolved("abcdef1234")
        clock, searches, waiting, counts = [1_800_000_000], [], [], []

        def request(path, _token):
            if "/broken/" in path:
                raise firmware.LookupError("github_error", "HTTP 500")
            if not path.startswith("/search"):
                return None
            searches.append(path)
            if len(searches) == 1:
                raise firmware.LookupError("github_access_or_rate_limit", "slow down", 60)
            return {"items": [], "total_count": 0, "incomplete_results": False}

        def sleep(seconds):
            clock[0] += seconds

        with patch.object(firmware, "request_json", side_effect=request), \
                patch.object(firmware.time, "time", side_effect=lambda: clock[0]), \
                patch.object(firmware.time, "sleep", side_effect=sleep) as slept:
            firmware.retry_stored(self.con, [log_id], lambda *now: counts.append(now), waiting.append,
                                  extra_repositories="team/broken")
        self.assertEqual((len(searches), slept.call_count, waiting), (2, 1, [True, False]))

    def test_the_retry_does_not_wait_forever(self):
        ids = [self.stored_unresolved("abcdef1234"), self.stored_unresolved("bbcdef1234")]
        limited = {"resolution": "search_rate_limited", "lookup_warning": "later"}
        counts = []
        with patch.object(firmware, "resolve", return_value=limited), patch.object(firmware.time, "sleep") as slept:
            firmware.retry_stored(self.con, ids, lambda *now: counts.append(now))
        self.assertEqual((slept.call_count, counts[-1]), (firmware.MAX_SEARCH_WAITS, (2, 0, 2)))

    def test_the_retry_runs_in_the_background_for_administrators(self):
        doc = fixture()
        with patch.object(firmware, "resolve", return_value={"resolution": "revision_unresolved"}):
            firmware.enrich(doc, None)
        log_id = self.insert_log("background", doc)
        self.sign_in(1)
        done = threading.Event()
        with patch.object(firmware, "forget_misses"), patch.object(
                firmware, "retry_stored", side_effect=lambda *a, **k: done.set() or 1) as retry:
            self.assertEqual(self.client.post("/api/retry-firmware-commits").json, {"logs": 1})
            self.assertTrue(done.wait(5))
        self.assertEqual(retry.call_args.args[1], [log_id])

    def test_the_retry_starts_with_the_newest_flight_dates(self):
        ids = {}
        for year in (2022, 2024, 2023):
            doc = fixture(start=datetime(year, 1, 1, tzinfo=timezone.utc))
            with patch.object(firmware, "resolve", return_value={"resolution": "revision_unresolved"}):
                firmware.enrich(doc, None)
            ids[year] = self.insert_log(str(year), doc)
        self.sign_in(1)
        done = threading.Event()
        with patch.object(firmware, "forget_misses"), patch.object(
                firmware, "retry_stored", side_effect=lambda *a, **k: done.set() or 0) as retry:
            self.client.post("/api/retry-firmware-commits")
            self.assertTrue(done.wait(5))
        self.assertEqual(retry.call_args.args[1], [ids[2024], ids[2023], ids[2022]])

    def test_the_progress_of_the_retry_can_be_followed(self):
        doc = fixture()
        with patch.object(firmware, "resolve", return_value={"resolution": "revision_unresolved"}):
            firmware.enrich(doc, None)
        self.insert_log("followed", doc)
        url = "/api/retry-firmware-commits"
        self.assertEqual(self.client.get(url).status_code, 403)
        self.sign_in(1)
        looking, go_on = threading.Event(), threading.Event()

        def slow(_con, _ids, progress, waiting, **_options):
            progress(0, 0, 0)
            waiting(True)
            looking.set()
            go_on.wait(5)
            progress(1, 0, 1)
            return 1

        with patch.object(firmware, "forget_misses"), patch.object(firmware, "retry_stored", side_effect=slow):
            self.client.post(url)
            self.assertTrue(looking.wait(5))
            self.assertEqual(self.client.get(url).json,
                             {"running": True, "failed": False, "done": 0, "total": 1, "found": 0,
                              "unanswered": 0, "waiting": True})
            self.assertEqual(self.client.post(url).status_code, 409)
            go_on.set()
            for thread in threading.enumerate():
                if thread.name == "firmware-commits":
                    thread.join(5)
        self.assertEqual(self.client.get(url).json,
                         {"running": False, "failed": False, "done": 1, "total": 1, "found": 0,
                          "unanswered": 1, "waiting": False})

    def test_the_secondary_rate_limit_is_not_denied_access(self):
        for message, resolution in (("You have exceeded a secondary rate limit.", "github_access_or_rate_limit"),
                                    ("Resource not accessible", "github_access_denied")):
            error = HTTPError("https://api.github.com", 403, "Forbidden", {"X-RateLimit-Remaining": "20"},
                              io.BytesIO(json.dumps({"message": message}).encode()))
            with patch.object(firmware, "build_opener") as opener:
                opener.return_value.open.side_effect = error
                with self.assertRaises(firmware.LookupError) as raised:
                    firmware.request_json("/search/commits", None)
            self.assertEqual(raised.exception.resolution, resolution)

    def test_an_empty_repository_does_not_have_the_commit(self):
        def answer(message):
            return HTTPError("https://api.github.com", 409, "Conflict", {},
                             io.BytesIO(json.dumps({"message": message}).encode()))

        with patch.object(firmware, "build_opener") as opener:
            opener.return_value.open.side_effect = answer("Git Repository is empty.")
            self.assertIsNone(firmware.commit_in("example/empty", "a" * 40, None))
            opener.return_value.open.side_effect = answer("Conflict")
            with self.assertRaises(firmware.LookupError):
                firmware.commit_in("example/other", "a" * 40, None)

    def test_a_blocked_fork_does_not_end_the_search(self):
        commit = "a" * 40
        items = [{"sha": commit, "repository": {"full_name": name}} for name in ("blocked/paparazzi", "good/paparazzi")]
        denied = firmware.LookupError("github_access_denied", "denied")
        answers = [{"total_count": 2, "incomplete_results": False, "items": items}, denied,
                   {"source": {"full_name": firmware.UPSTREAM}}]
        with patch.object(firmware, "request_json", side_effect=answers), patch.object(
                firmware, "commit_in", return_value=METADATA) as commit_in:
            self.assertEqual(firmware.search_public(commit, None), METADATA)
        self.assertEqual(commit_in.call_args.args[0], "good/paparazzi")

    def test_parse_pipeline_enriches_and_persists_without_workers(self):
        doc = fixture()
        log_id = self.insert_log("pipeline", doc)
        relative = "firmware-pipeline.data.gz"
        path = self.ns["STORAGE_DIR"] / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(path, "wb") as handle:
            handle.write(b"0 5 GPS 3 0 292721750\n")
        self.addCleanup(path.unlink, missing_ok=True)
        self.con.execute("UPDATE logs SET data_path=?,status='queued' WHERE id=?", (relative, log_id))
        self.con.commit()

        def parser(_cmd, stdout, stderr):
            stdout.write(json.dumps(doc).encode())
            return SimpleNamespace(returncode=0)

        with patch.object(self.ns["subprocess"], "run", side_effect=parser), patch.object(
                firmware, "resolve", return_value=METADATA) as resolve:
            self.ns["parse_log"](log_id)
        row = self.con.execute("SELECT * FROM logs WHERE id=?", (log_id,)).fetchone()
        self.assertEqual(row["status"], "done", row["error"])
        self.assertEqual(row["start_utc"], "2023-09-08T14:25:00.000Z")
        self.assertEqual(row["date_estimated"], 1)
        self.assertEqual(json.loads(row["timing"])["status"], "estimated")
        resolve.assert_called_once()
        if row["paths_file"]:
            (self.ns["STORAGE_DIR"] / row["paths_file"]).unlink(missing_ok=True)

    def test_estimate_persists_and_manual_confirmation_survives_reparse(self):
        doc = fixture()
        with patch.object(firmware, "resolve", return_value=METADATA):
            firmware.enrich(doc, "/fixture")
        log_id = self.insert_log("estimate", doc)
        flight_id = self.con.execute("SELECT id FROM flights").fetchone()[0]
        for url in (f"/api/logs/{log_id}", f"/api/flights/{flight_id}/detail"):
            result = self.client.get(url).json
            self.assertEqual(result["timing"], doc["log"]["timing"])
        row = self.client.get("/api/logbook?view=overview").json[0]
        self.assertTrue(row["date_estimated"])
        self.assertTrue(self.client.get(f"/api/logs/{log_id}").json["date_estimated"])
        response = self.client.put(f"/api/logs/{log_id}/date", json={"date_override": "2023-09-15"})
        self.assertEqual(response.status_code, 200)
        from core import db
        db.store_parsed(self.con, log_id, doc, None)
        self.con.commit()
        result = self.client.get(f"/api/logs/{log_id}").json
        self.assertFalse(result["date_estimated"])
        self.assertEqual(result["timing"]["status"], "manual")
        self.assertEqual(result["timing"]["parsed_status"], "estimated")
        self.assertEqual(result["start_utc"], "2023-09-15T14:25:00.000Z")

    def test_estimated_recordings_do_not_automatically_merge(self):
        doc = fixture()
        with patch.object(firmware, "resolve", return_value=METADATA):
            firmware.enrich(doc, "/fixture")
        doc["log"]["type"] = "onboard_sd"
        self.insert_log("sd", doc)
        verified = copy.deepcopy(doc)
        verified["log"]["type"] = "gcs"
        verified["log"]["timing"]["estimated"] = False
        verified["log"]["timing"]["status"] = "valid"
        self.insert_log("gcs", verified)
        rows = self.client.get("/api/logbook").json
        self.assertEqual(len(rows), 2)
        self.assertEqual(sum(r["date_estimated"] for r in rows), 1)
