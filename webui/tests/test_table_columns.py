"""The Columns menu (static/table-columns.js): saved orders and the column keys of the pages that use it."""
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

STATIC = Path(__file__).resolve().parents[1] / "static"


def merge(saved, defaults):
    script = "globalThis.window = globalThis;\n" + (STATIC / "table-columns.js").read_text() + (
        f"\nconsole.log(JSON.stringify(TableColumns.mergeOrder({json.dumps(saved)}, {json.dumps(defaults)})))")
    return json.loads(subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True).stdout)


@unittest.skipUnless(shutil.which("node"), "needs node")
class SavedOrderTests(unittest.TestCase):
    def test_a_new_column_comes_after_the_one_it_follows_by_default(self):
        self.assertEqual(merge(["c", "a", "d"], ["a", "b", "c", "d"]), ["c", "a", "b", "d"])
        self.assertEqual(merge(["c", "b"], ["new", "b", "c"]), ["new", "c", "b"])
        self.assertEqual(merge(["c", "a"], ["a", "x", "y", "c"]), ["c", "a", "x", "y"])

    def test_nothing_saved_removed_and_repeated_columns(self):
        self.assertEqual(merge([], ["a", "b"]), ["a", "b"])
        self.assertEqual(merge(["gone", "b", "b", 3, "a"], ["a", "b"]), ["b", "a"])


class LogbookColumnTests(unittest.TestCase):
    def test_header_and_rows_have_every_column(self):
        read = lambda name: (STATIC / name).read_text()
        names = re.search(r"const COLUMNS = \[(.*?)\];", read("logbook-columns.js"), flags=re.S).group(1)
        columns = re.findall(r"'([^']+)'", names)
        header = re.search(r"<thead>.*?</thead>", read("logbook.html"), flags=re.S).group(0)
        self.assertEqual(re.findall(r'data-col="([^"]+)"', header), ["Select", *columns])
        # The cells of a row are written as 'Column': html; a column without one stays empty
        filled = lambda name: set(re.findall(r"^ +'([^']+)': ", read(name), flags=re.M))
        self.assertEqual(filled("logbook-rows.js"), set(columns))
        self.assertLessEqual(filled("logbook-log-rows.js"), set(columns))
        self.assertIn("No.", filled("logbook-log-rows.js"))



class DetailTableTests(unittest.TestCase):
    def test_every_column_has_its_own_key(self):
        script = (STATIC / "detail-tables.js").read_text()
        for name, first, last in (("FLIGHT_COLUMNS", "takeoff", "comment"), ("LOG_COLUMNS", "file", "download")):
            columns = re.search(rf"const {name} = \[(.*?)\n  \];", script, flags=re.S).group(1)
            keys = re.findall(r"\{key: '([^']+)'", columns)
            self.assertEqual((keys[0], keys[-1], len(set(keys))), (first, last, len(keys)))


if __name__ == "__main__":
    unittest.main()
