import hashlib
import io
import json
import re
import sqlite3
import tempfile
import time
import zipfile
import zlib
from pathlib import Path
from unittest.mock import patch

from training import licence_qr
from training import qualifications
from core import db
from core import storage
import web
from .test_historical import AppTests

PDF = b"%PDF-1.4\nTest evidence\n%%EOF\n"
PNG = b"\x89PNG\r\n\x1a\n" + b"test"
JPEG = b"\xff\xd8\xff\xe0" + b"test"


def certificate_pdf(number="NLD-RP-0123456789ab", compressed=True):
    """A minimal PDF whose page text holds the number split over two strings, as PDF writers do."""
    import zlib
    text = f"BT /F1 12 Tf 72 712 Td [(Certificate {number[:7]})-20({number[7:]})] TJ ET".encode()
    stream = zlib.compress(text) if compressed else text
    head = b"/Filter /FlateDecode " if compressed else b""
    return (b"%PDF-1.4\n1 0 obj << " + head + b"/Length " + str(len(stream)).encode() + b" >>\nstream\n"
            + stream + b"\nendstream\nendobj\n%%EOF\n")


def subset_font_pdf(number="NLD-RP-0123456789ab"):
    """A PDF that sets the number in an embedded subset font: glyph codes in hex, decoded by a ToUnicode CMap
    (one bfrange for letters and digits, as certificate generators write them)."""
    import zlib
    code = lambda ch: f"{ord(ch) - 29:04x}"  # glyph ids shifted from the character codes
    glyphs = "".join(code(ch) for ch in "Licence " + number)
    content = f"BT /F1 20 Tf 72 700 Td <{glyphs}>Tj ET".encode()
    cmap = (b"/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <ffff>"
            b" endcodespacerange 1 beginbfrange <" + code(" ").encode() + b"> <" + code("z").encode()
            + b"> <0020> endbfrange endcmap end end")
    out = b"%PDF-1.7\n"
    for body in (content, cmap):
        stream = zlib.compress(body)
        out += b"1 0 obj << /Filter /FlateDecode /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream\nendobj\n"
    return out + b"%%EOF\n"


def scan_pdf(number="NL.66.12345", upside_down=False):
    """A PDF page with the number in large Helvetica, optionally upside down: rasterised and read by OCR."""
    turn = b"-1 0 0 -1 612 792 cm " if upside_down else b""
    content = turn + b"BT /F1 36 Tf 72 600 Td (Licence No.: " + number.encode() + b") Tj ET"
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
               b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R"
               b" /Resources << /Font << /F1 5 0 R >> >> >>",
               b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream",
               b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = b"%PDF-1.4\n", []
    for i, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1) + b"".join(b"%010d 00000 n \n" % o for o in offsets)
    return out + b"trailer << /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)


def dated_pdf(number="NLD-RP-0123456789ab", start="12-03-2024", until="11-03-2029", birth="01-01-1990"):
    """A text PDF with the number and labelled dates in separate strings, and a date of birth that is not a validity."""
    import zlib
    lines = [f"Date of birth {birth}" if birth else "", f"Certificate {number}" if number else "",
             f"Valid from {start}" if start else "", f"Valid until {until}" if until else ""]
    text = " ".join(f"({line}) Tj 0 -14 Td" for line in lines if line)
    stream = zlib.compress(f"BT /F1 12 Tf 72 712 Td {text} ET".encode())
    return (b"%PDF-1.4\n1 0 obj << /Filter /FlateDecode /Length " + str(len(stream)).encode() + b" >>\nstream\n"
            + stream + b"\nendstream\nendobj\n%%EOF\n")


