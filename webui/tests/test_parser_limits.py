"""Logs that would make a parser crash, hang or use very much memory cost only that log, not the server."""
import hashlib
import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from core import db
from logbook import mav_parse, parser_process

from .test_historical import AppTests
from .test_mav_parse import _tiny_ap_log, _tiny_tlog, _tiny_ulog
from .test_setting_value_names import DATA, LOG

BUILD = Path(__file__).resolve().parents[2] / "cpp" / "build"
PARSER, DECODER = BUILD / "paparazzi_log_parsing", BUILD / "blackbox_decode"
TINY_BLACKBOX = Path(__file__).parent / "fixtures" / "blackbox_tiny.bfl"
MEMORY = 1024 ** 3


def python(code):
    return [sys.executable, "-c", code]


class FolderTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)


class ParserProcessTests(FolderTests):
    def read(self, cmd, timeout_s=30, memory_bytes=MEMORY):
        return parser_process.read_document(cmd, self.folder, timeout_s=timeout_s, memory_bytes=memory_bytes)

    def test_document_and_error_message(self):
        self.assertEqual(self.read(python("print('{\"a\": 1}')")), {"a": 1})
        with self.assertRaisesRegex(RuntimeError, "^no protocol$"):
            self.read(python("import sys; sys.exit('no protocol')"))
        with self.assertRaisesRegex(RuntimeError, "exit code 3"):
            self.read(python("import sys; sys.exit(3)"))

    def test_stops_after_the_time_limit_with_the_programs_it_started(self):
        mark = self.folder / "mark"
        child = f"import time; time.sleep(2); open({str(mark)!r}, 'w')"
        code = f"import subprocess, sys; subprocess.run([sys.executable, '-c', {child!r}])"
        started = time.monotonic()
        with self.assertRaisesRegex(RuntimeError, "longer than 0.5 s"):
            self.read(python(code), timeout_s=0.5)
        self.assertLess(time.monotonic() - started, 2)
        time.sleep(2)
        self.assertFalse(mark.exists())

    def test_stops_at_too_much_output(self):
        with patch.object(parser_process, "MAX_OUTPUT_BYTES", 100_000):
            with self.assertRaisesRegex(RuntimeError, "too much output"):
                self.read(python("while True: print('x' * 10000)"))

    @unittest.skipUnless(hasattr(parser_process.resource, "prlimit"), "memory limit is for Linux only")
    def test_stops_at_too_much_memory(self):
        code = "import time; time.sleep(0.5); x = bytearray(400_000_000); print(len(x))"
        self.assertEqual(self.read(python(code)), 400_000_000)
        with self.assertRaisesRegex(RuntimeError, "MemoryError"):
            self.read(python(code), memory_bytes=200_000_000)

    def test_other_formats_give_the_same_document_in_their_own_process(self):
        makers = {"a.ulg": _tiny_ulog, "a.log": _tiny_ap_log, "a.tlog": _tiny_tlog}
        if DECODER.is_file():
            makers["a.bfl"] = lambda path: path.write_bytes(TINY_BLACKBOX.read_bytes())
        for name, make in makers.items():
            with self.subTest(name):
                path = self.folder / name
                make(path)
                kind = mav_parse.sniff(path)
                cmd = parser_process.python_command(path, sha256="ab", path_rate=5, log_type=kind,
                                                    blackbox_decode=str(DECODER))
                here = mav_parse.parse(path, sha256="ab", path_rate=5, log_type=kind, blackbox_decode=str(DECODER))
                self.assertEqual(self.read(cmd), json.loads(json.dumps(here)))

    def test_other_formats_give_only_the_reason_of_an_error(self):
        path = self.folder / "a.bfl"
        path.write_bytes(b"H Product:nothing\n")
        cmd = parser_process.python_command(path, sha256="ab", path_rate=5, log_type=mav_parse.LOG_BLACKBOX,
                                            blackbox_decode=str(DECODER))
        with self.assertRaisesRegex(RuntimeError, r"^not a Blackbox log: a\.bfl$"):
            self.read(cmd)


