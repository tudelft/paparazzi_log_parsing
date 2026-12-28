"""Uploads that fail or do not fit the log that is there, and damaged logs in the pages and at the start."""
import errno
import gzip
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from logbook import date_suggest, parser_process

from .test_historical import AppTests
from .test_setting_value_names import DATA, LOG, PARSER

NO_SPACE = OSError(errno.ENOSPC, "Insufficient local temporary disk space")


class StoredLogTests(AppTests):
    raw = b"the bytes of the log\n" * 50

    def ingest(self, data_name, log=None):
        relative = f"local/checks-{data_name}-{log is not None}"
        stage = self.ns["ingest_stage"](relative)
        stage.mkdir(parents=True)
        self.addCleanup(self.ns["drop_stage"], stage)
        (stage / data_name).write_bytes(self.raw)
        if log is not None:
            (stage / "companion.log").write_bytes(log)
        ingest_id = self.ns["insert_ingest"](self.con, "pair", data_name, relative, data_name,
                                             "companion.log" if log is not None else None, len(self.raw), 2)
        self.ns["run_ingest"](ingest_id)
        return self.con.execute("SELECT * FROM ingest WHERE id=?", (ingest_id,)).fetchone()

    def stored(self, column):
        path = self.con.execute("SELECT * FROM logs").fetchone()[column]
        return path and gzip.decompress((self.ns["STORAGE_DIR"] / path).read_bytes())

    def tearDown(self):
        for row in self.con.execute("SELECT data_path, log_path FROM logs"):
            for path in filter(None, row):
                (self.ns["STORAGE_DIR"] / path).unlink(missing_ok=True)
        super().tearDown()

    def test_companion_does_not_replace_a_log_stored_from_a_log_file(self):
        self.con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at)"
                         " VALUES (1,'a.log',?,?,'done','now')", self.stored_as("a.log"))
        self.con.commit()
        receipt = self.ingest("a.data", log=b"something else")
        self.assertEqual((receipt["status"], receipt["log_id"]), ("duplicate", 1))
        self.assertEqual(self.stored("data_path"), self.raw)
        self.assertIsNone(self.stored("log_path"))

    def stored_as(self, name):
        sha = hashlib.sha256(self.raw).hexdigest()
        source = self.ns["TMP_DIR"] / "original"
        source.parent.mkdir(parents=True, exist_ok=True)
        source.write_bytes(self.raw)
        self.addCleanup(source.unlink)
        return sha, self.ns["store_files"](sha, name, source, None)[0]

    def test_missing_companion_is_added_to_a_data_file(self):
        self.assertEqual(self.ingest("b.data")["status"], "stored")
        self.assertIsNone(self.stored("log_path"))
        self.assertEqual(self.ingest("b.data", log=b"messages")["status"], "duplicate")
        self.assertEqual(self.stored("data_path"), self.raw)
        self.assertEqual(self.stored("log_path"), b"messages")


class FailedZipTests(AppTests):
    def upload(self, damaged=False):
        """A queued ZIP with two logs: (its ingest number, its staging folder)."""
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w") as archive:
            archive.writestr("one.bbl", b"H Product:Blackbox 1")
            archive.writestr("two.bbl", b"H Product:Blackbox 2")
        data = content.getvalue()
        if damaged:
            data = data.replace(b"Blackbox 2", b"Blackbox 3", 1)
        response = self.client.post("/api/upload", data={"names": ["logs.zip"],
                                                         "files": [(io.BytesIO(data), "logs.zip")]})
        response.request.input_stream.close()
        ingest_id = response.json["results"][0]["ingest_id"]
        row = self.con.execute("SELECT * FROM ingest WHERE id=?", (ingest_id,)).fetchone()
        stage = self.ns["ingest_stage"](row["stage_dir"])
        self.addCleanup(self.ns["drop_stage"], stage)
        self.assertTrue((stage / row["data_name"]).exists())
        return ingest_id, stage

    def queued(self, ingest_id):
        return self.con.execute("SELECT * FROM ingest WHERE id!=?", (ingest_id,)).fetchall()

    def test_full_disk_while_unpacking_leaves_no_files(self):
        ingest_id, stage = self.upload()
        with patch.object(self.ns["storage"], "ensure_space", side_effect=NO_SPACE):
            with self.assertRaises(OSError):
                self.ns["run_ingest"](ingest_id)
        self.assertFalse(stage.exists())
        self.assertEqual(self.queued(ingest_id), [])

    def test_damaged_member_leaves_no_files(self):
        ingest_id, stage = self.upload(damaged=True)
        self.ns["run_ingest"](ingest_id)
        row = self.con.execute("SELECT status, error FROM ingest WHERE id=?", (ingest_id,)).fetchone()
        self.assertEqual(tuple(row), ("error", "not a valid zip file"))
        self.assertFalse(stage.exists())

    def test_failure_while_queuing_keeps_the_logs_that_wait(self):
        ingest_id, stage = self.upload()
        real = self.ns["insert_ingest"]
        calls = []

        def second_fails(*args, **kwargs):
            calls.append(args)
            if len(calls) == 2:
                raise NO_SPACE
            return real(*args, **kwargs)
        with patch.dict(self.ns, insert_ingest=second_fails):
            with self.assertRaises(OSError):
                self.ns["run_ingest"](ingest_id)
        waiting, = self.queued(ingest_id)
        files = [path for path in stage.rglob("*") if path.is_file()]
        self.assertEqual(files, [self.ns["ingest_stage"](waiting["stage_dir"]) / waiting["data_name"]])

    def test_start_removes_files_of_earlier_failures_only(self):
        failed, failed_stage = self.upload()
        waiting, waiting_stage = self.upload()
        self.con.execute("UPDATE ingest SET status='error' WHERE id=?", (failed,))
        self.assertEqual(self.ns["clear_failed_uploads"](self.con), 1)
        self.assertFalse(failed_stage.exists())
        self.assertTrue(waiting_stage.exists())
        self.assertEqual(self.ns["clear_failed_uploads"](self.con), 0)