class QualificationTests(AppTests):
    def setUp(self):
        super().setUp()
        self.sign_in(1)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        old = self.app.config["QUALIFICATION_EVIDENCE_DIR"]
        self.app.config["QUALIFICATION_EVIDENCE_DIR"] = self.root
        self.addCleanup(self.app.config.__setitem__, "QUALIFICATION_EVIDENCE_DIR", old)
        self.tid = self.create_type("A1/A3", True)

    def create_type(self, name, required):
        r = self.client.post("/api/qualification-types",
                             json={"name": name, "requires_evidence": required,
                                   "requires_start": False, "requires_expiry": False})
        self.assertEqual(r.status_code, 200, r.json)
        return r.json["id"]

    def submit(self, uid=2, content=PDF, filename="evidence.pdf", tid=None, until="2028-06-30", start=""):
        data = {"type_id": str(tid or self.tid), "valid_until": until, "valid_from": start}
        if content is not None:
            data["evidence"] = (io.BytesIO(content), filename)
        r = self.client.post(f"/api/users/{uid}/qualifications", data=data)
        r.request.input_stream.close()
        return r

    def review(self, sid, action="approve"):
        return self.client.post(f"/api/qualification-submissions/{sid}/review", json={"action": action})

    def row(self, sid):
        return self.con.execute("SELECT * FROM qualification_submissions WHERE id=?", (sid,)).fetchone()

    def listing(self, uid=2):
        return self.client.get(f"/api/users/{uid}/qualifications")

    def test_admin_uploads_for_other_users_and_approves_self(self):
        r = self.submit()
        self.assertEqual(r.status_code, 201, r.json)
        sid = r.json["id"]
        self.assertEqual(self.row(sid)["submitted_by"], 1)
        self.assertEqual(self.row(sid)["user_id"], 2)
        self.assertEqual(self.row(sid)["status"], "pending")
        self.assertEqual(self.review(sid).status_code, 200)
        self.assertEqual(self.row(sid)["reviewed_by"], 1)
        own = self.submit(uid=1).json["id"]
        self.assertEqual(self.review(own).status_code, 200)
        self.assertEqual(self.row(own)["status"], "approved")

    def test_people_directory_keeps_approved_licences_and_evidence_private(self):
        sid = self.submit().json["id"]
        self.assertEqual(self.review(sid).status_code, 200)
        evidence = f"/api/qualification-submissions/{sid}/evidence"
        for uid, allowed in ((1, True), (2, True), (3, False)):
            self.sign_in(uid)
            people = self.client.get("/api/people-directory").json["users"]
            pilot = next(u for u in people if u["id"] == 2)
            if allowed:
                licence = pilot["qualifications"]["items"][0]
                self.assertEqual((licence["id"], licence["category"], licence["status"]),
                                 (sid, "A1/A3", "approved"))
                self.assertTrue(licence["has_evidence"])
                self.assertTrue(licence["viewable"])
                self.assertEqual(self.client.get(evidence).status_code, 200)
                self.assertEqual(self.client.get(evidence + "/view").status_code, 200)
            else:
                self.assertIsNone(pilot["qualifications"])
                self.assertEqual(self.client.get(evidence).status_code, 404)
                self.assertEqual(self.client.get(evidence + "/view").status_code, 404)

    def test_self_service_and_all_surfaces_are_private(self):
        self.sign_in(2)
        r = self.submit()
        self.assertEqual(r.status_code, 201)
        sid = r.json["id"]
        self.assertEqual(self.review(sid).status_code, 403)
        self.assertEqual(self.submit(uid=3).status_code, 404)
        self.assertEqual(self.row(sid)["submitted_by"], 2)
        self.assertEqual(self.listing().status_code, 200)
        file_url = f"/api/qualification-submissions/{sid}/evidence"
        downloaded = self.client.get(file_url)
        self.assertEqual(downloaded.data, PDF)
        self.assertIn("attachment;", downloaded.headers["Content-Disposition"])
        self.assertIn("no-store", downloaded.headers["Cache-Control"])
        self.assertEqual(downloaded.headers["X-Content-Type-Options"], "nosniff")
        viewed = self.client.get(file_url + "/view")
        self.assertEqual((viewed.data, viewed.mimetype), (PDF, "application/pdf"))
        self.assertIn("inline;", viewed.headers["Content-Disposition"])
        self.assertEqual(viewed.headers["X-Content-Type-Options"], "nosniff")
        self.assertNotIn("Content-Security-Policy", viewed.headers)  # browsers' PDF viewers break under a sandbox
        self.assertIn("sandbox", downloaded.headers["Content-Security-Policy"])
        self.assertEqual(self.client.delete(file_url).status_code, 403)
        for uid in (3, 4, 5):
            self.sign_in(uid)
            self.assertEqual(self.listing().status_code, 404)
            self.assertEqual(self.client.get(file_url).status_code, 404)
            self.assertEqual(self.client.get("/api/users/2/qualification-audit").status_code, 403)
            self.assertEqual(self.review(sid, "withdraw").status_code, 404)
            detail = self.client.get("/api/detail/people/2")
            if detail.status_code == 200:
                self.assertIsNone(detail.json["item"].get("qualifications"))
            directory = self.client.get("/api/people-directory").json
            for person in directory["users"]:
                if person["id"] == 2:
                    self.assertIsNone(person["qualifications"])
        self.sign_in(1)
        self.assertEqual(self.client.get(file_url).data, PDF)
        self.assertEqual(self.listing().json["items"][0]["status"], "pending")
        self.assertEqual(self.submit(uid=999).status_code, 404)

    def test_type_configuration_and_optional_evidence_still_needs_approval(self):
        tid = self.create_type("Internal qualification", False)
        self.sign_in(2)
        r = self.submit(tid=tid, content=None, until="")
        self.assertEqual(r.status_code, 201, r.json)
        sid = r.json["id"]
        self.assertEqual(self.row(sid)["status"], "pending")
        self.assertIsNone(self.row(sid)["valid_until"])
        self.assertEqual(self.review(sid).status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.client.put(f"/api/qualification-types/{tid}", json={
            "name": "Internal qualification", "requires_evidence": True, "active": True}).status_code, 200)
        self.assertEqual(self.review(sid).status_code, 400)
        self.client.put(f"/api/qualification-types/{tid}", json={
            "name": "Internal qualification", "requires_evidence": False, "active": True})
        self.assertEqual(self.review(sid).status_code, 200)
        self.assertEqual(self.create_type("RT licence", True) > 0, True)
        self.client.put(f"/api/qualification-types/{tid}", json={
            "name": "Internal qualification", "requires_evidence": False, "active": False})
        self.assertEqual(self.submit(tid=tid, content=None).status_code, 400)
        self.assertEqual(self.row(sid)["status"], "approved")
        self.sign_in(2)
        self.assertEqual(self.client.post("/api/qualification-types", json={
            "name": "Unapproved", "requires_evidence": False}).status_code, 403)
        self.assertEqual(self.client.put(f"/api/qualification-types/{tid}", json={
            "name": "Changed", "requires_evidence": False}).status_code, 403)

    def test_renewal_preserves_approval_and_retains_previous_evidence(self):
        old = self.submit().json["id"]
        self.review(old)
        self.sign_in(2)
        new = self.submit(until="2030-01-01").json["id"]
        self.assertEqual(self.row(old)["status"], "approved")
        self.assertEqual(self.row(new)["status"], "pending")
        self.assertEqual(self.submit().status_code, 409)
        self.sign_in(1)
        self.review(new)
        self.assertEqual(self.row(old)["status"], "superseded")
        self.assertEqual(self.row(new)["status"], "approved")
        self.sign_in(2)
        self.assertEqual(self.client.get(f"/api/qualification-submissions/{old}/evidence").data, PDF)
        rejected = self.submit().json["id"]
        self.sign_in(1)
        self.review(rejected, "reject")
        self.assertEqual(self.row(new)["status"], "approved")
        self.assertEqual(self.row(rejected)["status"], "rejected")
        self.sign_in(2)
        self.assertEqual(self.client.get(f"/api/qualification-submissions/{rejected}/evidence").data, PDF)
        withdrawn = self.submit().json["id"]
        self.assertEqual(self.review(withdrawn, "withdraw").status_code, 200)
        self.assertEqual(self.review(withdrawn, "withdraw").status_code, 409)
        self.assertEqual(self.row(withdrawn)["status"], "withdrawn")
        self.assertEqual(self.client.get(f"/api/qualification-submissions/{withdrawn}/evidence").data, PDF)

    def test_file_formats_mime_size_and_failed_upload_cleanup(self):
        for data, filename in ((PDF, "one.pdf"), (PNG, "two.png"), (JPEG, "three.jpeg")):
            sid = self.submit(content=data, filename=filename).json["id"]
            self.assertEqual(self.client.get(f"/api/qualification-submissions/{sid}/evidence").data, data)
            self.review(sid, "reject")
        count = len(list(self.root.iterdir()))
        for data, filename in ((b"<script>bad</script>", "fake.pdf"), (PDF, "bad.html"),
                               (b"<svg/>", "bad.svg"), (b"", "empty.pdf"), (PNG, "wrong.pdf")):
            self.assertEqual(self.submit(content=data, filename=filename).status_code, 400)
            self.assertEqual(len(list(self.root.iterdir())), count)
        self.assertEqual(self.submit(content=None).status_code, 400)
        self.assertEqual(self.submit(until="2028-02-30").status_code, 400)
        exact = b"%PDF-" + b"x" * (qualifications.MAX_EVIDENCE_BYTES - 5)
        sid = self.submit(content=exact).json["id"]
        self.assertEqual(self.row(sid)["size_bytes"], qualifications.MAX_EVIDENCE_BYTES)
        self.assertEqual(self.client.get(f"/api/qualification-submissions/{sid}/evidence").data, exact)
        self.review(sid, "reject")
        count = len(list(self.root.iterdir()))
        self.assertEqual(self.submit(content=exact + b"x").status_code, 400)
        self.assertEqual(len(list(self.root.iterdir())), count)
        self.assertTrue(all(not p.name.startswith(".") for p in self.root.iterdir()))

    def test_deletion_is_admin_only_audited_and_blocks_orphaning_on_user_removal(self):
        sid = self.submit().json["id"]
        path = self.root / self.row(sid)["evidence_path"]
        self.assertTrue(path.is_file())
        self.assertEqual(self.client.delete("/api/admin/users/2").status_code, 409)
        self.sign_in(2)
        url = f"/api/qualification-submissions/{sid}"
        self.assertEqual(self.client.delete(url).status_code, 403)
        self.assertEqual(self.client.delete(url + "/evidence").status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.client.delete(url + "/evidence").status_code, 200)
        self.assertFalse(path.exists())
        self.assertIsNotNone(self.row(sid)["evidence_deleted_at"])
        self.assertEqual(self.review(sid).status_code, 400)
        self.assertEqual(self.client.get(url + "/evidence").status_code, 404)
        self.assertEqual(self.client.delete(url).status_code, 200)
        events = self.client.get("/api/users/2/qualification-audit").json["events"]
        self.assertEqual([e["action"] for e in events], ["deleted", "evidence-deleted", "submitted"])
        self.assertEqual(json.loads(events[-1]["details_json"])["category"], "A1/A3")
        self.assertNotIn("evidence.pdf", json.dumps(events))
        self.assertEqual(self.client.delete("/api/admin/users/2").status_code, 200)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_admin_corrects_dates_of_any_submission_with_an_audit_entry(self):
        sid = self.submit(start="2024-01-01").json["id"]
        self.assertEqual(self.review(sid).status_code, 200)
        url = f"/api/qualification-submissions/{sid}"
        self.sign_in(2)
        self.assertEqual(self.client.put(url, json={"valid_until": "2025-01-01"}).status_code, 403)
        self.sign_in(1)
        for body in ({}, {"status": "pending"}, {"valid_until": "2025-13-01"}, {"valid_until": "2023-12-31"}):
            self.assertEqual(self.client.put(url, json=body).status_code, 400, body)
        self.assertEqual(self.client.put(url, json={"valid_until": "2025-01-01"}).status_code, 200)
        row = self.row(sid)
        self.assertEqual((row["valid_from"], row["valid_until"], row["status"]), ("2024-01-01", "2025-01-01", "approved"))
        self.assertTrue(next(i for i in self.listing().json["items"] if i["id"] == sid)["expired"])
        event = self.client.get("/api/users/2/qualification-audit").json["events"][0]
        self.assertEqual(event["action"], "dates-changed")
        self.assertEqual({k: v for k, v in json.loads(event["details_json"]).items() if "valid" in k},
                         dict(valid_from="2024-01-01", valid_until="2025-01-01",
                              old_valid_from="2024-01-01", old_valid_until="2028-06-30"))
        tid = self.create_type("Expiry-controlled", False)
        self.client.put(f"/api/qualification-types/{tid}",
                        json=dict(name="Expiry-controlled", requires_evidence=False, requires_expiry=True))
        other = self.submit(tid=tid, content=None).json["id"]
        self.assertEqual(self.client.put(f"/api/qualification-submissions/{other}",
                                         json={"valid_until": ""}).status_code, 400)

    def test_api_keys_can_read_but_cannot_modify_qualifications(self):
        self.con.execute("INSERT INTO api_keys(user_id,name,key_hash,prefix,created_at) VALUES (1,'test',?,'test','now')",
                         (hashlib.sha256(b"logdb_test-key").hexdigest(),))
        self.con.commit()
        headers = {"Authorization": "Bearer logdb_test-key"}
        self.assertEqual(self.client.post("/api/qualification-types", headers=headers,
                                         json={"name": "New", "requires_evidence": False}).status_code, 403)
        sid = self.submit().json["id"]
        self.assertEqual(self.client.get(f"/api/qualification-submissions/{sid}/evidence", headers=headers).data, PDF)
        self.assertEqual(self.client.post(f"/api/qualification-submissions/{sid}/review", headers=headers,
                                         json={"action": "approve"}).status_code, 403)
        self.assertEqual(self.client.post("/api/users/2/qualifications", headers=headers,
                                         data={"type_id": self.tid}).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/qualification-submissions/{sid}", headers=headers).status_code, 403)
        self.assertEqual(self.client.put(f"/api/qualification-submissions/{sid}", headers=headers,
                                         json={"valid_until": "2030-01-01"}).status_code, 403)

    def test_validation_type_duplicates_and_no_unintended_mutations(self):
        for body in ([], {}, {"name": 1, "requires_evidence": True},
                     {"name": "New", "requires_evidence": "false"}, {"name": "", "requires_evidence": True},
                     {"name": "New", "requires_evidence": True, "notes": "not allowed"}):
            self.assertEqual(self.client.post("/api/qualification-types", json=body).status_code, 400)
        self.assertEqual(self.client.post("/api/qualification-types", json={
            "name": "a1/a3", "requires_evidence": True}).status_code, 409)
        for tid in ("0", "99999999999999999", "not a type"):
            self.assertEqual(self.client.post("/api/users/2/qualifications", data={"type_id": tid}).status_code, 400)
        sid = self.submit().json["id"]
        self.assertEqual(self.client.post(f"/api/qualification-submissions/{sid}/review",
                                         json={"action": []}).status_code, 400)
        self.assertEqual(self.client.post(f"/api/qualification-submissions/{sid}/review",
                                         json={"action": "approve", "notes": "private"}).status_code, 400)
        self.assertEqual(self.row(sid)["status"], "pending")
        self.assertIn("no-store", self.listing().headers["Cache-Control"])
        self.assertEqual(self.client.get("/api/users/2/qualification-audit").status_code, 200)

    def test_missing_evidence_is_an_explicit_failure_and_prevents_approval(self):
        sid = self.submit().json["id"]
        (self.root / self.row(sid)["evidence_path"]).unlink()
        with patch.object(storage, "STORED_FILE_RETRIES", (0, 0)), self.assertLogs(self.app.logger, level="ERROR") as log:
            response = self.client.get(f"/api/qualification-submissions/{sid}/evidence")
        self.assertEqual(response.status_code, 503)
        self.assertIn("Try again", response.json["error"])
        self.assertIn("not found", log.output[0])
        with patch.object(storage, "STORED_FILE_RETRIES", (0, 0)):
            self.assertEqual(self.review(sid).status_code, 400)
        self.assertEqual(self.row(sid)["status"], "pending")

    def test_evidence_that_the_share_briefly_misses_is_looked_up_again(self):
        # A soft-mounted network share can report a stored file as absent for a moment (seen in production).
        sid = self.submit().json["id"]
        path = self.root / self.row(sid)["evidence_path"]
        hidden = path.with_name(path.name + ".away")
        path.rename(hidden)
        pauses = []

        def share_back(seconds):
            pauses.append(seconds)
            if seconds and hidden.exists():
                hidden.rename(path)

        with patch.object(storage.time, "sleep", share_back):
            response = self.client.get(f"/api/qualification-submissions/{sid}/evidence/view")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.get_data().startswith(b"%PDF-"))
        self.assertEqual(pauses, [0, storage.STORED_FILE_RETRIES[0]])

    def test_pilot_page_exposes_only_current_approved_summaries(self):
        old = self.submit(until="2020-01-01").json["id"]
        self.review(old)
        new = self.submit(until="2030-01-01").json["id"]
        self.review(new)
        expired_type = self.create_type("Expired licence", False)
        expired = self.submit(tid=expired_type, content=None, until="2020-01-01").json["id"]
        self.review(expired)
        self.submit(until="2031-01-01")
        expected = [
            dict(id=new, has_evidence=True, viewable=True, category="A1/A3", valid_from=None, valid_until="2030-01-01", status="approved", expired=False, internal=False, number=None, grp=""),
            dict(id=expired, has_evidence=False, viewable=False, category="Expired licence", valid_from=None, valid_until="2020-01-01", status="approved", expired=True, internal=False, number=None, grp="")]
        for uid in (1, 2):
            self.sign_in(uid)
            data = self.client.get("/api/detail/people/2").json["item"]["qualifications"]
            self.assertEqual(data, {"items": expected})
            self.assertEqual(len(self.listing().json["items"]), 4)
            self.assertEqual(self.client.get(f"/api/qualification-submissions/{new}/evidence").data, PDF)
        self.sign_in(1)
        self.client.delete(f"/api/qualification-submissions/{new}/evidence")
        items = self.client.get("/api/detail/people/2").json["item"]["qualifications"]["items"]
        self.assertFalse(items[0]["has_evidence"])
        self.assertNotIn("evidence_path", items[0])
        self.sign_in(3)
        self.assertIsNone(self.client.get("/api/detail/people/2").json["item"].get("qualifications"))

    def test_people_admin_type_settings_and_pending_queue(self):
        sid = self.submit().json["id"]
        types = self.client.get("/api/admin/qualification-types")
        self.assertEqual(types.status_code, 200)
        self.assertEqual(types.json["types"][0]["id"], self.tid)
        self.assertIn("no-store", types.headers["Cache-Control"])
        queue = self.client.get("/api/admin/qualification-pending")
        self.assertEqual(queue.status_code, 200)
        self.assertEqual(queue.json["submissions"][0]["id"], sid)
        self.assertEqual(queue.json["submissions"][0]["user_id"], 2)
        self.assertEqual(queue.json["submissions"][0]["person"], "Pilot")
        self.assertNotIn("evidence_path", queue.json["submissions"][0])
        self.assertIn("no-store", queue.headers["Cache-Control"])
        for uid in (2, 3, 4):
            self.sign_in(uid)
            self.assertEqual(self.client.get("/api/admin/qualification-pending").status_code, 403)
            self.assertEqual(self.client.get("/api/admin/qualification-types").status_code, 403)
        self.sign_in(1)
        self.review(sid)
        self.assertEqual(self.client.get("/api/admin/qualification-pending").json["submissions"], [])

    def test_pending_queue_says_what_blocks_approval(self):
        sid = self.submit().json["id"]
        item, = self.client.get("/api/admin/qualification-pending").json["submissions"]
        self.assertEqual((item["can_approve"], item["blocked_reason"]), (True, None))
        self.assertEqual((item["evidence_name"], item["evidence_mime"], item["replaces"]), ("evidence.pdf", "application/pdf", None))
        self.con.execute("UPDATE qualification_types SET requires_number=1 WHERE id=?", (self.tid,))
        self.con.commit()
        item, = self.client.get("/api/admin/qualification-pending").json["submissions"]
        self.assertFalse(item["can_approve"])
        self.assertIn("number is required", item["blocked_reason"])
        r = self.review(sid)  # the endpoint uses the same rule
        self.assertEqual((r.status_code, r.json["error"]), (400, item["blocked_reason"]))

    def test_reject_with_reason_is_stored_shown_and_mailed(self):
        import os
        sid = self.submit().json["id"]
        url = f"/api/qualification-submissions/{sid}/review"
        self.assertEqual(self.client.post(url, json={"action": "reject", "reason": "x" * 501}).status_code, 400)
        self.assertEqual(self.client.post(url, json={"action": "reject", "reason": 5}).status_code, 400)
        self.sign_in(3)
        self.assertEqual(self.client.post(url, json={"action": "reject", "reason": "no"}).status_code, 404)
        self.sign_in(2)  # the owner may only withdraw
        self.assertEqual(self.client.post(url, json={"action": "reject", "reason": "no"}).status_code, 403)
        self.sign_in(1)
        self.con.execute("UPDATE users SET email='pilot@example.org' WHERE id=2")
        self.con.commit()
        with patch.dict(os.environ, {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org",
                                     "LOGDB_PUBLIC_URL": "https://logs.example.org"}):
            r = self.client.post(url, json={"action": "reject", "reason": "  The scan is unreadable.  "})
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(self.row(sid)["review_note"], "The scan is unreadable.")
        item = next(i for i in self.listing().json["items"] if i["id"] == sid)
        self.assertEqual((item["status"], item["review_note"]), ("rejected", "The scan is unreadable."))
        mail_row = self.con.execute("SELECT * FROM mail_outbox WHERE kind='reviews'").fetchone()
        self.assertEqual(mail_row["user_id"], 2)
        self.assertIn("Not approved: A1/A3", mail_row["subject"])
        self.assertIn("Reason: The scan is unreadable.", mail_row["body"])
        approved = self.submit().json["id"]  # a reason on approve is ignored
        self.assertEqual(self.client.post(f"/api/qualification-submissions/{approved}/review",
                                          json={"action": "approve", "reason": "fine"}).status_code, 200)
        self.assertIsNone(self.row(approved)["review_note"])

    def test_revoke_keeps_the_record_and_evidence_and_mails_the_reason(self):
        import os
        sid = self.submit().json["id"]
        url = f"/api/qualification-submissions/{sid}/revoke"
        reason = {"reason": "  Not finished yet.  "}
        self.assertEqual(self.client.post(url, json=reason).status_code, 409)  # still pending
        self.review(sid)
        for bad in ({}, {"reason": " "}, {"reason": 5}, {"reason": "x" * 501}):
            self.assertEqual(self.client.post(url, json=bad).status_code, 400)
        self.sign_in(2)
        self.assertEqual(self.client.post(url, json=reason).status_code, 403)
        self.sign_in(1)
        self.con.execute("UPDATE users SET email='pilot@example.org' WHERE id=2")
        self.con.commit()
        with patch.dict(os.environ, {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org",
                                     "LOGDB_PUBLIC_URL": "https://logs.example.org"}):
            self.assertEqual(self.client.post(url, json=reason).status_code, 200)
        self.assertEqual(self.client.post(url, json=reason).status_code, 409)
        row = self.row(sid)
        self.assertEqual((row["status"], row["reviewed_by"], row["revoked_by"], row["revoke_reason"]),
                         ("revoked", 1, 1, "Not finished yet."))
        self.assertEqual(self.client.get(f"/api/qualification-submissions/{sid}/evidence").data, PDF)
        item = next(i for i in self.listing().json["items"] if i["id"] == sid)
        self.assertEqual((item["status"], item["revoke_reason"]), ("revoked", "Not finished yet."))
        mail_row = self.con.execute("SELECT * FROM mail_outbox WHERE kind='reviews'").fetchone()
        self.assertIn("Revoked: A1/A3", mail_row["subject"])
        self.assertIn("Reason: Not finished yet.", mail_row["body"])
        event = self.con.execute("SELECT * FROM qualification_audit ORDER BY id DESC LIMIT 1").fetchone()
        self.assertEqual(event["action"], "revoked")
        self.assertEqual(json.loads(event["details_json"])["reason"], "Not finished yet.")
        self.assertEqual(self.review(self.submit().json["id"]).status_code, 200)  # it can be granted again

    def test_older_databases_accept_revoked(self):
        con = sqlite3.connect(":memory:")
        new = "'superseded','withdrawn','revoked'))"
        self.assertIn(new, db.SCHEMA)
        con.executescript(db.SCHEMA.replace(new, "'superseded','withdrawn'))"))
        insert = ("INSERT INTO qualification_submissions(user_id,type_id,status,submitted_at)"
                  " VALUES (1,1,'revoked','now')")
        with self.assertRaises(sqlite3.IntegrityError):
            con.execute(insert)
        db.widen_check(con, "qualification_submissions",
                       "CHECK(status IN ('pending','approved','rejected','superseded','withdrawn'))",
                       "CHECK(status IN ('pending','approved','rejected','superseded','withdrawn','revoked'))")
        con.execute(insert)

    def test_qualification_history_is_admin_only_even_for_record_owner(self):
        self.submit()
        for uid in (2, 3, 4, 5):
            self.sign_in(uid)
            response = self.client.get("/api/users/2/qualification-audit")
            self.assertEqual(response.status_code, 403)
            self.assertNotIn("events", response.json)
            self.assertIn("no-store", response.headers["Cache-Control"])
        self.sign_in(1)
        response = self.client.get("/api/users/2/qualification-audit")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["events"][0]["action"], "submitted")

    def test_per_type_expiry_requirement_submission_and_approval(self):
        tid = self.create_type("Expiry-controlled", False)
        pending = self.submit(tid=tid, content=None, until="").json["id"]
        settings = dict(name="Expiry-controlled", requires_evidence=False, requires_expiry=True)
        self.assertEqual(self.client.put(f"/api/qualification-types/{tid}", json=settings).status_code, 200)
        self.assertEqual(self.review(pending).status_code, 400)
        self.assertEqual(self.row(pending)["status"], "pending")
        self.review(pending, "withdraw")
        for uid in (1, 2):
            self.sign_in(uid)
            response = self.submit(tid=tid, content=None, until="")
            self.assertEqual(response.status_code, 400)
            self.assertIn("expiry date", response.json["error"])
            self.assertEqual(self.submit(tid=tid, content=None, until="invalid").status_code, 400)
            self.assertTrue(next(t for t in self.listing().json["types"] if t["id"] == tid)["requires_expiry"])
        sid = self.submit(tid=tid, content=None, until="2030-01-01").json["id"]
        self.sign_in(1)
        self.assertEqual(self.review(sid).status_code, 200)
        self.assertEqual(self.submit(content=None, until="").status_code, 400)  # Evidence is independently required.
        self.assertEqual(self.submit(until="").status_code, 201)  # Other types still allow no expiry.
        for value in ("true", 1, None, []):
            self.assertEqual(self.client.put(f"/api/qualification-types/{tid}",
                                            json={**settings, "requires_expiry": value}).status_code, 400)
        self.client.put(f"/api/qualification-types/{tid}",
                        json=dict(name="Expiry-controlled", requires_evidence=False))
        self.assertEqual(self.con.execute("SELECT requires_expiry FROM qualification_types WHERE id=?", (tid,)).fetchone()[0], 1)
        self.client.put(f"/api/qualification-types/{tid}", json={**settings, "requires_expiry": False})
        self.assertEqual(self.submit(tid=tid, content=None, until="").status_code, 201)

    def test_expiry_requirement_creation_and_existing_database_upgrade(self):
        response = self.client.post("/api/qualification-types", json=dict(
            name="New expiry type", requires_evidence=False, requires_expiry=True))
        self.assertEqual(response.status_code, 200)
        tid = response.json["id"]
        self.assertEqual(self.submit(tid=tid, content=None, until="").status_code, 400)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "legacy.sqlite"
            con = sqlite3.connect(path)
            con.row_factory = sqlite3.Row
            self.addCleanup(con.close)
            con.execute("CREATE TABLE qualification_types (id INTEGER PRIMARY KEY AUTOINCREMENT,"
                        " name TEXT NOT NULL UNIQUE COLLATE NOCASE, requires_evidence INTEGER NOT NULL,"
                        " active INTEGER NOT NULL DEFAULT 1)")
            con.execute("INSERT INTO qualification_types(name,requires_evidence) VALUES ('Legacy',1)")
            con.commit()
            with patch.object(db, "connect", return_value=con):
                for _ in range(2):
                    db.init(path)
                    row = con.execute("SELECT * FROM qualification_types").fetchone()
                    self.assertEqual(row["name"], "Legacy")
                    self.assertEqual(row["requires_expiry"], 0)
                    self.assertEqual(row["requires_start"], 0)
                    self.assertEqual(row["internal"], 0)
                    self.assertEqual(row["sort_order"], 1)
                    self.assertIn("valid_from", {r["name"] for r in con.execute(
                        "PRAGMA table_info(qualification_submissions)")})
            con.close()

    def test_validity_dates_defaults_optional_requirements_and_history(self):
        response = self.client.post("/api/qualification-types", json={
            "name": "Validity dates", "requires_evidence": False})
        self.assertEqual(response.status_code, 200)
        tid = response.json["id"]
        kind = next(t for t in self.listing().json["types"] if t["id"] == tid)
        self.assertTrue(kind["requires_start"])
        self.assertTrue(kind["requires_expiry"])
        self.assertEqual(self.submit(tid=tid, content=None, until="2020-01-01").status_code, 400)
        self.assertEqual(self.submit(tid=tid, content=None, start="2019-01-01", until="").status_code, 400)
        for start in ("invalid", "2020-02-30", "2021-01-01"):
            self.assertEqual(self.submit(tid=tid, content=None, start=start, until="2020-01-01").status_code, 400)
        response = self.submit(tid=tid, content=None, start="2019-01-01", until="2020-01-01")
        self.assertEqual(response.status_code, 201, response.json)
        sid = response.json["id"]
        self.assertEqual(self.review(sid).status_code, 200)
        item = next(i for i in self.listing().json["items"] if i["id"] == sid)
        self.assertEqual(item["valid_from"], "2019-01-01")
        self.assertTrue(item["expired"])
        current = self.client.get("/api/detail/people/2").json["item"]["qualifications"]["items"][0]
        self.assertEqual(current["valid_from"], "2019-01-01")
        events = self.client.get("/api/users/2/qualification-audit").json["events"]
        self.assertEqual(json.loads(events[0]["details_json"])["valid_from"], "2019-01-01")
        settings = dict(name="Validity dates", requires_evidence=False, requires_start=False, requires_expiry=False)
        self.assertEqual(self.client.put(f"/api/qualification-types/{tid}", json=settings).status_code, 200)
        pending = self.submit(tid=tid, content=None, until="").json["id"]
        self.assertEqual(self.client.put(f"/api/qualification-types/{tid}",
                                        json={**settings, "requires_start": True}).status_code, 200)
        self.assertEqual(self.review(pending).status_code, 400)
        self.assertEqual(self.row(sid)["status"], "approved")
        for invalid in (1, "true", None):
            self.assertEqual(self.client.put(f"/api/qualification-types/{tid}", json={
                **settings, "requires_start": invalid}).status_code, 400)

    def test_type_internal_flag_order_and_bulk_save(self):
        second = self.create_type("Rotorcraft", True)
        self.assertFalse(next(t for t in self.listing().json["types"] if t["id"] == self.tid)["internal"])
        self.assertEqual(self.client.put(f"/api/qualification-types/{second}", json={
            "name": "Rotorcraft", "requires_evidence": True, "internal": True}).status_code, 200)
        self.assertTrue(next(t for t in self.listing().json["types"] if t["id"] == second)["internal"])
        response = self.client.put("/api/admin/qualification-types", json={"types": [
            dict(id=second, name="Rotorcraft", requires_evidence=True, requires_start=False,
                 requires_expiry=True, internal=True, active=True),
            dict(id=self.tid, name="A1/A3", requires_evidence=True, requires_start=False,
                 requires_expiry=False, internal=False, active=True),
            dict(name="Crew check", requires_evidence=False, requires_start=False,
                 requires_expiry=False, internal=True, active=True)]})
        self.assertEqual(response.status_code, 200, response.json)
        names = [t["name"] for t in self.client.get("/api/admin/qualification-types").json["types"]]
        self.assertEqual(names[:3], ["Rotorcraft", "A1/A3", "Crew check"])
        created = next(t for t in self.listing().json["types"] if t["name"] == "Crew check")
        self.assertTrue(created["internal"])
        self.assertFalse(created["requires_start"])
        for uid in (2, 3):
            self.sign_in(uid)
            self.assertEqual(self.client.put("/api/admin/qualification-types", json={"types": []}).status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.client.put("/api/admin/qualification-types", json={"types": "no"}).status_code, 400)
        for invalid in (1, "true", None):
            self.assertEqual(self.client.put(f"/api/qualification-types/{second}", json={
                "name": "Rotorcraft", "requires_evidence": True, "internal": invalid}).status_code, 400)

    def test_type_group_reaches_people_overviews_and_account(self):
        # the type's group (People → Qualification types) comes with each qualification, for the group headings
        self.con.execute("UPDATE qualification_types SET grp='Drone pilot certificates' WHERE id=?", (self.tid,))
        self.con.commit()
        self.review(self.submit(until="2030-01-01").json["id"])
        groups = lambda payload: {item["category"]: item["grp"] for item in payload["items"]}
        for uid in (1, 2):
            self.sign_in(uid)
            self.assertEqual(groups(self.listing().json), {"A1/A3": "Drone pilot certificates"})
            self.assertEqual(groups(self.client.get("/api/detail/people/2").json["item"]["qualifications"]),
                             {"A1/A3": "Drone pilot certificates"})
        person = next(u for u in self.client.get("/api/people-directory").json["users"] if u["id"] == 2)
        self.assertEqual(groups(person["qualifications"]), {"A1/A3": "Drone pilot certificates"})

    def test_saved_type_order_reaches_people_overviews_and_account(self):
        second = self.create_type("Rotorcraft", False)
        third = self.create_type("Crew check", False)
        for tid in (second, self.tid, third):
            sid = self.submit(tid=tid).json["id"]
            self.assertEqual(self.review(sid).status_code, 200)
        types = self.client.get("/api/admin/qualification-types").json["types"]
        by_id = {t["id"]: dict(id=t["id"], name=t["name"], requires_evidence=bool(t["requires_evidence"]),
                              requires_start=bool(t["requires_start"]), requires_expiry=bool(t["requires_expiry"]),
                              internal=bool(t["internal"]), active=bool(t["active"])) for t in types}
        order = [self.tid, third, second]
        response = self.client.put("/api/admin/qualification-types", json={
            "types": [by_id[tid] for tid in order]})
        self.assertEqual(response.status_code, 200, response.json)
        expected = ["A1/A3", "Crew check", "Rotorcraft"]

        def names(payload):
            return [item["category"] for item in payload["items"] if item["status"] == "approved"]

        for endpoint in ("/api/admin/people", "/api/people-directory"):
            payload = self.client.get(endpoint).json
            person = next(u for u in payload["users"] if u["id"] == 2)
            self.assertEqual(names(person["qualifications"]), expected)
        self.assertEqual(names(self.listing().json), expected)
        self.assertEqual(names(self.client.get("/api/detail/people/2").json["item"]["qualifications"]), expected)
        self.sign_in(2)
        person = next(u for u in self.client.get("/api/people-directory").json["users"] if u["id"] == 2)
        self.assertEqual(names(person["qualifications"]), expected)
        self.assertEqual(names(self.listing().json), expected)
        self.sign_in(3)
        person = next(u for u in self.client.get("/api/people-directory").json["users"] if u["id"] == 2)
        self.assertIsNone(person["qualifications"])

    def test_people_page_loads_every_people_script(self):
        loaded = re.findall(r'src="/(people-[\w-]+\.js)"', (web.PAGES_DIR / "people.html").read_text())
        on_disk = sorted(path.name for path in web.PAGES_DIR.glob("people-*.js"))
        self.assertEqual(sorted(loaded), on_disk)
        for name in loaded:
            with self.client.get("/" + name) as response:
                self.assertEqual(response.status_code, 200, name)

    def test_pages_with_the_panel_load_every_qualification_script(self):
        on_disk = sorted(path.name for path in web.PAGES_DIR.glob("qualification-*.js"))
        for page in ("people.html", "account.html"):
            loaded = re.findall(r'src="/(qualification(?:s|-[\w-]+)\.js)"', (web.PAGES_DIR / page).read_text())
            self.assertEqual(loaded[-1], "qualifications.js", page)  # it joins the parts, so it comes last
            self.assertEqual(sorted(loaded[:-1]), on_disk, page)
        with self.client.get("/edit-person.js") as response:  # the person page loads them when needed
            listed = re.search(r"QUALIFICATION_PARTS = \[([^\]]*)\]", response.get_data(as_text=True)).group(1)
        self.assertEqual(sorted(f"qualification-{part}.js" for part in re.findall(r"'([\w-]+)'", listed)), on_disk)
        for name in on_disk:
            with self.client.get("/" + name) as response:
                self.assertEqual(response.status_code, 200, name)
                self.assertEqual(response.headers["Cache-Control"], "no-cache", name)

    def test_management_page_assets_and_read_only_pilot_page(self):
        with self.client.get("/qualifications.js") as response:
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["Cache-Control"], "no-cache")  # page script: revalidated, not no-store
            script = response.get_data(as_text=True)
            self.assertIn("data-open-upload", script)
            self.assertIn("data-older", script)  # older records folded away
            self.assertNotIn("not recorded", script)
        with self.client.get("/people") as response:
            self.assertIn("no-store", response.headers["Cache-Control"])  # pages are no-store
            people = response.get_data(as_text=True)
        with self.client.get("/account") as response:
            account = response.get_data(as_text=True)
        with self.client.get("/people/2") as response:
            pilot = response.get_data(as_text=True)
        self.assertIn('id="directorySearch"', people)  # the People table's search
        self.assertIn('src="/person-dialog.js"', (web.PAGES_DIR / "people.html").read_text())  # the Edit person dialog, shared with the person page
        with self.client.get("/person-panel.js") as response:
            self.assertEqual(response.headers["Cache-Control"], "no-cache")
            self.assertIn('id="personTabs"', response.get_data(as_text=True))
        self.assertIn('src="/edit-dialogs.js"', (web.PAGES_DIR / "detail.html").read_text())
        with self.client.get("/edit-dialogs.js") as response:  # one of the edit-*.js
            self.assertEqual(response.headers["Cache-Control"], "no-cache")
            self.assertIn("personPage", response.get_data(as_text=True))
        self.assertIn("EditDialogs.personPage", pilot)  # the person page: the dialog's tabs as page tabs (admins)
        self.assertIn('id="typeSettings"', people)
        self.assertIn('id="typeDialog"', people)  # one type is edited in a dialog; the order is saved after a drag
        self.assertIn('Internal', people)
        self.assertIn('src="/people-page.js"', (web.PAGES_DIR / "people.html").read_text())
        with self.client.get("/people-type-order.js") as response:  # one of the people-*.js
            self.assertEqual(response.headers["Cache-Control"], "no-cache")
            self.assertIn("/api/admin/qualification-types", response.get_data(as_text=True))
        self.assertIn('id="approvalQueue"', people)
        self.assertNotIn("1. Choose a person", people)
        self.assertNotIn("2. Selected person", people)
        self.assertIn('class="section-heading"', people)
        self.assertIn("<summary>Help</summary>", people)
        self.assertIn('id="myQualifications"', account)
        self.assertIn('src="/qualifications.js"', (web.PAGES_DIR / "account.html").read_text())
        self.assertNotIn('submitQualification', pilot)
        self.assertNotIn('qualificationHistory', pilot)
        self.assertNotIn('saveQualificationType', pilot)
        self.assertIn("Import qualifications (ZIP)", people)  # People, Manage ▾
        self.assertIn("PeopleQualImport.preview()", people)
        self.assertIn("qual_older", script)  # Show older is kept in the URL
        self.assertIn("/api/admin/qualifications/import", people)

    def number_type(self):
        if not hasattr(self, "_a2"):
            self._a2 = self.client.post("/api/qualification-types", json={
                "name": "A2", "requires_evidence": True, "requires_start": False, "requires_expiry": False,
                "requires_number": True}).json["id"]
        return self._a2

    def test_number_is_read_from_the_pdf_and_required_for_approval(self):
        for compressed in (True, False):
            path = self.root / f"c{int(compressed)}.pdf"
            path.write_bytes(certificate_pdf(compressed=compressed))
            self.assertEqual(qualifications.pdf_number(path, False), "NLD-RP-0123456789ab")
        path = self.root / "subset.pdf"
        path.write_bytes(subset_font_pdf())
        self.assertEqual(qualifications.pdf_number(path, False), "NLD-RP-0123456789ab")
        r = self.submit(tid=self.number_type(), content=certificate_pdf())
        self.assertEqual(r.status_code, 201, r.json)
        self.assertEqual(r.json["number"], "NLD-RP-0123456789ab")
        self.assertEqual(self.review(r.json["id"]).status_code, 200)
        # without a readable number the approval waits until an admin adds it
        sid = self.submit(uid=3, tid=self.number_type()).json["id"]
        self.assertIsNone(self.row(sid)["number"])
        self.assertEqual(self.review(sid).status_code, 400)
        self.assertEqual(self.client.put(f"/api/qualification-submissions/{sid}",
                                         json={"number": "bad<number>"}).status_code, 400)
        self.assertEqual(self.client.put(f"/api/qualification-submissions/{sid}",
                                         json={"number": "NLD-RP-000000000001"}).status_code, 200)
        self.assertEqual(self.review(sid).status_code, 200)
        item = next(i for i in self.listing(3).json["items"] if i["id"] == sid)
        self.assertEqual((item["number"], item["requires_number"]), ("NLD-RP-000000000001", 1))

    def test_fill_numbers_from_existing_pdfs(self):
        sid = self.submit(tid=self.number_type(), content=certificate_pdf()).json["id"]
        self.con.execute("UPDATE qualification_submissions SET number=NULL, status='approved' WHERE id=?", (sid,))
        self.con.commit()
        r = self.client.post("/api/admin/qualifications/fill-numbers")
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual([f["number"] for f in r.json["filled"]], ["NLD-RP-0123456789ab"])
        self.assertEqual(self.row(sid)["number"], "NLD-RP-0123456789ab")
        self.sign_in(2)
        self.assertEqual(self.client.post("/api/admin/qualifications/fill-numbers").status_code, 403)

    def test_pilots_lists_current_qualifications_without_contact_details(self):
        fi = self.client.post("/api/qualification-types", json={
            "name": "FI", "requires_evidence": False, "requires_start": False, "requires_expiry": False,
            "internal": True}).json["id"]
        a2 = self.submit(tid=self.number_type(), content=certificate_pdf()).json["id"]
        self.review(a2)
        instructor = self.submit(tid=fi, content=None, until="").json["id"]
        self.review(instructor)
        old = self.submit(uid=3, tid=self.number_type(), content=certificate_pdf(), until="2020-01-01").json["id"]
        self.review(old)
        pilots = self.client.get("/api/pilots?active=1").json["pilots"]
        self.assertEqual([p["id"] for p in pilots], [2])  # the expired licence is left out
        self.assertEqual({q["type"]: q["number"] for q in pilots[0]["qualifications"]},
                         {"A2": "NLD-RP-0123456789ab", "FI": None})
        self.assertNotIn("email", json.dumps(pilots))
        self.assertEqual(len(self.client.get("/api/pilots?qualification=FI").json["pilots"]), 1)
        self.assertEqual(self.client.get("/api/pilots?qualification=CTR").json["pilots"], [])
        self.sign_in(2)
        self.assertEqual(self.client.get("/api/pilots").status_code, 403)

    def test_read_only_key_reads_but_never_writes(self):
        self.con.execute("INSERT INTO api_keys(user_id,name,key_hash,prefix,created_at,read_only)"
                         " VALUES (1,'om',?,'om','now',1)", (hashlib.sha256(b"logdb_om-key").hexdigest(),))
        self.con.commit()
        headers = {"Authorization": "Bearer logdb_om-key"}
        self.assertEqual(self.client.get("/api/pilots", headers=headers).status_code, 200)
        r = self.client.post("/api/attachments", headers=headers, data={})
        self.assertEqual((r.status_code, r.json["error"]), (403, "this API key is read-only"))
        created = self.client.post("/api/keys", json={"name": "om", "read_only": True})
        self.assertEqual(created.status_code, 200, created.json)
        self.assertTrue(next(k for k in self.client.get("/api/keys").json if k["id"] == created.json["id"])["read_only"])
        self.assertEqual(self.client.post("/api/keys", json={"name": "x", "read_only": "yes"}).status_code, 400)