@unittest.skipUnless(DECODER.is_file(), "blackbox_decode not built")
class BlackboxDecoderTests(FolderTests):
    FRAMES = b"I\x01\x01I\x02\x05I\x03\x09"

    def decode(self, names=b"loopIteration,time", encoding=b"1,1", headers=b"", frames=FRAMES):
        path = self.folder / "log.bfl"
        path.write_bytes(b"H Product:Blackbox flight data recorder by Nicholas Sherlock\n" + headers +
                         b"H Field I name:" + names + b"\nH Field I signed:0,0\nH Field I predictor:0,0\n"
                         b"H Field I encoding:" + encoding + b"\nH features:0\n" + frames)
        done = subprocess.run([DECODER, "--stdout", "--merge-gps", "--unit-flags", "raw", path],
                              capture_output=True, timeout=10)
        self.assertEqual(done.returncode, 0, done.stderr[-300:])
        return done.stdout.decode().splitlines()

    def test_normal_log(self):
        self.assertEqual(len(self.decode()), 4)

    def test_field_indexes_outside_their_array(self):
        for field in (b"gyroADC[2000000]", b"servo[-90000]", b"axisP[99999999]", b"magADC[-7000000]",
                      b"accSmooth[5000000]", b"gyroData[-1]"):
            with self.subTest(field):
                rows = self.decode(names=b"loopIteration,time," + field, encoding=b"1,1,1",
                                   frames=b"I\x01\x01\x01I\x02\x05\x01I\x03\x09\x01")
                self.assertEqual(len(rows), 4)

    def test_too_many_fields(self):
        self.decode(names=b",".join([b"a"] * 3000))
        self.decode(names=b",".join([b"a"] * 1024), encoding=b",".join([b"9"] * 1023 + [b"8"]),
                    frames=b"I" + b"\x01" * 40)

    def test_long_firmware_revision(self):
        for revision in (b"Betaflight " + b"A" * 150, b"A" * 900, b"Betaflight", b""):
            with self.subTest(revision[:12]):
                self.assertEqual(len(self.decode(headers=b"H Firmware revision:" + revision + b"\n")), 4)

    def test_frame_intervals_that_never_give_a_frame(self):
        frames = b"I\x01\x01P\x01\x01I\x02\x02"
        for interval in (b"H P interval:1/0\n", b"H I interval:32\nH P interval:0/7\n",
                         b"H I interval:2000000000\nH P interval:1/2000000000\n"):
            with self.subTest(interval):
                self.decode(headers=interval, frames=frames)

    def test_bytes_between_the_headers(self):
        self.decode(headers=b"\nx\n")

    def test_one_time_limit_for_all_logs_in_a_file(self):
        slow = self.folder / "slow"  # lists 50 logs, then takes 0.2 s for each
        slow.write_text("#!/bin/sh\ncase \"$*\" in\n*--index*) sleep 0.2; echo time; echo 1;;\n"
                        "*) echo 'choose a log' >&2; exit 1;;\nesac\n")
        slow.chmod(0o755)
        indexes = [(i, 0, 10) for i in range(50)]
        with patch.object(mav_parse, "BLACKBOX_DECODE_TIMEOUT_S", 1), \
                patch.object(mav_parse, "_blackbox_indexes", return_value=indexes):
            started = time.monotonic()
            with self.assertRaisesRegex(RuntimeError, "timed out"):
                for _headers, stream in mav_parse._blackbox_row_streams(TINY_BLACKBOX, str(slow)):
                    list(stream)
            self.assertLess(time.monotonic() - started, 5)


@unittest.skipUnless(PARSER.is_file(), "parser not built")
class PaparazziParserTests(FolderTests):
    def parse(self, log, data):
        (self.folder / "a.log").write_text(log)
        path = self.folder / "a.data"
        path.write_text(data)
        started = time.monotonic()
        done = subprocess.run([PARSER, "--sha256", "ab", path], capture_output=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr[-300:])
        self.assertLess(time.monotonic() - started, 5)
        return done.stdout

    def log(self, name):
        return LOG.replace("nav.radius", name)

    def test_long_names_are_not_repeated_whole(self):
        name = "é" * 50_000
        out = self.parse(self.log(name), DATA + "".join(f"{i} 5 DL_VALUE 1 {i}\n" for i in range(62, 2000)))
        self.assertLess(len(out), 2_000_000)
        aircraft = json.loads(out)["aircraft"][0]
        self.assertEqual(aircraft["settings"][1]["var"], "é" * 100)  # whole characters
        self.assertEqual({change["var"] for change in aircraft["settings_changes"]["timeline"][1:]}, {"é" * 100})

    def test_entities(self):
        self.assertIn(b'"a<b&cAB&bad;&"', self.parse(self.log("a&lt;b&amp;c&#65;&#x42;&bad;&"), DATA))
        self.parse(self.log("&" * 1_000_000 + ";"), DATA)


