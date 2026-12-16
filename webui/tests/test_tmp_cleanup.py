import tempfile
from pathlib import Path
from unittest.mock import patch

from .test_historical import AppTests


class TmpCleanupTests(AppTests):
    def test_leftovers_of_a_stopped_process_are_removed_at_start(self):
        with tempfile.TemporaryDirectory() as folder:
            tmp = Path(folder) / "tmp"
            (tmp / "parse-abc").mkdir(parents=True)
            (tmp / "parse-abc" / "log.data").write_bytes(b"x" * 10)
            (tmp / "out.json").write_text("{}")
            (tmp / ".compress-1").write_bytes(b"z")
            kept = Path(folder) / "kept.txt"
            kept.write_text("outside tmp")
            with patch.dict(self.ns, {"TMP_DIR": tmp}):
                self.assertEqual(self.ns["clear_tmp"](), 3)
                self.assertEqual(list(tmp.iterdir()), [])
                self.assertEqual(self.ns["clear_tmp"](), 0)
            self.assertTrue(kept.is_file())

    def test_missing_tmp_is_fine(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(self.ns, {"TMP_DIR": Path(folder) / "none"}):
            self.assertEqual(self.ns["clear_tmp"](), 0)