class QualificationImportTests(AppTests):
    def setUp(self):
        super().setUp()
        self.sign_in(1)
        evidence = tempfile.TemporaryDirectory()
        staging = tempfile.TemporaryDirectory()
        self.addCleanup(evidence.cleanup)
        self.addCleanup(staging.cleanup)
        self.root = Path(evidence.name)
        self.stage = Path(staging.name)
        old_ev = self.app.config["QUALIFICATION_EVIDENCE_DIR"]
        old_imp = self.app.config["QUALIFICATION_IMPORT_DIR"]
        self.app.config["QUALIFICATION_EVIDENCE_DIR"] = self.root
        self.app.config["QUALIFICATION_IMPORT_DIR"] = self.stage
        self.addCleanup(self.app.config.__setitem__, "QUALIFICATION_EVIDENCE_DIR", old_ev)
        self.addCleanup(self.app.config.__setitem__, "QUALIFICATION_IMPORT_DIR", old_imp)
        self.tid = self.client.post("/api/qualification-types", json={
            "name": "A2", "requires_evidence": True, "requires_start": False, "requires_expiry": True}).json["id"]

    def zip_payload(self, person="Pilot", type_name="A2", until="2026-12-01", pdf=PDF,
                    filename="Pilot/A2_until-2026-12-01.pdf"):
        csv_text = "person,type,valid_from,valid_until,file\n" f"{person},{type_name},,{until},{filename}\n"
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            archive.writestr("manifest.csv", csv_text)
            archive.writestr(filename, pdf)
        buf.seek(0)
        return buf

    def preview(self, payload, name="qualifications.zip"):
        response = self.client.post("/api/admin/qualifications/import",
                                    data={"file": (payload, name)})
        payload.close()
        return response

    def test_preview_and_commit_approves_with_evidence_and_dates(self):
        preview = self.preview(self.zip_payload())
        self.assertEqual(preview.status_code, 200, preview.json)
        self.assertTrue(preview.json["can_commit"])
        self.assertEqual(preview.json["ok"], 1)
        self.assertEqual(preview.json["rows"][0]["person_name"], "Pilot")
        self.assertEqual(preview.json["rows"][0]["valid_until"], "2026-12-01")
        commit = self.client.post("/api/admin/qualifications/import/commit",
                                  json={"token": preview.json["token"]})
        self.assertEqual(commit.status_code, 201, commit.json)
        sid = commit.json["ids"][0]
        row = self.con.execute("SELECT * FROM qualification_submissions WHERE id=?", (sid,)).fetchone()
        self.assertEqual(row["status"], "approved")
        self.assertEqual(row["user_id"], 2)
        self.assertEqual(row["valid_until"], "2026-12-01")
        self.assertEqual(row["submitted_by"], 1)
        self.assertEqual(row["reviewed_by"], 1)
        downloaded = self.client.get(f"/api/qualification-submissions/{sid}/evidence")
        self.assertEqual(downloaded.status_code, 200)
        self.assertEqual(downloaded.data, PDF)

    def archive_zip(self, *periods):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            archive.writestr("manifest.csv", "person,type,valid_from,valid_until,file\n" + "".join(
                f"Pilot,A2,,{until},Pilot/A2_until-{until}.pdf\n" for until in periods))
            for until in periods:
                archive.writestr(f"Pilot/A2_until-{until}.pdf", PDF)
        buf.seek(0)
        return buf

    def import_zip(self, payload):
        preview = self.preview(payload)
        self.assertEqual(preview.status_code, 200, preview.json)
        commit = self.client.post("/api/admin/qualifications/import/commit", json={"token": preview.json["token"]})
        return preview.json, commit

    def statuses(self):
        return [tuple(r) for r in self.con.execute(
            "SELECT valid_until,status FROM qualification_submissions WHERE user_id=2 ORDER BY valid_until")]

    def test_older_periods_are_archived_and_reimport_is_skipped(self):
        preview, commit = self.import_zip(self.archive_zip("2019-06-01", "2027-03-01", "2022-06-01"))
        self.assertEqual([r["outcome"] for r in preview["rows"]], ["archive", "current", "archive"])
        self.assertEqual((commit.status_code, commit.json["current"], commit.json["archived"]), (201, 1, 2))
        self.assertEqual(self.statuses(), [("2019-06-01", "superseded"), ("2022-06-01", "superseded"),
                                           ("2027-03-01", "approved")])
        preview, commit = self.import_zip(self.archive_zip("2019-06-01", "2027-03-01", "2017-01-01"))
        self.assertEqual([r["outcome"] for r in preview["rows"]], ["skip", "skip", "archive"])
        self.assertEqual((commit.status_code, commit.json["archived"], commit.json["skipped"]), (201, 1, 2))
        self.assertEqual(self.statuses()[-1], ("2027-03-01", "approved"))
        self.assertEqual(len(self.statuses()), 4)
        repeat = self.preview(self.archive_zip("2019-06-01"))
        self.assertFalse(repeat.json["can_commit"])
        preview, commit = self.import_zip(self.archive_zip("2029-01-01"))
        self.assertEqual(preview["rows"][0]["outcome"], "current")
        self.assertIn("Archive", preview["rows"][0]["warning"])
        self.assertEqual(self.statuses()[-2:], [("2027-03-01", "superseded"), ("2029-01-01", "approved")])
        detail = self.client.get("/api/detail/people/2").json["item"]["qualifications"]["items"]
        self.assertEqual([i["valid_until"] for i in detail], ["2029-01-01"])

    def test_unknown_types_are_created_on_commit(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            archive.writestr("manifest.csv", "person,type,valid_from,valid_until,file\n"
                             "Pilot,CTR,,2027-01-01,Pilot/CTR.pdf\nViewer,ctr,,,\nPilot,GVC,,2028-01-01,Pilot/GVC.pdf\n")
            archive.writestr("Pilot/CTR.pdf", PDF)
            archive.writestr("Pilot/GVC.pdf", PDF)
        buf.seek(0)
        preview = self.preview(buf)
        self.assertTrue(preview.json["can_commit"], preview.json)
        self.assertEqual(preview.json["new_types"], 2)
        self.assertFalse(self.con.execute("SELECT 1 FROM qualification_types WHERE name='CTR'").fetchone())
        commit = self.client.post("/api/admin/qualifications/import/commit", json={"token": preview.json["token"]})
        self.assertEqual((commit.status_code, commit.json["new_types"], commit.json["current"]), (201, 2, 3))
        types = {r["name"]: tuple(r)[1:] for r in self.con.execute(
            "SELECT name,requires_evidence,requires_expiry,requires_start,internal,active FROM qualification_types")}
        self.assertEqual(types["CTR"], (0, 0, 0, 0, 1))
        self.assertEqual(types["GVC"], (1, 1, 0, 0, 1))
        self.assertEqual(self.preview(self.zip_payload(type_name="ctr")).json["rows"][0]["new_type"], None)

    def test_rows_with_only_a_name_add_people(self):
        csv_text = b"person,type,valid_from,valid_until,file\nExample Member,,,,\nPilot,,,,\nNobody,,,2027-01-01,\n"
        blocked = self.preview(io.BytesIO(csv_text), "manifest.csv").json
        self.assertEqual([r["outcome"] for r in blocked["rows"]][:2], ["person", "skip"])
        self.assertIn("Type is required", blocked["rows"][2]["error"])
        preview = self.preview(io.BytesIO(csv_text.rsplit(b"Nobody", 1)[0]), "manifest.csv").json
        self.assertTrue(preview["can_commit"], preview)
        commit = self.client.post("/api/admin/qualifications/import/commit", json={"token": preview["token"]})
        self.assertEqual((commit.status_code, commit.json["new_people"], commit.json["imported"]), (201, 1, 0))
        uid = self.con.execute("SELECT id FROM users WHERE display_name='Example Member'").fetchone()[0]
        self.assertFalse(self.con.execute("SELECT 1 FROM qualification_submissions WHERE user_id=?", (uid,)).fetchone())
        again = self.preview(io.BytesIO(b"person,type,valid_from,valid_until,file\nExample Member,,,,\n"), "manifest.csv").json
        self.assertEqual((again["rows"][0]["outcome"], again["can_commit"]), ("skip", False))

    def test_new_names_become_users_and_ambiguous_or_csv_only_rows_are_blocked(self):
        before = self.con.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        preview = self.preview(self.zip_payload(person="Example Newcomer"))
        self.assertTrue(preview.json["can_commit"])
        self.assertEqual((preview.json["new_people"], preview.json["rows"][0]["outcome"]), (1, "current"))
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM users").fetchone()[0], before)
        commit = self.client.post("/api/admin/qualifications/import/commit", json={"token": preview.json["token"]})
        self.assertEqual((commit.status_code, commit.json["new_people"]), (201, 1))
        user = self.con.execute("SELECT * FROM users WHERE display_name='Example Newcomer'").fetchone()
        self.assertEqual((user["username"], user["password_hash"], user["email"], user["is_admin"]),
                         ("ExampleNewcomer", None, None, 0))
        self.assertEqual(self.con.execute("SELECT status FROM qualification_submissions WHERE user_id=?",
                                          (user["id"],)).fetchone()[0], "approved")
        self.assertEqual(self.preview(self.zip_payload(person="Example Newcomer")).json["rows"][0]["outcome"], "skip")
        self.con.execute("UPDATE users SET display_name='Pilot' WHERE id=3")
        self.con.commit()
        ambiguous = self.preview(self.zip_payload(person="Pilot"))
        self.assertFalse(ambiguous.json["can_commit"])
        self.assertIn("Ambiguous person", ambiguous.json["rows"][0]["error"])
        csv_only = io.BytesIO(b"person,type,valid_from,valid_until,file\nAdmin,A2,,2026-12-01,Admin/A2.pdf\n")
        missing = self.preview(csv_only, "manifest.csv")
        self.assertEqual(missing.status_code, 200)
        self.assertFalse(missing.json["can_commit"])
        self.assertIn("ZIP", missing.json["rows"][0]["error"])

    def test_import_is_admin_session_only(self):
        payload = self.zip_payload()
        self.sign_in(2)
        self.assertEqual(self.preview(payload).status_code, 403)
        self.con.execute("INSERT INTO api_keys(user_id,name,key_hash,prefix,created_at) VALUES (1,'test',?,'test','now')",
                         (hashlib.sha256(b"logdb_test-key").hexdigest(),))
        self.con.commit()
        self.sign_in(1)
        headers = {"Authorization": "Bearer logdb_test-key"}
        zipped = self.zip_payload()
        self.assertEqual(self.client.post("/api/admin/qualifications/import",
                                          data={"file": (zipped, "qualifications.zip")},
                                          headers=headers).status_code, 403)
        zipped.close()

    def test_number_column_and_rows_without_evidence(self):
        csv_text = ("person,type,valid_from,valid_until,file,number\n"
                    "Pilot,A2,,2026-12-01,Pilot/A2.pdf,\n"
                    "Pilot,FI,2025-03-01,,,\n"
                    "Other,A2,,2027-01-01,Other/A2.pdf,NLD-RP-00000000000x\n")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            archive.writestr("manifest.csv", csv_text)
            archive.writestr("Pilot/A2.pdf", certificate_pdf())
            archive.writestr("Other/A2.pdf", PDF)
        buf.seek(0)
        preview = self.preview(buf)
        self.assertEqual(preview.status_code, 200, preview.json)
        self.assertTrue(preview.json["can_commit"], preview.json)
        commit = self.client.post("/api/admin/qualifications/import/commit", json={"token": preview.json["token"]})
        self.assertEqual(commit.status_code, 201, commit.json)
        numbers = {(r["category"], r["number"]) for r in self.con.execute(
            "SELECT t.name AS category, q.number FROM qualification_submissions q"
            " JOIN qualification_types t ON t.id=q.type_id")}
        self.assertEqual(numbers, {("A2", "NLD-RP-0123456789ab"), ("FI", None), ("A2", "NLD-RP-00000000000x")})
        fi = self.con.execute("SELECT * FROM qualification_types WHERE name='FI'").fetchone()
        self.assertEqual(fi["requires_evidence"], 0)


class OcrTests(AppTests):
    def test_scanned_licence_is_read_upright_and_upside_down(self):
        if not qualifications.ocr_available():
            self.skipTest("pdftoppm/tesseract not installed")
        with tempfile.TemporaryDirectory() as folder:
            for upside_down in (False, True):
                path = Path(folder) / f"scan{int(upside_down)}.pdf"
                path.write_bytes(scan_pdf(upside_down=upside_down))
                self.assertEqual(qualifications.ocr_number(path, False), "NL.66.12345")


class LicenceQrTests(AppTests):
    """QR codes on licence evidence (licence_qr.py): what is recognised, and the check against the entered values."""
    def setUp(self):
        AppTests.setUp(self)
        self.sign_in(1)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        old = self.app.config["QUALIFICATION_EVIDENCE_DIR"]
        self.app.config["QUALIFICATION_EVIDENCE_DIR"] = Path(folder.name)
        self.addCleanup(self.app.config.__setitem__, "QUALIFICATION_EVIDENCE_DIR", old)
        r = self.client.post("/api/qualification-types", json={"name": "A2", "requires_evidence": True,
                             "requires_start": False, "requires_expiry": True, "requires_number": True})
        self.tid = r.json["id"]

    create_type = QualificationTests.create_type
    submit = QualificationTests.submit

    def test_facts_and_check(self):
        from training import licence_qr
        codes = ["https://register.example.org/verify?id=NLD-RP-abcdefgh1234", "Valid until: 01/05/2027"]
        found = licence_qr.facts(codes)
        self.assertEqual(found["number"], "NLD-RP-abcdefgh1234")
        self.assertEqual(found["dates"], ["2027-05-01"])
        self.assertEqual(found["links"], ["https://register.example.org/verify?id=NLD-RP-abcdefgh1234"])
        self.assertEqual(licence_qr.check(codes, "nld-rp-abcdefgh1234", None, "2027-05-01")["status"], "match")
        wrong = licence_qr.check(codes, "LUX-RP-123456789ABC", None, "2027-06-01")
        self.assertEqual(wrong["status"], "differs")
        self.assertEqual(len(wrong["issues"]), 2)
        self.assertEqual(licence_qr.check(["some text"], None, None, None)["status"], "read")
        self.assertEqual(licence_qr.check([], "X", None, None)["status"], "none")

    def test_authorities_and_country(self):
        from training import licence_qr
        nl = ["https://vliegbewijsonbemandeluchtvaartuigencontroleren.rdw.nl/raadplegen?code=0000-TEST"]
        fr = ["https://alphatango.aviation-civile.gouv.fr/mobile/verif.jsp?uid=1&key=test"]
        it = ["https://enacservizi.enac.gov.it/droni-frontend/#/validation/test"]
        lux = ["https://learningzone.eurocontrol.int/ilp/customs/Reports/DACUASComp/Certificate/Validation/1/?key=t"]
        uk = ["https://register-drones.caa.co.uk"]
        check = lambda codes, number=None: licence_qr.check(codes, number, None, None)  # noqa: E731
        self.assertEqual((check(nl, "NLD-RP-abcdefgh1234")["status"], check(nl)["authority"]["name"]), ("link", "RDW (NL)"))
        self.assertEqual(check(it, "ITA-RP-abcdefgh1234")["status"], "link")
        de = ["https://exam.lba-openuav.de/#/droneExam/certificateVerification/test"]
        self.assertEqual((check(de, "DEU-RP-abcdefgh1234")["status"], check(de)["authority"]["name"]), ("link", "LBA (DE)"))
        self.assertEqual(check(lux, "LUX-RP-abcdefgh1234")["authority"]["name"], "DAC Luxembourg, via Eurocontrol")
        self.assertEqual(check(uk, "GBR-RP-abcdefgh1234")["status"], "generic")
        wrong = check(fr, "NLD-RP-abcdefgh1234")
        self.assertEqual((wrong["status"], wrong["issues"]), ("differs", ["the number is from NLD, the code from DGAC AlphaTango (FR)"]))
        self.assertEqual(check(["https://example.org/x"])["status"], "read")

    def test_check_all_reads_png_evidence(self):
        from training import licence_qr
        import shutil
        import subprocess
        if not (licence_qr.available(pdf=False) and shutil.which("qrencode")):
            self.skipTest("zbarimg and qrencode are needed")
        png = subprocess.run(["qrencode", "-o", "-", "-s", "6",
                              "NLD-RP-abcdefgh1234 valid until 2028-06-30 https://register.example.org/v/1"],
                             capture_output=True, check=True).stdout
        self.assertEqual(self.submit(content=png, filename="licence.png").status_code, 201)
        self.sign_in(2)
        self.assertEqual(self.client.post("/api/admin/qualifications/check-qr").status_code, 403)
        self.sign_in(1)
        r = self.client.post("/api/admin/qualifications/check-qr").json
        # the date matches; the empty number is filled from the code (the type asks for one)
        self.assertEqual([(x["status"], x["filled"]) for x in r["results"]], [("match", "NLD-RP-abcdefgh1234")])
        self.assertEqual(self.client.post("/api/admin/qualifications/check-qr").json["results"], [])  # already read
        # Read all: everything read before the run started, each once (a second call of the same run has nothing left)
        import time as _time
        _time.sleep(1.1)
        before = __import__("datetime").datetime.now(__import__("datetime").timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        first = self.client.post("/api/admin/qualifications/check-qr", json={"before": before}).json
        self.assertEqual((len(first["results"]), first["total"], first["later"]), (1, 1, 0))
        self.assertEqual(self.client.post("/api/admin/qualifications/check-qr", json={"before": before}).json["results"], [])
        item = self.client.get("/api/users/2/qualifications").json["items"][0]
        self.assertEqual(item["number"], "NLD-RP-abcdefgh1234")  # an empty number is filled from the code
        self.assertEqual(item["qr"]["links"], ["https://register.example.org/v/1"])
        self.con.execute("UPDATE qualification_submissions SET qr_json=NULL")
        self.con.commit()
        self.assertEqual(self.client.get("/api/users/2/qualifications").json["items"][0]["qr"], {"status": "pending"})
        self.sign_in(2)  # the person sees their record, not the decoded codes
        self.assertNotIn("qr", self.client.get("/api/users/2/qualifications").json["items"][0])


class ReadEvidenceTests(AppTests):
    """Issue 226: number and validity dates are read from the evidence at upload; typed values are kept."""
    def setUp(self):
        AppTests.setUp(self)
        self.sign_in(1)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        old = self.app.config["QUALIFICATION_EVIDENCE_DIR"]
        self.app.config["QUALIFICATION_EVIDENCE_DIR"] = Path(folder.name)
        self.addCleanup(self.app.config.__setitem__, "QUALIFICATION_EVIDENCE_DIR", old)
        self.tid = self.client.post("/api/qualification-types", json={
            "name": "A2", "requires_evidence": True, "requires_start": True, "requires_expiry": True,
            "requires_number": True}).json["id"]

    row = QualificationTests.row

    def submit(self, content, number="", start="", until="", filename="evidence.pdf"):
        data = {"type_id": str(self.tid), "valid_from": start, "valid_until": until, "number": number,
                "evidence": (io.BytesIO(content), filename)}
        r = self.client.post("/api/users/2/qualifications", data=data)
        r.request.input_stream.close()
        return r

    def audit(self):
        return json.loads(self.con.execute("SELECT details_json FROM qualification_audit WHERE action='submitted'"
                                           " ORDER BY id DESC").fetchone()[0])

    def test_text_pdf_fills_number_and_dates(self):
        with patch("training.licence_qr.available", return_value=False):
            r = self.submit(dated_pdf())
        self.assertEqual(r.status_code, 201, r.json)
        row = self.row(r.json["id"])
        self.assertEqual((row["number"], row["valid_from"], row["valid_until"]),
                         ("NLD-RP-0123456789ab", "2024-03-12", "2029-03-11"))  # not the date of birth
        self.assertEqual(self.audit()["read_from"], {"number": "text", "valid_from": "text", "valid_until": "text"})
        # unlabelled dates: the pair a whole number of years apart
        with patch("training.licence_qr.available", return_value=False):
            self.client.post(f"/api/qualification-submissions/{r.json['id']}/review", json={"action": "withdraw"})
            pdf = dated_pdf().replace(b"Valid from ", b"").replace(b"Valid until ", b"")
            row = self.row(self.submit(pdf).json["id"])
        self.assertEqual((row["valid_from"], row["valid_until"]), ("2024-03-12", "2029-03-11"))

    def read(self, content, client=None, **entered):
        r = (client or self.client).post("/api/users/2/qualifications/read",
                                         data={**entered, "evidence": (io.BytesIO(content), "evidence.pdf")})
        r.request.input_stream.close()
        return r

    def test_scanned_pdf_fills_number_by_ocr(self):
        if not qualifications.ocr_available():
            self.skipTest("pdftoppm/tesseract not installed")
        # scan_pdf has its text in the PDF too: hide it, as in an image-only scan. OCR runs when the file is
        # chosen (the read endpoint), not again on submit.
        with patch("training.licence_qr.available", return_value=False), patch("training.qualifications.pdf_texts", return_value=[]):
            r = self.read(scan_pdf(), valid_from="2024-01-01", valid_until="2029-01-01")
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(r.json["found"]["number"], {"value": "NL.66.12345", "source": "ocr"})
        self.assertEqual(r.json["notes"], [])

    def covered_type(self, name, **flags):
        body = {"name": name, "requires_evidence": False, "requires_start": False, "requires_expiry": False,
                "requires_number": False, **flags}
        return self.client.post("/api/qualification-types", json=body).json["id"]

    def test_type_tokens_and_text_suggestions(self):
        tokens = qualifications.type_tokens
        self.assertEqual(tokens("STS theoretical knowledge"), ["STS"])
        self.assertEqual(tokens("EU A1/A3 open category"), ["A1/A3"])
        self.assertEqual(tokens("STS-01 practical skill"), ["STS-01"])
        self.assertEqual(tokens("First aid"), [])
        sts = self.covered_type("STS theoretical knowledge")
        practical = self.covered_type("STS-01 practical skill")
        aid = self.covered_type("First aid")
        text = "REMOTE PILOT CERTIFICATE OF THEORETICAL KNOWLEDGE FOR STS\nFirst name"
        found = qualifications.covered_suggestions(self.con, text, None, self.tid)
        self.assertEqual(found, [{"type_id": sts, "reason": "text"}])  # not STS-01, not First aid, not the chosen type
        self.assertNotIn(practical, [x["type_id"] for x in found])
        self.assertNotIn(aid, [x["type_id"] for x in found])

    def test_read_suggests_types_with_the_same_number(self):
        other = self.covered_type("EU A1/A3 open category", requires_number=True)
        self.con.execute("INSERT INTO qualification_submissions(user_id,type_id,number,status,submitted_by,submitted_at)"
                         " VALUES (3,?,'NLD-RP-0123456789ab','approved',1,'2025-01-01T00:00:00Z')", (other,))
        self.con.commit()
        with patch("training.licence_qr.available", return_value=False):
            r = self.read(dated_pdf(), type_id=str(self.tid))
        self.assertEqual(r.status_code, 200, r.json)
        self.assertIn({"type_id": other, "reason": "number"}, r.json["suggestions"])
        self.assertNotIn(self.tid, [x["type_id"] for x in r.json["suggestions"]])  # the chosen type is never suggested

    def submit_also(self, also, content=None, number="", filename="evidence.pdf"):
        data = {"type_id": str(self.tid), "valid_from": "", "valid_until": "", "number": number,
                "also_type_ids": json.dumps(also), "evidence": (io.BytesIO(content or dated_pdf()), filename)}
        r = self.client.post("/api/users/2/qualifications", data=data)
        r.request.input_stream.close()
        return r

    def test_one_certificate_makes_a_record_per_type_with_its_own_file(self):
        a13 = self.covered_type("EU A1/A3 open category", requires_number=True, requires_evidence=True)
        sts = self.covered_type("STS theoretical knowledge", requires_expiry=True)
        with patch("training.licence_qr.available", return_value=False):
            r = self.submit_also([a13, sts, a13, self.tid])  # repeats and the chosen type are dropped
        self.assertEqual(r.status_code, 201, r.json)
        self.assertEqual(len(r.json["ids"]), 3)
        rows = [self.row(i) for i in r.json["ids"]]
        self.assertEqual([x["type_id"] for x in rows], [self.tid, a13, sts])
        for x in rows:  # the values read from the certificate go to every record
            self.assertEqual((x["number"], x["valid_from"], x["valid_until"], x["status"]),
                             ("NLD-RP-0123456789ab", "2024-03-12", "2029-03-11", "pending"))
        folder = self.app.config["QUALIFICATION_EVIDENCE_DIR"]
        paths = [folder / x["evidence_path"] for x in rows]
        self.assertEqual(len({p.name for p in paths}), 3)
        self.assertTrue(all(p.is_file() for p in paths))
        self.assertEqual(len({p.read_bytes() for p in paths}), 1)  # three copies of the same file
        # withdrawing (and deleting) one keeps the others' files
        self.assertEqual(self.client.post(f"/api/qualification-submissions/{rows[1]['id']}/review",
                                          json={"action": "withdraw"}).status_code, 200)
        self.assertEqual(self.client.delete(f"/api/qualification-submissions/{rows[1]['id']}").status_code, 200)
        self.assertFalse(paths[1].exists())
        self.assertTrue(paths[0].is_file() and paths[2].is_file())
        audits = self.con.execute("SELECT details_json FROM qualification_audit WHERE action='submitted'").fetchall()
        self.assertEqual(len(audits), 3)
        self.assertEqual(json.loads(audits[0][0])["certificate_covers"],
                         ["A2", "EU A1/A3 open category", "STS theoretical knowledge"])

    def test_covered_types_are_checked_like_the_chosen_one(self):
        before = len(list(self.app.config["QUALIFICATION_EVIDENCE_DIR"].iterdir()))
        inactive = self.covered_type("Old type")
        self.client.put(f"/api/qualification-types/{inactive}", json={"name": "Old type", "active": False,
                                                                     "requires_evidence": False})
        numbered = self.covered_type("Radio licence", requires_number=True)
        with patch("training.licence_qr.available", return_value=False):
            r = self.submit_also([inactive])
            self.assertEqual(r.status_code, 400, r.json)
            self.assertIn("not active", r.json["error"])
            r = self.submit_also([numbered], content=dated_pdf(number=None))  # nothing gives a number
            self.assertEqual(r.status_code, 400, r.json)
            self.assertIn("Radio licence", r.json["error"])
            self.assertEqual(self.submit_also(["x"]).status_code, 400)
            self.assertEqual(self.submit_also(list(range(1000, 1030))).status_code, 400)  # too many
            sid = self.submit_also([]).json["id"]  # a pending one of the chosen type ...
            other = self.covered_type("Night flying")
            self.assertEqual(self.submit_also([other]).status_code, 409)  # ... blocks the whole certificate
            self.client.post(f"/api/qualification-submissions/{sid}/review", json={"action": "withdraw"})
            self.assertEqual(self.submit_also([other]).status_code, 201)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM qualification_submissions WHERE type_id=?",
                                          (other,)).fetchone()[0], 1)  # nothing half-made by the refused ones
        self.assertEqual(len(list(self.app.config["QUALIFICATION_EVIDENCE_DIR"].iterdir())), before + 3)
        self.sign_in(3)  # someone else's record: as before
        self.assertEqual(self.submit_also([other]).status_code, 404)

    def test_submit_reuses_the_dialog_read_of_the_same_file(self):
        qualifications._read_cache.clear()
        self.addCleanup(qualifications._read_cache.clear)
        with patch("training.licence_qr.available", return_value=False):
            self.assertEqual(self.read(dated_pdf(), type_id=str(self.tid)).status_code, 200)
            with patch("training.qualifications.read_evidence") as reading:
                r = self.submit(dated_pdf())
            reading.assert_not_called()  # the dialog's read was used
            self.assertEqual(r.status_code, 201, r.json)
            row = self.row(r.json["id"])
            self.assertEqual((row["number"], row["valid_from"], row["valid_until"]),
                             ("NLD-RP-0123456789ab", "2024-03-12", "2029-03-11"))
            self.client.post(f"/api/qualification-submissions/{r.json['id']}/review", json={"action": "withdraw"})
            with patch("training.qualifications.read_evidence", wraps=qualifications.read_evidence) as reading:
                r = self.submit(dated_pdf() + b"\n%another file\n")  # another file: read on submit as before
            self.assertEqual(r.status_code, 201, r.json)
            reading.assert_called_once()

    def test_submit_does_not_run_ocr(self):
        with patch("training.licence_qr.available", return_value=False), patch("training.qualifications.pdf_texts", return_value=[]), \
                patch("training.qualifications.ocr_available", return_value=True), patch("training.qualifications.ocr_read") as ocr:
            r = self.submit(scan_pdf(), start="2024-01-01", until="2029-01-01")
        self.assertEqual(r.status_code, 201, r.json)
        ocr.assert_not_called()
        self.assertIsNone(self.row(r.json["id"])["number"])

    def test_ocr_stops_at_the_time_budget(self):
        self.app.config["QUALIFICATION_READ_SECONDS"] = 0
        self.addCleanup(self.app.config.pop, "QUALIFICATION_READ_SECONDS")
        with patch("training.licence_qr.available", return_value=False), patch("training.qualifications.pdf_texts", return_value=[]), \
                patch("training.qualifications.ocr_available", return_value=True), patch("subprocess.run") as run:
            r = self.read(scan_pdf())
        self.assertEqual(r.status_code, 200, r.json)
        run.assert_not_called()  # no time left: not even the page rendering starts
        self.assertEqual((r.json["found"], r.json["notes"]), ({}, [qualifications.OCR_TOO_LONG]))

    def test_qr_read_shares_the_time_budget(self):
        self.app.config["QUALIFICATION_READ_SECONDS"] = 0
        self.addCleanup(self.app.config.pop, "QUALIFICATION_READ_SECONDS")
        with patch("training.licence_qr.available", return_value=True), patch("training.qualifications.pdf_texts", return_value=[]), \
                patch("training.qualifications.ocr_available", return_value=True), patch("subprocess.run") as run:
            r = self.read(scan_pdf())
        self.assertEqual(r.status_code, 200, r.json)
        run.assert_not_called()  # neither the QR rendering nor OCR starts without time left
        self.assertEqual((r.json["notes"], r.json["qr"]), ([qualifications.QR_TOO_LONG], None))
        with patch("training.licence_qr.available", return_value=True), patch("subprocess.run") as run:
            self.assertIsNone(licence_qr.read_codes(Path(__file__), False, "application/pdf", time.monotonic() - 1))
            run.assert_not_called()

    def test_one_read_at_a_time_per_person(self):
        # the tests' database belongs to one thread: the second request is sent while the first is being read
        real, during = qualifications.read_evidence, {}
        other = self.app.test_client()
        with other.session_transaction() as session:
            session["uid"] = 1

        def busy(*args, **kwargs):
            if not during:
                during["r"] = self.read(dated_pdf(), client=other)
            return real(*args, **kwargs)
        with patch("training.licence_qr.available", return_value=False), patch("training.qualifications.read_evidence", busy):
            first = self.read(dated_pdf())
            again = self.read(dated_pdf())
        self.assertEqual(during["r"].status_code, 429, during["r"].json)
        self.assertEqual((first.status_code, again.status_code), (200, 200))

    def test_qr_code_fills_number_and_dates(self):
        codes = ["https://vliegbewijsonbemandeluchtvaartuigencontroleren.rdw.nl/raadplegen?code=NLD-RP-abcdefgh1234",
                 "valid from 2024-03-12 valid until 2029-03-12"]
        with patch("training.licence_qr.available", return_value=True), patch("training.licence_qr.read_codes", return_value=codes):
            r = self.submit(dated_pdf(number=None, start=None, until=None))
            self.assertEqual(r.status_code, 201, r.json)
        row = self.row(r.json["id"])
        self.assertEqual((row["number"], row["valid_from"], row["valid_until"]),
                         ("NLD-RP-abcdefgh1234", "2024-03-12", "2029-03-12"))
        self.assertEqual(json.loads(row["qr_json"])["codes"], codes)  # read once: no background read
        self.assertEqual(self.audit()["read_from"], {"number": "qr", "valid_from": "qr", "valid_until": "qr"})

    def test_typed_values_are_kept_and_differences_reported(self):
        with patch("training.licence_qr.available", return_value=False):
            preview = self.client.post("/api/users/2/qualifications/read", data={
                "valid_until": "2030-01-01", "evidence": (io.BytesIO(dated_pdf()), "evidence.pdf")})
            self.assertEqual(preview.status_code, 200, preview.json)
            self.assertEqual(preview.json["found"]["valid_until"], {"value": "2029-03-11", "source": "text"})
            self.assertEqual(preview.json["issues"], ["Valid until in the document (text) is 2029-03-11, entered 2030-01-01"])
            r = self.submit(dated_pdf(), number="NLD-RP-000000000001", until="2030-01-01")
        self.assertEqual(r.status_code, 201, r.json)
        row = self.row(r.json["id"])
        self.assertEqual((row["number"], row["valid_from"], row["valid_until"]),
                         ("NLD-RP-000000000001", "2024-03-12", "2030-01-01"))
        self.assertEqual(len(r.json["issues"]), 2)
        self.assertEqual(self.audit()["read_from"], {"valid_from": "text"})
        self.assertEqual(len(self.audit()["differs"]), 2)

    def test_missing_everywhere_keeps_the_clear_error(self):
        with patch("training.licence_qr.available", return_value=False), patch("training.qualifications.ocr_available", return_value=False):
            r = self.submit(dated_pdf(start=None, until=None))
        self.assertEqual((r.status_code, r.json["error"]), (400, "This qualification requires an expiry date."))


    def submit_claimed(self, content, claims, **values):
        data = {"type_id": str(self.tid), "evidence": (io.BytesIO(content), "evidence.pdf"),
                "read_from": json.dumps(claims), **values}
        r = self.client.post("/api/users/2/qualifications", data=data)
        r.request.input_stream.close()
        return r

    def test_dialog_filled_values_are_audited(self):
        # the dialog filled all three fields from the PDF text (and the number by OCR); nothing is empty on submit
        values = dict(number="NLD-RP-0123456789ab", valid_from="2024-03-12", valid_until="2029-03-11")
        with patch("training.licence_qr.available", return_value=False):
            r = self.submit_claimed(dated_pdf(), {"number": "ocr", "valid_from": "text", "valid_until": "text"}, **values)
        self.assertEqual(r.status_code, 201, r.json)
        # checked here; the number claimed as OCR is in the PDF text too, so the text confirms it
        self.assertEqual(self.audit()["read_from"], {"number": "text", "valid_from": "text", "valid_until": "text"})
        self.assertNotIn("read_unchecked", self.audit())
        self.assertNotIn("differs", self.audit())
        self.client.post(f"/api/qualification-submissions/{r.json['id']}/review", json={"action": "withdraw"})
        # an OCR claim nothing read on submit confirms (OCR does not run on submit) stays unchecked
        with patch("training.licence_qr.available", return_value=False):
            r = self.submit_claimed(dated_pdf(number=None), {"number": "ocr"}, **values)
        self.assertEqual(r.status_code, 201, r.json)
        self.assertEqual(self.audit()["read_unchecked"], {"number": "ocr"})
        self.client.post(f"/api/qualification-submissions/{r.json['id']}/review", json={"action": "withdraw"})
        # a claim the server's read does not confirm is recorded as unchecked, and the difference is listed
        with patch("training.licence_qr.available", return_value=False):
            r = self.submit_claimed(dated_pdf(), {"valid_until": "text"}, **dict(values, valid_until="2030-01-01"))
        self.assertEqual(r.status_code, 201, r.json)
        self.assertEqual(self.audit()["read_unchecked"], {"valid_until": "text"})
        self.assertEqual(self.audit()["differs"], ["Valid until in the document (text) is 2029-03-11, entered 2030-01-01"])
        for bad in ("[1]", '{"number": "guess"}', '{"name": "qr"}', "not json"):
            r = self.submit_claimed(dated_pdf(), {}, read_from=bad)
            self.assertEqual(r.status_code, 400, bad)

    def test_submit_uses_the_configured_read_time(self):
        self.app.config["QUALIFICATION_READ_SECONDS"] = 7
        self.addCleanup(self.app.config.pop, "QUALIFICATION_READ_SECONDS")
        real, seen = qualifications.read_evidence, []

        def spy(*args, **kwargs):
            seen.append(kwargs.get("seconds"))
            return real(*args, **kwargs)
        with patch("training.licence_qr.available", return_value=False), patch("training.qualifications.read_evidence", spy):
            self.assertEqual(self.submit(dated_pdf()).status_code, 201)
        self.assertEqual(seen, [7])

    def test_typed_valid_from_after_the_read_valid_until(self):
        with patch("training.licence_qr.available", return_value=False):
            r = self.submit(dated_pdf(), start="2030-01-01")
        self.assertEqual((r.status_code, r.json["error"]),
                         (400, "Valid from must be on or before Valid until (read from the evidence: Valid until 2029-03-11)."))

    def test_read_endpoint_access(self):
        self.sign_in(2)
        with patch("training.licence_qr.available", return_value=False):
            r = self.client.post("/api/users/3/qualifications/read",
                                 data={"evidence": (io.BytesIO(dated_pdf()), "evidence.pdf")})
            r.request.input_stream.close()
            self.assertEqual(r.status_code, 404)
            with self.client.session_transaction() as session:
                session.clear()
            token = "logdb_2" + "k" * 30
            self.con.execute("INSERT INTO api_keys(user_id,name,key_hash,prefix,created_at,read_only)"
                             " VALUES (2,'k',?,'logdb_','now',0)", (hashlib.sha256(token.encode()).hexdigest(),))
            self.con.commit()
            r = self.client.post("/api/users/2/qualifications/read", headers={"Authorization": "Bearer " + token},
                                 data={"evidence": (io.BytesIO(dated_pdf()), "evidence.pdf")})
            r.request.input_stream.close()
            self.assertIn(r.status_code, (401, 403))

    def test_png_qr_code_and_filtered_check_for_non_admins(self):
        codes = ["https://vliegbewijsonbemandeluchtvaartuigencontroleren.rdw.nl/raadplegen?code=NLD-RP-abcdefgh1234"]
        self.sign_in(2)
        with patch("training.licence_qr.available", return_value=True), patch("training.licence_qr.read_codes", return_value=codes) as read, \
                patch("training.qualifications.ocr_read", return_value=(None, b"", True)):
            r = self.client.post("/api/users/2/qualifications/read", data={
                "number": "NLD-RP-abcdefgh1234", "evidence": (io.BytesIO(PNG), "licence.png")})
            r.request.input_stream.close()
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(read.call_args.args[2], "image/png")
        self.assertEqual(r.json["found"]["number"], {"value": "NLD-RP-abcdefgh1234", "source": "qr"})
        self.assertEqual(set(r.json["qr"]), {"status", "authority", "issues"})  # not the decoded codes
        self.sign_in(1)
        with patch("training.licence_qr.available", return_value=True), patch("training.licence_qr.read_codes", return_value=codes), \
                patch("training.qualifications.ocr_read", return_value=(None, b"", True)):
            r = self.client.post("/api/users/2/qualifications/read", data={
                "evidence": (io.BytesIO(PNG), "licence.png")})
            r.request.input_stream.close()
        self.assertIn("codes", r.json["qr"])

    def test_images_are_ocrd_and_text_pdfs_are_not(self):
        with patch("training.licence_qr.available", return_value=False), \
                patch("training.qualifications.ocr_read", return_value=(None, b"Valid until 11.03.2029", True)) as ocr:
            r = self.client.post("/api/users/2/qualifications/read", data={
                "evidence": (io.BytesIO(PNG), "licence.png")})
            r.request.input_stream.close()
            self.assertEqual(r.json["found"]["valid_until"], {"value": "2029-03-11", "source": "ocr"})
            self.assertEqual(ocr.call_args.args[3], "image/png")
            ocr.reset_mock()
            # the PDF text gave the number: OCR would read the same text, so it does not run
            self.assertEqual(self.read(dated_pdf(start=None, until=None)).status_code, 200)
            ocr.assert_not_called()
            # a type that needs none of the fields: nothing to look for
            none = self.client.post("/api/qualification-types", json={
                "name": "Briefing", "requires_evidence": False, "requires_start": False, "requires_expiry": False,
                "requires_number": False}).json["id"]
            with patch("training.qualifications.pdf_texts", return_value=[]):
                self.assertEqual(self.read(scan_pdf(), type_id=str(none)).status_code, 200)
            ocr.assert_not_called()

    def test_dates_labels_and_months(self):
        dates = qualifications.text_dates
        self.assertEqual(dates("Issued 03/12/2024 Expires 03/12/2026"), [])  # day/month or month/day
        self.assertEqual(dates("Expires 13/12/2026, issued 05/05/2021"),
                         [("2026-12-13", "valid_until"), ("2021-05-05", "valid_from")])
        self.assertEqual(dates("Valid until 2029-03-11. Printed on 2024-05-02"),
                         [("2029-03-11", "valid_until"), ("2024-05-02", None)])
        self.assertEqual(dates("gültig bis 12. März 2026; geldig tot 12 mrt 2027"),
                         [("2026-03-12", "valid_until"), ("2027-03-12", "valid_until")])
        # the Dutch RDW certificate (pdftotext): labels first, then the values
        self.assertEqual(dates("Registratienummer (Identification number)\nDatum geldig t/m (Expiration date)\nTest\n"
                               "NLD-RP-0123456789ab\nvan der Pilot\n17.05.2030"), [("2030-05-17", "valid_until")])
        self.assertEqual(dates("geldig tot en met 01-02-2030"), [("2030-02-01", "valid_until")])
        # other languages
        self.assertEqual(dates("Válido hasta: 1 de mayo de 2030"), [("2030-05-01", "valid_until")])
        self.assertEqual(dates("Data di rilascio 03.04.2025 Valido fino al 03.04.2030"),
                         [("2025-04-03", "valid_from"), ("2030-04-03", "valid_until")])
        self.assertEqual(dates("Ważny do 12 października 2031"), [("2031-10-12", "valid_until")])
        self.assertEqual(dates("Giltig t.o.m. 2030-01-31; gyldig til 31.12.2028"),
                         [("2030-01-31", "valid_until"), ("2028-12-31", "valid_until")])

    def test_many_dates_are_read_in_linear_time(self):
        # a small PDF whose one stream repeats a dated text many times: reading it must stay fast
        stream = zlib.compress(b"BT " + b"(Valid until 01.01.2000) Tj " * 30000 + b"ET")
        self.assertLess(len(stream), 4096)
        pdf = (b"%PDF-1.4\n1 0 obj << /Filter /FlateDecode /Length " + str(len(stream)).encode()
               + b" >>\nstream\n" + stream + b"\nendstream\nendobj\n%%EOF\n")
        path = Path(self.app.config["QUALIFICATION_EVIDENCE_DIR"]) / "dates.pdf"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(pdf)
        started = time.process_time()
        with patch("training.licence_qr.available", return_value=False):
            read = qualifications.read_evidence(path, False, "application/pdf", {}, ocr=False)
        self.assertLess(time.process_time() - started, 2)
        self.assertEqual(read["dates"], [{"date": "2000-01-01", "label": "valid_until", "source": "text"}])
        self.assertEqual(read["found"]["valid_until"], {"value": "2000-01-01", "source": "text"})

    def test_pdf_streams_share_one_budget(self):
        stream = zlib.compress(b"x" * 1000)
        pdf = b"%PDF-1.4\n" + b"".join(b"1 0 obj<<>>stream\n" + stream + b"endstream\n" for _ in range(5))
        path = Path(self.app.config["QUALIFICATION_EVIDENCE_DIR"]) / "budget.pdf"
        path.write_bytes(pdf)
        with patch("training.qualifications.PDF_TEXT_BUDGET", 2500):
            chunks = qualifications.pdf_chunks(path, False)
        self.assertEqual([len(c) for c in chunks[1:]], [1000, 1000, 500])