class ParseLogTests(AppTests):
    def setUp(self):
        super().setUp()
        source = tempfile.TemporaryDirectory()
        self.addCleanup(source.cleanup)
        raw = b"12.0 7 GPS 1 2 3\n"
        data, companion = Path(source.name) / "a.data", Path(source.name) / "a.log"
        data.write_bytes(raw)
        companion.write_bytes(b"<protocol></protocol>")
        sha = hashlib.sha256(raw).hexdigest()
        data_rel, log_rel = self.ns["store_files"](sha, "a.data", data, companion)
        for rel in (data_rel, log_rel):
            self.addCleanup((self.ns["STORAGE_DIR"] / rel).unlink, missing_ok=True)
        self.log_id = self.con.execute(
            "INSERT INTO logs(name,sha256,data_path,log_path,status,uploaded_at) "
            "VALUES ('a.data',?,?,?,'queued','now')", (sha, data_rel, log_rel)).lastrowid
        self.con.commit()

    def row(self):
        return self.con.execute("SELECT * FROM logs WHERE id=?", (self.log_id,)).fetchone()

    def test_time_limit_gives_the_log_an_error(self):
        slow = Path(self.ns["DATA_DIR"]) / "slow"
        slow.write_text("#!/bin/sh\nexec sleep 30\n")
        slow.chmod(0o755)
        with patch.dict(self.ns, FASTREADER=str(slow)), patch.dict("os.environ", LOGDB_PARSE_TIMEOUT_S="1"):
            self.ns["parse_log"](self.log_id)
        self.assertEqual((self.row()["status"], self.row()["parse_starts"]), ("error", 0))
        self.assertIn("longer than 1 s", self.row()["error"])
        self.assertEqual(list(self.ns["TMP_DIR"].iterdir()), [])

    def test_log_that_keeps_stopping_the_server_is_not_parsed_again(self):
        requeue, limit = self.ns["requeue_interrupted_logs"], self.ns["MAX_PARSE_STARTS"]
        for start in range(1, limit + 1):
            self.con.execute("UPDATE logs SET status='parsing', parse_starts=parse_starts+1")
            requeue(self.con)
            self.assertEqual(self.row()["status"], "queued" if start < limit else "error")
        self.assertEqual(self.row()["parse_starts"], 0)  # parsing it again by hand starts counting again
        requeue(self.con)
        self.assertEqual(self.row()["status"], "error")

    def test_worker_goes_on_after_an_error(self):
        class Stop(BaseException):
            pass

        with patch.dict(self.ns, parse_log=unittest.mock.Mock(side_effect=[db.sqlite3.OperationalError("busy"), Stop])):
            for log_id in (1, 2):
                self.ns["jobs"].put(log_id)
            with self.assertLogs(self.app.logger, "ERROR"), self.assertRaises(Stop):
                self.ns["worker"]()


class DatabaseTests(FolderTests):
    def test_existing_database_gets_the_new_column(self):
        path = str(self.folder / "logs.db")
        db.init(path)
        con = db.sqlite3.connect(path)
        self.addCleanup(con.close)
        for (name,) in con.execute("SELECT name FROM sqlite_master WHERE type='trigger'").fetchall():
            con.execute(f'DROP TRIGGER "{name}"')  # they name the column; made again by init
        con.execute("ALTER TABLE logs DROP COLUMN parse_starts")
        con.commit()
        for _ in range(2):
            db.init(path)
        self.assertIn("parse_starts", {row[1] for row in con.execute("PRAGMA table_info(logs)")})