class DamagedLogTests(AppTests):
    def add_log(self, name="flight.data", checks="[]"):
        """A log with a start in year 1 and a flight in year 9999, with its date set by hand."""
        self.con.execute(
            "INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id,start_utc,"
            "date_override) VALUES (1,?,'a','a.gz','done','now',2,1,'0001-01-01T00:00:00Z','2026-05-01')", (name,))
        self.con.execute("INSERT INTO aircraft(id,log_id,ac_id,name,drone_id,preflight_checks) VALUES (1,1,1,'D',1,?)",
                         (checks,))
        self.con.execute("INSERT INTO flights(id,aircraft_id,idx,project_id,takeoff_utc,landing_utc,duration_s,"
                         "has_gps_position) VALUES (1,1,1,1,'9999-12-01T10:00:00Z','9999-12-01T10:10:00Z',600,0)")
        self.con.commit()

    def assert_pages_work(self):
        self.sign_in(1)
        for path in ("/api/logbook", "/api/logs", "/api/home", "/api/flights/1/detail"):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, (path, response.get_data(as_text=True)[:300]))

    def test_times_too_far_apart_stay_as_logged(self):
        self.assertEqual(self.ns["shift_iso"]("9999-12-01T10:00:00Z", 700000), "9999-12-01T10:00:00Z")
        self.assertEqual(self.ns["shift_iso"]("2026-01-01T10:00:00Z", 1), "2026-01-02T10:00:00Z")
        self.add_log()
        self.assert_pages_work()
        self.ns["assign_open_flights"](self.con)

    def test_checklist_with_an_invalid_character(self):
        self.add_log(checks=json.dumps([{"text": "special: wing \ud800 test", "time_s": 1}]))
        self.assert_pages_work()

    def test_digits_that_are_not_numbers_in_a_file_name(self):
        for name in ("log²3.data", "log" + "9" * 5000 + ".data"):
            date_suggest.natural_order(name)
        names = ["log10.data", "log2.data", "10.data", "log²3.data"]
        self.assertEqual(sorted(names, key=date_suggest.natural_order)[:3], ["10.data", "log2.data", "log10.data"])
        self.add_log(name="log²3.data")
        self.assert_pages_work()

    def test_parser_output_with_invalid_text_becomes_valid(self):
        script = "import sys; sys.stdout.buffer.write(b'{\"a\": \"x\\xed\\xa0\\x80y\"}')"
        folder = self.ns["TMP_DIR"]
        folder.mkdir(parents=True, exist_ok=True)
        document = parser_process.read_document([sys.executable, "-c", script], folder, timeout_s=20,
                                                memory_bytes=2 ** 30)
        document["a"].encode()
        self.assertTrue(document["a"].startswith("x") and document["a"].endswith("y"))


class ParserTimeTests(unittest.TestCase):
    @unittest.skipUnless(PARSER.is_file(), "parser not built")
    def test_times_after_year_9999_are_left_out(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "26_11_19__10_25_00_SD.data"
            path.write_text(DATA.replace("61 5 ", "400000000000 5 "))
            path.with_suffix(".log").write_text(LOG)
            done = subprocess.run([str(PARSER), str(path)], capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr[:300])
        self.assertRegex(done.stdout, r'"first_data_utc": "2026-')
        self.assertNotRegex(done.stdout, r'"\d{5,}-\d\d-\d\dT')


class StartTests(AppTests):
    def test_one_failing_correction_does_not_stop_the_others(self):
        done = []

        def fails(con):
            con.execute("UPDATE projects SET name='half done' WHERE id=1")
            raise ValueError("damaged log")
        with patch.dict(self.ns, assign_open_flights=fails, clear_failed_uploads=done.append):
            with self.assertLogs(self.app.logger, "ERROR") as logged:
                self.ns["repair_data"](self.con)
        self.assertEqual(len(logged.records), 1)
        self.assertIn("damaged log", logged.output[0])
        self.assertEqual(done, [self.con])
        self.assertEqual(self.con.execute("SELECT name FROM projects WHERE id=1").fetchone()[0], "Research")