class QualificationTypeDescriptionTests(AppTests):
    def test_description_is_saved_kept_and_shown(self):
        self.sign_in(1)
        r = self.client.post("/api/qualification-types", json={"name": "A2", "requires_evidence": True,
                                                               "description": "  EASA A2   certificate "})
        tid = r.json["id"]
        types = {t["id"]: t for t in self.client.get("/api/admin/qualification-types").json["types"]}
        self.assertEqual(types[tid]["description"], "EASA A2 certificate")
        # the order save sends no description: it is kept
        order = [dict(id=t["id"], name=t["name"], requires_evidence=bool(t["requires_evidence"]))
                 for t in sorted(types.values(), key=lambda t: -t["id"])]
        self.assertEqual(self.client.put("/api/admin/qualification-types", json={"types": order}).status_code, 200)
        self.assertEqual({t["id"]: t["description"] for t in self.client.get("/api/admin/qualification-types").json["types"]}[tid],
                         "EASA A2 certificate")
        self.assertEqual(self.client.put(f"/api/qualification-types/{tid}", json={"name": "A2", "requires_evidence": True,
                                         "description": "x" * 301}).status_code, 400)
        self.assertEqual(self.client.put(f"/api/qualification-types/{tid}", json={"name": "A2 cert", "requires_evidence": True}).status_code, 200)
        self.assertEqual({t["id"]: t["description"] for t in self.client.get("/api/admin/qualification-types").json["types"]}[tid],
                         "EASA A2 certificate")
        payload = self.client.get("/api/users/2/qualifications").json
        self.assertEqual({t["id"]: t["description"] for t in payload["types"]}[tid], "EASA A2 certificate")

    def test_migration_adds_the_column(self):
        from core import db
        self.assertIn("description", {r[1] for r in self.con.execute("PRAGMA table_info(qualification_types)")})


