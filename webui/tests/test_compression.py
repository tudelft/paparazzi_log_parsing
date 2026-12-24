import gzip
import json
import re
from pathlib import Path

import web
from core import page_scripts
from logbook import pages

from .test_historical import AppTests


class CompressionAndCachingTests(AppTests):
    """Large answers are gzipped for browsers that accept it; the page scripts are cached and revalidated (304)."""

    def test_large_json_is_gzipped_only_when_accepted(self):
        self.sign_in(1)
        # a JSON answer above the 16 KB threshold, from a route that does not compress by itself
        app = self.app
        app.add_url_rule("/api/test-large-json", "test_large_json", lambda: app.json.response(items=["x" * 40] * 1000))
        plain = self.client.get("/api/test-large-json")
        self.assertNotIn("Content-Encoding", plain.headers)
        packed = self.client.get("/api/test-large-json", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(packed.headers["Content-Encoding"], "gzip")
        self.assertIn("Accept-Encoding", packed.headers["Vary"])
        self.assertEqual(json.loads(gzip.decompress(packed.data)), json.loads(plain.data))
        small = self.client.get("/api/me", headers={"Accept-Encoding": "gzip"})
        self.assertNotIn("Content-Encoding", small.headers)

    def test_page_scripts_are_revalidated(self):
        for path in ("/theme.js", "/theme.css", "/upload.js"):
            first = self.client.get(path)
            self.assertEqual(first.status_code, 200)
            self.assertEqual(first.headers["Cache-Control"], "no-cache")
            again = self.client.get(path, headers={"If-None-Match": first.headers["ETag"]})
            self.assertEqual(again.status_code, 304, path)

    def test_theme_js_has_every_theme_file(self):
        static = Path(pages.__file__).resolve().parents[1] / "static"
        files = {path.name for path in static.glob("theme-*.js")}
        self.assertEqual(files, {f"theme-{part}.js" for part in pages.THEME_PARTS})
        self.assertEqual(len(files), len(pages.THEME_PARTS))
        source = self.client.get("/theme.js").get_data(as_text=True)
        for name in files:
            self.assertIn((static / name).read_text(encoding="utf-8"), source, name)

    def test_upload_js_has_every_upload_file(self):
        static = Path(pages.__file__).resolve().parents[1] / "static"
        files = {path.name for path in static.glob("upload-*.js")}
        self.assertEqual(files, {f"upload-{part}.js" for part in pages.UPLOAD_PARTS})
        self.assertEqual(len(files), len(pages.UPLOAD_PARTS))
        source = self.client.get("/upload.js").get_data(as_text=True)
        for name in files:
            self.assertIn((static / name).read_text(encoding="utf-8"), source, name)
        self.assertTrue(source.endswith((static / "upload.js").read_text(encoding="utf-8")))  # it uses the parts

    def test_model_editor_js_has_every_part(self):
        static = Path(pages.__file__).resolve().parents[1] / "static"
        files = {path.name for path in static.glob("model-editor-*.js")}
        self.assertEqual(files, {f"model-editor-{part}.js" for part in pages.MODEL_EDITOR_PARTS})
        self.assertEqual(len(files), len(pages.MODEL_EDITOR_PARTS))
        source = self.client.get("/model-editor.js").get_data(as_text=True)
        for name in files:
            self.assertIn((static / name).read_text(encoding="utf-8"), source, name)
        self.assertTrue(source.endswith((static / "model-editor.js").read_text(encoding="utf-8")))


class PageScriptTests(AppTests):
    """The script files of a page are sent joined, one script per group (core/page_scripts.py)."""

    def test_pages_send_their_scripts_joined(self):
        static = web.PAGES_DIR
        for path in sorted(static.glob("*.html")):
            wanted = page_scripts.SCRIPT.findall(path.read_text(encoding="utf-8"))
            served = []
            for src in re.findall(r'<script src="/([^"]+)"></script>', page_scripts.page_html(static, path.name)):
                if not src.startswith("page-scripts/"):
                    served.append(src)
                    continue
                source = self.client.get("/" + src).get_data(as_text=True)
                names = re.findall(r"^// ==== ([\w-]+\.js)$", source, flags=re.M)
                for name in names:
                    self.assertIn((static / name).read_text(encoding="utf-8"), source, name)
                served += names
            self.assertEqual(served, wanted, path.name)  # every file, once and in the page's order

    def test_joined_scripts_are_revalidated(self):
        first = self.client.get("/page-scripts/flight-1.js")
        self.assertEqual((first.status_code, first.headers["Cache-Control"]), (200, "no-cache"))
        again = self.client.get("/page-scripts/flight-1.js", headers={"If-None-Match": first.headers["ETag"]})
        self.assertEqual(again.status_code, 304)
        for missing in ("flight-0", "flight-99", "nothing-1"):
            self.assertEqual(self.client.get(f"/page-scripts/{missing}.js").status_code, 404, missing)
