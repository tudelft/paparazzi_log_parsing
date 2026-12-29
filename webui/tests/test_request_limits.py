"""Crafted files and requests must not keep the server busy: linear searches, small bodies without a sign-in."""
import re
import subprocess
import tempfile
import time
import unittest
import zlib
from pathlib import Path
from unittest.mock import patch

from accounts import accounts
from core import db
from fleet import fleet, servo_units
from training import qualifications

from .test_historical import AppTests

SIZE = 400_000  # characters; searched again from every one of them this takes far longer than LIMIT_S
LIMIT_S = 5


def pdf_of(*streams):
    return b"%PDF-1.4\n" + b"".join(b"1 0 obj<<>>stream\n" + zlib.compress(s) + b"\nendstream\nendobj\n"
                                    for s in streams)


class CraftedFileTests(unittest.TestCase):
    def setUp(self):
        started = time.process_time()
        self.addCleanup(lambda: self.assertLess(time.process_time() - started, LIMIT_S))

    def read(self, content):
        with tempfile.NamedTemporaryFile() as file:
            file.write(content)
            file.flush()
            chunks = qualifications.pdf_chunks(file.name, False)
            return chunks, qualifications.pdf_texts(file.name, False, readable=True, chunks=chunks)

    def test_pdf_text_with_open_brackets(self):
        for part in (b"(", b"(\\)", b"(\\", b"BT", b"BT <00", b"<"):
            with self.subTest(part):
                self.read(pdf_of(part * (SIZE // len(part))))

    def test_pdf_streams_without_an_end(self):
        self.assertEqual(len(self.read(b"%PDF-1.4\n" + b"stream\n" * SIZE)[0]), 1)
        self.assertEqual(len(self.read(b"%PDF-1.4\n" + b"stream\n" * SIZE + b"endstream")[0]), 2)

    def test_pdf_fonts(self):
        text = b"BT <0000> Tj ET " * 1000
        for part in (b"beginbfchar", b"beginbfrange", b"<00><00>[", b"<0000><ffff><0000>"):
            with self.subTest(part):
                self.read(pdf_of(text, b"beginbfrange " + part * (SIZE // len(part)) + b" endbfrange"))
        # odd or too long codes and texts beyond the last character are no error
        self.read(pdf_of(text, b"beginbfrange <0><1><0> <00><ffff><00> <0000><0002><ffff> endbfrange"))

    def test_pdf_font_work_is_limited(self):
        font = b"beginbfchar <0000> <0041> endbfchar"
        with patch.multiple(qualifications, PDF_FONTS_MAX=3, PDF_GLYPH_BUDGET=8):
            texts = self.read(pdf_of(b"BT <0000> Tj ET", *[font] * 5))[1]
        self.assertEqual(texts.count(b"A"), 2)

    def test_pdf_strings(self):
        strings = lambda data: list(qualifications.pdf_strings(data))  # noqa: E731
        self.assertEqual(strings(rb"(a) x (b \) c)(d\\)(e(f) (open \)"), [b"a", rb"b \) c", rb"d\\", b"e(f"])
        self.assertEqual(list(qualifications.between(b"BT a ET ET BT b BT ET BT c", b"BT", b"ET")), [b" a ", b" b BT "])

    def test_airframe_and_model(self):
        for text in ("a" * SIZE, "<airframe " * (SIZE // 10), "<servo " * (SIZE // 7)):
            with self.subTest(text[:9]):
                db.contents_hash(text)
                db.config_names({"xml": {"airframe": text}})
                servo_units.airframe_servos(text)
                servo_units.airframe_servos(f"<servo {text[1:]}>")
        self.assertIsNone(fleet.model_format("a.obj", b"\n" * SIZE))
        self.assertEqual(fleet.model_format("a.obj", b"# cube\n\n  v 0 0 0\r\n\tf 1 2 3\n"), "obj")

    def test_names_are_read_as_before(self):
        xml = """<airframe a="1" NAME = 'Quad'><servo NO="0" name="S1" min="1" neutral="2" max="3"/></airframe>"""
        self.assertEqual(db.config_names({"xml": {"airframe": xml}})[0], "Quad")
        self.assertIn("name = 'Quad'><servo no=\"0\" name=", db.lower_attribute_names(xml))
        self.assertEqual([s["name"] for s in servo_units.airframe_servos(xml)], ["S1"])


class PublicBodyTests(AppTests):
    def setUp(self):
        super().setUp()
        accounts._failures.clear()
        self.addCleanup(accounts._failures.clear)

    def test_large_bodies_are_refused_without_a_sign_in(self):
        client = self.app.test_client()
        large = "x" * (self.ns["PUBLIC_BODY_MAX"] + 1)
        for path in ("/login", "/api/cli-login", "/api/cli-login/token"):
            with self.subTest(path):
                self.assertEqual(client.post(path, json={"username": large}).status_code, 413)
                self.assertEqual(client.post(path, data={"username": large}).status_code, 413)
        with patch("accounts.accounts.saml.saml_enabled", return_value=True):
            self.assertEqual(client.post("/saml/acs", data={"SAMLResponse": large}).status_code, 413)

    def test_no_long_or_odd_usernames(self):
        client = self.app.test_client()
        for username in ("x" * 101, ["x"], 1):
            self.assertEqual(client.post("/login", json={"username": username, "password": "p"}).status_code, 401)
        self.assertEqual(accounts._failures, {})

    def test_failed_sign_ins_are_forgotten(self):
        with patch("accounts.accounts.time.time", return_value=1000) as clock:
            for _ in range(accounts.MAX_FAILURES):
                self.assertFalse(accounts.too_many_failures("a"))
                accounts.note_failure("a")
            self.assertTrue(accounts.too_many_failures("a"))
            self.assertFalse(accounts.too_many_failures("b"))
            self.assertEqual(list(accounts._failures), ["a"])  # asking keeps nothing
            clock.return_value += accounts.FAILURE_WINDOW_S
            self.assertFalse(accounts.too_many_failures("a"))
            accounts.note_failure("b")
        self.assertEqual(list(accounts._failures), ["b"])

    def test_installer_limits_what_needs_no_sign_in(self):
        script = (Path(__file__).resolve().parents[1] / "install.sh").read_text()
        functions = script[script.index("nginx_proxy() {"):script.index("# end proxy functions")]
        written = subprocess.run(["bash", "-c", functions + "\nnginx_proxy\ncaddy_proxy buffer_requests"], text=True,
                                 env={"PORT": "8000", "HOSTNAME_PUBLIC": "logs.example.org", "PATH": "/bin:/usr/bin"},
                                 capture_output=True, check=True).stdout
        self.assertEqual(written.count("{"), written.count("}"))
        self.assertIn("proxy_set_header Host $host;", written)
        public = re.compile(re.search(r"location ~ (\S+) \{\n\s*client_max_body_size 1m;", written).group(1))
        posts = {rule.rule for rule in self.app.url_map.iter_rules()
                 if rule.endpoint in self.ns["PUBLIC_ENDPOINTS"] and "POST" in rule.methods}
        self.assertIn("/login", posts)
        self.assertEqual([path for path in posts if not public.match(path)], [])


if __name__ == "__main__":
    unittest.main()