class QualificationTypeGroupTests(AppTests):
    """The group of a qualification type: a heading wherever types are listed, set by admins."""

    def groups(self):
        return {t["name"]: t["grp"] for t in self.client.get("/api/admin/qualification-types").json["types"]}

    def test_group_is_saved_kept_and_listed(self):
        self.sign_in(1)
        a2 = self.client.post("/api/qualification-types", json={
            "name": "A2", "requires_evidence": True, "grp": "  Drone pilot   certificates "}).json["id"]
        self.client.post("/api/qualification-types", json={"name": "Cyberzoo", "requires_evidence": False})
        self.assertEqual(self.groups(), {"A2": "Drone pilot certificates", "Cyberzoo": ""})
        # the order save (People, drag) sends no group: it is kept
        types = self.client.get("/api/admin/qualification-types").json["types"]
        order = [dict(id=t["id"], name=t["name"], requires_evidence=bool(t["requires_evidence"])) for t in types[::-1]]
        self.assertEqual(self.client.put("/api/admin/qualification-types", json={"types": order}).status_code, 200)
        self.assertEqual(self.groups()["A2"], "Drone pilot certificates")
        # editing without a group keeps it; an empty group clears it; the bulk save can set it
        self.client.put(f"/api/qualification-types/{a2}", json={"name": "A2", "requires_evidence": True})
        self.assertEqual(self.groups()["A2"], "Drone pilot certificates")
        self.client.put(f"/api/qualification-types/{a2}", json={"name": "A2", "requires_evidence": True, "grp": ""})
        self.assertEqual(self.groups()["A2"], "")
        order[-1]["grp"] = "Drone pilot certificates (current)"
        self.client.put("/api/admin/qualification-types", json={"types": order})
        self.assertEqual(self.groups()["A2"], "Drone pilot certificates (current)")
        for bad in ("x" * 61, 5):
            self.assertEqual(self.client.put(f"/api/qualification-types/{a2}", json={
                "name": "A2", "requires_evidence": True, "grp": bad}).status_code, 400)
        # every list of types carries the group
        self.assertEqual({t["name"]: t["grp"] for t in self.client.get("/api/users/2/qualifications").json["types"]}["A2"],
                         "Drone pilot certificates (current)")

    def test_a_type_joining_a_group_goes_to_its_end(self):
        self.sign_in(1)
        new = lambda name, grp="": self.client.post("/api/qualification-types", json={
            "name": name, "requires_evidence": True, "grp": grp}).json["id"]
        new("A1/A3", "Current"); uk = new("UK Flyer ID", "Current"); new("PPL", "Manned"); new("RPA-L", "Archive")
        new("A2", "Current")  # a new type in an existing group: at the end of that group, not of the list
        order = lambda: [t["name"] for t in self.client.get("/api/admin/qualification-types").json["types"]]
        self.assertEqual(order(), ["A1/A3", "UK Flyer ID", "A2", "PPL", "RPA-L"])
        self.client.put(f"/api/qualification-types/{uk}", json={"name": "UK Flyer ID", "requires_evidence": True,
                                                                  "grp": "Archive"})
        self.assertEqual(order(), ["A1/A3", "A2", "PPL", "RPA-L", "UK Flyer ID"])  # the Archive group stays last

    def test_a_group_in_another_case_joins_the_existing_one(self):
        self.sign_in(1)
        new = lambda name, grp: self.client.post("/api/qualification-types", json={
            "name": name, "requires_evidence": True, "grp": grp}).json["id"]
        new("A2", "Drone pilots")
        sts = new("STS", "drone PILOTS")
        self.assertEqual(self.groups()["STS"], "Drone pilots")
        solo = new("PPL", "manned")  # the only type of its group may change the group's spelling
        self.client.put(f"/api/qualification-types/{solo}", json={"name": "PPL", "requires_evidence": True,
                                                                    "grp": "Manned"})
        self.assertEqual((self.groups()["PPL"], self.groups()["STS"]), ("Manned", "Drone pilots"))
        self.assertTrue(sts)

    def test_migration_adds_the_column(self):
        db = self.ns["db"]
        self.con.execute("ALTER TABLE qualification_types DROP COLUMN grp")
        with patch.object(db, "connect", return_value=self.con):
            db.init("unused")
        self.assertIn("grp", {r[1] for r in self.con.execute("PRAGMA table_info(qualification_types)")})
