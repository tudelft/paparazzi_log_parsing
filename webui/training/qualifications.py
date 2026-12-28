"""Private qualification submissions, evidence and administrative approval."""
import datetime
import gzip
import heapq
import itertools
import json
import logging
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import uuid
import zlib
from pathlib import Path

from flask import Response, g, jsonify, request, send_from_directory
from werkzeug.utils import secure_filename

from core import db
from core.db import utc_now
from training import licence_qr
from core import mail
from training import qualification_import
from core import storage


def has_qualification(con, user_id, type_id):
    """True when the person holds a current approved qualification of this type."""
    today = datetime.date.today().isoformat()
    row = con.execute(
        "SELECT 1 FROM qualification_submissions WHERE user_id=? AND type_id=? AND status='approved'"
        " AND (valid_from IS NULL OR valid_from<=?) AND (valid_until IS NULL OR valid_until>=?)",
        (user_id, type_id, today, today)).fetchone()
    return row is not None


MAX_EVIDENCE_BYTES = 20 * 1024 * 1024
# EASA remote pilot certificate (NLD-RP-0123456789ab) or EASA licence (NL.66.12345, BE.FCL.123456.A)
CERTIFICATE_NUMBER = re.compile(
    rb"[A-Z]{3}-RP-[A-Za-z0-9]{12}|\b[A-Z]{2}\.(?:66|FCL|ATCO|147)\.[A-Z0-9]+(?:\.[A-Z0-9]+)*")
OCR_PAGES = 4  # certificates have the number on the first pages
OCR_SECONDS = 60  # per call of pdftoppm or tesseract
READ_SECONDS = 25  # total for reading one chosen file in the upload dialog; OCR stops when it runs out
READ_CACHE_SECONDS = 30 * 60  # a dialog read is reused when the same file is submitted within this time
READ_CACHE_MAX = 200
OCR_TOO_LONG = "OCR took too long; fill in the fields."
QR_TOO_LONG = "Reading the QR code took too long; fill in the fields."


def crew_keys(con):
    """Explicit aliases override unique display names; login usernames are not implicit aliases."""
    names = {}
    for user in con.execute("SELECT id,display_name FROM users WHERE display_name IS NOT NULL"):
        name = user["display_name"].strip().casefold()
        if name:
            names[name] = None if name in names else user["id"]
    for row in con.execute("SELECT user_id,alias FROM user_aliases"):
        names[row["alias"].casefold()] = row["user_id"]
    return names


def can_see_quals(con, viewer, subject_id):
    return bool(viewer["is_admin"] or viewer["id"] == subject_id)


def directory_user_ids(con, viewer):
    if viewer["is_admin"]:
        return {r[0] for r in con.execute("SELECT id FROM users WHERE is_active=1")}
    return {viewer["id"]} | {r[0] for r in con.execute(
        "SELECT s.user_id FROM project_members m JOIN project_members s ON s.project_id=m.project_id"
        " WHERE m.user_id=?", (viewer["id"],))}


def qualifications_payload(con, viewer, user_id):
    if not can_see_quals(con, viewer, user_id):
        return None
    return dict(qualifications_payloads(con, viewer, [user_id])[user_id], types=qualification_types(con))


def qualification_types(con):
    return [dict(r) for r in con.execute("SELECT * FROM qualification_types ORDER BY sort_order, name")]


def qualifications_payloads(con, viewer, user_ids):
    """The qualifications of several people for qualifications_payload, in three queries (the People lists send the
    types once, not with each person): user id -> dict(items, can_manage, max_evidence_bytes)."""
    wanted = set(user_ids)
    out = {uid: dict(items=[], can_manage=bool(viewer["is_admin"]), max_evidence_bytes=MAX_EVIDENCE_BYTES)
           for uid in wanted}
    if not wanted:
        return out
    links = {}
    for r in con.execute("SELECT submission_id, training_id, user_id FROM training_progress"
                         " WHERE submission_id IS NOT NULL ORDER BY submission_id, rowid"):
        links.setdefault(r["submission_id"], r)
    today = datetime.date.today().isoformat()
    few = len(wanted) <= 50
    for row in con.execute(
            "SELECT q.*,t.name AS category,t.grp,t.requires_evidence,t.requires_start,t.requires_expiry,t.internal,"
            " t.requires_number,t.description AS type_description,"
            " COALESCE(u.display_name,u.username) AS reviewer,COALESCE(v.display_name,v.username) AS revoker"
            " FROM qualification_submissions q JOIN qualification_types t ON t.id=q.type_id"
            " LEFT JOIN users u ON u.id=q.reviewed_by LEFT JOIN users v ON v.id=q.revoked_by"
            + (f" WHERE q.user_id IN ({','.join('?' * len(wanted))})" if few else "")
            + " ORDER BY t.sort_order, t.name, q.id DESC", tuple(wanted) if few else ()):
        if row["user_id"] not in wanted:
            continue
        item = {key: row[key] for key in (
            "id", "type_id", "category", "grp", "status", "valid_from", "valid_until", "submitted_at",
            "reviewed_at", "reviewer", "evidence_deleted_at", "filename", "note", "requires_evidence",
            "requires_start", "requires_expiry", "requires_number", "number", "review_note",
            "revoked_at", "revoker", "revoke_reason")}
        item["internal"] = bool(row["internal"])
        item["has_evidence"] = bool(row["evidence_path"])
        item["viewable"] = item["has_evidence"] and storage.view_type(row["filename"] or "") is not None
        item["expired"] = bool(row["valid_until"] and row["valid_until"] < today)
        link = links.get(row["id"])
        if viewer["is_admin"] and row["evidence_path"] and not row["qr_json"]:
            item["qr"] = {"status": "pending"}
        if viewer["is_admin"] and row["qr_json"]:
            stored = json.loads(row["qr_json"])
            item["qr"] = dict(licence_qr.check(stored["codes"], row["number"], row["valid_from"], row["valid_until"]),
                              checked_at=stored.get("checked_at"))
        item["training_id"] = link["training_id"] if link else None
        item["training_user_id"] = link["user_id"] if link else None
        out[row["user_id"]]["items"].append(item)
    return out


def current_payload(con, viewer, user_id):
    if not can_see_quals(con, viewer, user_id):
        return None
    return dict(items=[
        dict(id=r["id"], has_evidence=bool(r["evidence_path"]),
             viewable=bool(r["evidence_path"]) and storage.view_type(r["filename"] or "") is not None,
             category=r["category"], valid_from=r["valid_from"], valid_until=r["valid_until"], status="approved",
             expired=bool(r["valid_until"] and r["valid_until"] < datetime.date.today().isoformat()),
             internal=bool(r["internal"]), number=r["number"], grp=r["grp"])
        for r in con.execute(
            "SELECT q.id,q.evidence_path,q.filename,t.name AS category,t.grp,q.valid_from,q.valid_until,t.internal,"
            " q.number FROM qualification_submissions q"
            " JOIN qualification_types t ON t.id=q.type_id WHERE q.user_id=? AND q.status='approved'"
            " ORDER BY t.sort_order, t.name", (user_id,))])


class QualificationError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def audit(con, subject_id, actor_id, action, details):
    con.execute(
        "INSERT INTO qualification_audit(subject_id,actor_id,action,details_json,created_at) VALUES (?,?,?,?,?)",
        (subject_id, actor_id, action, json.dumps(details), utc_now()))


def expiry(raw, label="Valid until"):
    if raw in (None, ""):
        return None
    if not isinstance(raw, str):
        raise QualificationError(f"{label} must be YYYY-MM-DD or empty.")
    try:
        if datetime.date.fromisoformat(raw).isoformat() != raw:
            raise ValueError
    except ValueError as exc:
        raise QualificationError(f"{label} must be a valid YYYY-MM-DD date.") from exc
    return raw


def licence_number(raw):
    """A licence or certificate number as typed: up to 40 letters, digits, spaces and . / - _; None when empty."""
    if raw in (None, ""):
        return None
    if not isinstance(raw, str) or not re.fullmatch(r"[A-Za-z0-9 ./_-]{1,40}", raw.strip()):
        raise QualificationError("Number must be at most 40 letters, digits, spaces or . / - _.")
    return raw.strip()


PDF_TEXT_BUDGET = 4 * MAX_EVIDENCE_BYTES  # decompressed bytes of all streams of one PDF together
# Limits on the work for one PDF; a certificate stays far below them
PDF_STRINGS_MAX = 1_000_000  # text strings read
PDF_FONTS_MAX = 100  # fonts whose glyph codes are decoded
PDF_FONT_CODES_MAX = 2 * 65536  # glyph codes per font
PDF_GLYPH_BUDGET = 10 * 1024 * 1024  # hex digits decoded, over all fonts


# Not regular expressions: those look for a missing end again from every start. These search each byte once.
def between(data, start, end):
    """The parts of data between start and the next end, not overlapping."""
    at = data.find(start)
    while at >= 0:
        at += len(start)
        stop = data.find(end, at)
        if stop < 0:
            return
        yield data[at:stop]
        at = data.find(start, stop + len(end))


def pdf_strings(data):
    """The literal strings of PDF data, without their brackets: from each ( to the next ) that is not escaped."""
    backslash = ord("\\")
    at = data.find(b"(")
    while at >= 0:
        close = at
        escaped = True
        while escaped:
            close = data.find(b")", close + 1)
            if close < 0:
                return
            first = close  # of the backslashes before the bracket: an odd number escapes it
            while data[first - 1] == backslash:
                first -= 1
            escaped = (close - first) % 2 == 1
        yield data[at + 1:close]
        at = data.find(b"(", close + 1)


def stream_starts(raw):
    """(start, end) of the contents of each stream in a raw PDF. Streams do not overlap: with several starts before
    one end, the last one counts."""
    at = 0
    while (end := raw.find(b"endstream", at)) >= 0:
        starts = [found + len(word) for word in (b"stream\n", b"stream\r\n")
                  if (found := raw.rfind(word, at, end)) >= 0]
        if starts:
            yield max(starts), end
        at = end + len(b"endstream")


def pdf_chunks(path, compressed):
    """The raw PDF and its decompressed streams, at most PDF_TEXT_BUDGET bytes of streams in all; [] when it is
    not a PDF. A read decompresses once and passes the result to pdf_number and pdf_texts."""
    try:
        with (gzip.open(path, "rb") if compressed else open(path, "rb")) as source:
            raw = source.read(MAX_EVIDENCE_BYTES + 1)
    except OSError:
        return []
    if not raw.startswith(b"%PDF-"):
        return []
    chunks, left = [raw], PDF_TEXT_BUDGET
    for start, end in stream_starts(raw):
        if left <= 0:
            break
        try:
            chunk = zlib.decompressobj().decompress(raw[start:end], left)
        except zlib.error:
            continue
        left -= len(chunk)
        chunks.append(chunk)
    return chunks


def pdf_number(path, compressed, chunks=None):
    """The certificate number in a PDF's text, or None. Best effort: the reviewer confirms it."""
    for text in pdf_texts(path, compressed, chunks=chunks):
        hit = CERTIFICATE_NUMBER.search(text)
        if hit:
            return hit.group().decode()
    return None


def pdf_texts(path, compressed, readable=False, chunks=None):
    """The text of a PDF as byte strings to search, best first; [] when it is not a readable PDF.
    readable: only the text strings (no raw streams such as metadata), separated by spaces.
    Reads plain and Flate-compressed streams; text in embedded subset fonts (glyph codes such as
    <0038004300...>Tj, as in the RDW certificates) is decoded with the fonts' ToUnicode maps.
    chunks: the result of pdf_chunks, when the caller already has it."""
    if chunks is None:
        chunks = pdf_chunks(path, compressed)
    if not chunks:
        return []
    texts, strings_left = [], PDF_STRINGS_MAX
    # Text is often split into several strings, e.g. [(NLD-RP-)-12(0123456789ab)]TJ: join the literals (for a
    # number without a space; readable text keeps the strings apart so a label and a date stay separate words).
    glue = b" " if readable else b""
    for chunk in chunks:
        strings = list(itertools.islice(pdf_strings(chunk), strings_left))
        strings_left -= len(strings)
        joined = glue.join(strings)
        texts += [joined] if readable else [chunk, joined]
    fonts = [c for c in chunks if b"beginbf" in c][:PDF_FONTS_MAX]
    if not fonts:
        return texts
    blocks = [glyphs for chunk in chunks for block in between(chunk, b"BT", b"ET")
              if (glyphs := re.findall(rb"<([0-9A-Fa-f\s]+)>", block))]
    digits_left = PDF_GLYPH_BUDGET
    for cmap in filter(None, map(to_unicode, fonts)):
        # Decode every glyph string with each font's map: the one the number is set in yields it.
        for glyphs in blocks:
            digits_left -= sum(map(len, glyphs))
            if digits_left < 0:
                return texts
            texts.append(glue.decode().join(decode_glyphs(s, cmap) for s in glyphs).encode())
    return texts


PDFTOTEXT_PAGES = 2


def pdftotext(path, compressed, deadline=None):
    """The text of the first pages as pdftotext (poppler-utils) lays it out, or "" without it (or on failure).
    It decodes subset fonts that the built-in reader (pdf_texts) cannot, so labels such as "Expiration date" stay
    readable next to their dates."""
    if not shutil.which("pdftotext"):
        return ""
    seconds = 15 if deadline is None else max(0.0, min(15, deadline - time.monotonic()))
    if seconds <= 0:
        return ""
    try:
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "evidence.pdf"
            with (gzip.open(path, "rb") if compressed else open(path, "rb")) as source, open(src, "wb") as out:
                shutil.copyfileobj(source, out)
            done = subprocess.run(["pdftotext", "-l", str(PDFTOTEXT_PAGES), "-enc", "UTF-8", str(src), "-"],
                                  capture_output=True, timeout=seconds)
        return done.stdout.decode("utf-8", "replace")[:PDF_TEXT_BUDGET] if done.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def ocr_available(image=False):
    """OCR needs tesseract (tesseract-ocr), and for a PDF also pdftoppm (poppler-utils)."""
    return bool(shutil.which("tesseract") and (image or shutil.which("pdftoppm")))


def ocr_number(path, compressed):
    """The number read by OCR from a scanned PDF (pages turned upright first), or None. Needs the pdftoppm
    (poppler-utils) and tesseract (tesseract-ocr) commands; takes a few seconds per page."""
    return ocr_read(path, compressed)[0]


def ocr_read(path, compressed, deadline=None, mime="application/pdf"):
    """(number or None, the recognised text of the pages read, complete) of a scanned PDF, or of a JPEG/PNG
    (read as it is: pages of a PDF are turned upright first, an image is not); (None, b"", True) without OCR.
    With a deadline (time.monotonic()), every call gets at most the time left; when it runs out the pages read
    so far are returned with complete False."""
    image = mime != "application/pdf"
    if not ocr_available(image):
        return None, b"", True

    def seconds():
        if deadline is None:
            return OCR_SECONDS
        left = deadline - time.monotonic()
        if left <= 0:
            raise TimeoutError
        return min(OCR_SECONDS, left)
    numpy = None
    if not image:
        import numpy  # installed with h5py; only to turn PDF pages upright
    pages = []
    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp) / ("evidence" + {"image/jpeg": ".jpg", "image/png": ".png"}.get(mime, ".pdf"))
        with (gzip.open(path, "rb") if compressed else open(path, "rb")) as source, open(copy, "wb") as out:
            shutil.copyfileobj(source, out)
        if not image:
            try:
                subprocess.run(["pdftoppm", "-r", "200", "-gray", "-l", str(OCR_PAGES), str(copy),
                                str(Path(tmp) / "p")], check=True, capture_output=True, timeout=seconds())
            except TimeoutError:
                return None, b"", False
            except subprocess.TimeoutExpired:
                return None, b"", deadline is None or time.monotonic() < deadline
            except (OSError, subprocess.SubprocessError):
                return None, b"", True
        for page in [copy] if image else sorted(Path(tmp).glob("p-*.pgm")):
            try:
                turned = 0
                if not image:
                    osd = subprocess.run(["tesseract", str(page), "-", "--psm", "0"], capture_output=True,
                                         timeout=seconds(), text=True).stdout
                    turn = re.search(r"Rotate: (\d+)", osd)
                    turned = int(turn.group(1)) % 360 if turn else 0
                    if turned:
                        rotate_pgm(page, turned, numpy)
                text = ocr_text(page, seconds())
                hit = CERTIFICATE_NUMBER.search(text)
                if hit is None and not image and turned != 180:
                    # orientation detection needs much text; a short or upside-down page gets one more try
                    rotate_pgm(page, 180, numpy)
                    turned_text = ocr_text(page, seconds())
                    hit = CERTIFICATE_NUMBER.search(turned_text)
                    if hit:
                        text = turned_text
            except TimeoutError:
                return None, b"\n".join(pages), False
            except subprocess.TimeoutExpired:
                if deadline is not None and time.monotonic() >= deadline:
                    return None, b"\n".join(pages), False
                continue
            except (OSError, subprocess.SubprocessError, ValueError):
                continue
            pages.append(text)
            if hit:
                return hit.group().decode(), b"\n".join(pages), True
    return None, b"\n".join(pages), True


def ocr_text(page, seconds=OCR_SECONDS):
    return subprocess.run(["tesseract", str(page), "-", "--psm", "3"], capture_output=True,
                          timeout=seconds).stdout


def rotate_pgm(page, degrees, numpy):
    """Turn a binary 8-bit PGM (as pdftoppm -gray writes it) clockwise by 90, 180 or 270 degrees."""
    raw = page.read_bytes()
    head = re.match(rb"P5\s+(\d+)\s+(\d+)\s+255\s", raw)
    if not head:
        raise ValueError("not an 8-bit PGM")
    width, height = int(head.group(1)), int(head.group(2))
    image = numpy.frombuffer(raw, numpy.uint8, width * height, head.end()).reshape(height, width)
    image = numpy.rot90(image, -(degrees // 90))
    page.write_bytes(b"P5\n%d %d\n255\n" % (image.shape[1], image.shape[0]) + image.tobytes())


def to_unicode(cmap):
    """Glyph code (bytes) to text from a ToUnicode CMap stream (bfchar and bfrange entries). Codes are at most 4 bytes
    and their texts 32 (a ligature is a few letters); at most PDF_FONT_CODES_MAX codes are read."""
    out, left = {}, PDF_FONT_CODES_MAX
    hexes = lambda h: bytes.fromhex(h.decode())
    for block in between(cmap, b"beginbfchar", b"endbfchar"):
        for src, dst in re.findall(rb"<((?:[0-9A-Fa-f]{2}){1,4})>\s*<((?:[0-9A-Fa-f]{2}){0,32})>", block):
            out[hexes(src)] = hexes(dst).decode("utf-16-be", "replace")
    for block in between(cmap, b"beginbfrange", b"endbfrange"):
        for lo, hi, dst in re.findall(rb"<((?:[0-9A-Fa-f]{2}){1,4})>\s*<((?:[0-9A-Fa-f]{2}){1,4})>"
                                      rb"\s*(<(?:[0-9A-Fa-f]{2}){0,32}>|\[[^\[\]]*\])", block):
            start, stop, width = int(lo, 16), int(hi, 16), len(lo) // 2
            if stop - start > 65535 or stop >> 8 * width:
                continue
            left -= max(stop - start + 1, 0)
            if left < 0:
                return out
            if dst.startswith(b"["):
                targets = [hexes(d).decode("utf-16-be", "replace")
                           for d in re.findall(rb"<((?:[0-9A-Fa-f]{2}){0,32})>", dst)]
            else:
                first = hexes(dst[1:-1])
                base, size = int.from_bytes(first, "big"), max(len(first), 2)
                targets = [((base + k) % 256 ** size).to_bytes(size, "big").decode("utf-16-be", "replace")
                           for k in range(stop - start + 1)]
            for k, text in enumerate(targets[:stop - start + 1]):
                out[(start + k).to_bytes(width, "big")] = text
    return out


def decode_glyphs(hexstring, cmap):
    digits = re.sub(rb"\s", b"", hexstring).decode()
    data = bytes.fromhex(digits + "0" * (len(digits) % 2))  # an odd final digit is padded with 0
    width = len(next(iter(cmap)))
    return "".join(cmap.get(data[i:i + width], "?") for i in range(0, len(data) - width + 1, width))


def integer(raw):
    if isinstance(raw, bool) or not isinstance(raw, (str, int)) or not str(raw).isascii() or not str(raw).isdigit():
        raise QualificationError("Choose a valid qualification type.")
    if len(str(raw)) > 10 or int(raw) <= 0:
        raise QualificationError("Choose a valid qualification type.")
    return int(raw)


def private_subject(con, user, uid):
    if not can_see_quals(con, user, uid) or not con.execute("SELECT 1 FROM users WHERE id=?", (uid,)).fetchone():
        raise QualificationError("No such person.", 404)


def approval_problem(row, root, retries=None):
    """Why a pending submission (with its type's requires_* and active columns) cannot be approved now, or None.
    One rule set for the review endpoint and the approval queue (which looks once per file: retries=())."""
    if not row["active"]:
        return "This qualification type is disabled."
    if row["requires_expiry"] and not row["valid_until"]:
        return "An expiry date is required before approval. Add it with Edit, or reject it."
    if row["requires_start"] and not row["valid_from"]:
        return "A Valid from date is required before approval. Add it with Edit, or reject it."
    if row["requires_number"] and not row["number"]:
        return "A number is required before approval. Add it with Edit."
    if row["requires_evidence"] and (
            not row["evidence_path"] or storage.stored_file_problem(root / row["evidence_path"], retries)):
        return "Evidence must be available before approval."
    return None


def visible_submission(con, user, sid):
    row = con.execute(
        "SELECT q.*,t.name AS category,t.requires_evidence,t.requires_expiry,t.requires_start,t.requires_number,t.active"
        " FROM qualification_submissions q"
        " JOIN qualification_types t ON t.id=q.type_id WHERE q.id=?", (sid,)).fetchone()
    if row is None or not can_see_quals(con, user, row["user_id"]):
        raise QualificationError("No such qualification.", 404)
    return row


def evidence_format(path, compressed, filename):
    with (gzip.open(path, "rb") if compressed else open(path, "rb")) as source:
        head = source.read(16)
    formats = {".pdf": ("application/pdf", head.startswith(b"%PDF-")),
               ".jpg": ("image/jpeg", head.startswith(b"\xff\xd8\xff")),
               ".jpeg": ("image/jpeg", head.startswith(b"\xff\xd8\xff")),
               ".png": ("image/png", head.startswith(b"\x89PNG\r\n\x1a\n"))}
    mime, matches = formats.get(Path(filename).suffix.lower(), ("", False))
    if not matches:
        raise QualificationError("Evidence must be a PDF, JPEG or PNG with matching file content.")
    return mime


def read_qr(con, row, root, actor_id=None):
    """Read the QR codes of one submission's evidence, store them and fill an empty number from them.
    Returns the check (licence_qr.check) or None without evidence. Reads the file outside the write lock."""
    if not row["evidence_path"]:
        return None
    codes = licence_qr.read_codes(Path(root) / row["evidence_path"], bool(row["compressed"]), row["mime"])
    found = licence_qr.facts(codes)
    with db.write_lock, con:
        con.execute("BEGIN IMMEDIATE")
        con.execute("UPDATE qualification_submissions SET qr_json=? WHERE id=? AND evidence_path=?",
                    (json.dumps({"codes": codes, "checked_at": utc_now()}), row["id"], row["evidence_path"]))
        wants_number = con.execute("SELECT requires_number FROM qualification_types WHERE id=?",
                                   (row["type_id"],)).fetchone()
        filled = None
        if found["number"] and not row["number"] and wants_number and wants_number[0] and con.execute(
                "UPDATE qualification_submissions SET number=? WHERE id=? AND COALESCE(number,'')=''",
                (found["number"], row["id"])).rowcount:
            filled = found["number"]
            audit(con, row["user_id"], actor_id, "number-changed",
                  dict(id=row["id"], number=filled, old_number=None, source="qr"))
    # compared with what was entered: a number just filled from the code says nothing about the code
    return dict(licence_qr.check(codes, row["number"], row["valid_from"], row["valid_until"]), filled=filled)


# Month names: English, Dutch, French, German, Spanish, Italian, Portuguese, Polish (genitive), Scandinavian
MONTHS = {name: n for n, names in enumerate((
    "jan january januari janvier januar ene enero gen gennaio janeiro stycznia styczeń",
    "feb february februari fevrier février februar febrero febbraio fev fevereiro lutego luty",
    "mar march maart mrt mars märz marz maerz marzo março marco marca marts", "apr april avril abr abril aprile "
    "kwietnia", "may mei mai maj mayo mag maggio maio maja", "jun june juni juin junio giu giugno junho czerwca",
    "jul july juli juillet julio lug luglio julho lipca", "aug august augustus aout août ago agosto augusti "
    "sierpnia", "sep sept september septembre septiembre set settembre setembro września wrzesnia",
    "oct october oktober okt octobre octubre ott ottobre out outubro października pazdziernika",
    "nov november novembre noviembre novembro listopada", "dec december decembre décembre dezember dez dic "
    "diciembre dicembre dezembro grudnia desember des"),
    1) for name in names.split()}
# (pattern, order of year/month/day groups); month names are looked up in MONTHS. Numeric dates are day first
# (European certificates): 03.12.2026 and 03-12-2026 are 3 December. With "/" both orders are common, so a date
# like 03/12/2026 (both parts at most 12, and different) is ambiguous and skipped; 13/12/2026 is read.
SLASH_DATE = 1  # index of the d/m/y pattern
TEXT_DATES = (
    (re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b"), (1, 2, 3)),
    (re.compile(r"\b(\d{1,2})([./-])(\d{1,2})\2(\d{4})\b"), (4, 3, 1)),
    (re.compile(r"\b(\d{1,2})\.?\s+(?:de\s+)?([^\W\d_]{3,12})\.?\s+(?:de\s+)?(\d{4})\b"), (3, 2, 1)),  # 1 de mayo de 2030
)
# Labels before a date (closest one wins). Dates of birth are never a validity date.
DATE_LABELS = (
    ("birth", re.compile(r"birth|geboren|geboorte|naissance|geburt|nacimiento|nascita|nascimento|urodzenia"
                         r"|född|fødsel|narození|syntymä", re.I)),
    ("valid_until", re.compile(
        r"valid\s*(?:until|till|to)|expir|geldig\s*(?:tot|t/m)|tot\s*en\s*met|vervaldatum|verloopdatum"
        r"|date\s*of\s*expiry|valable\s*jusqu|date\s*d.expiration|g.ltig\s*bis|ablaufdatum"
        r"|v.lid[oa]\s*hasta|caducidad|valid[oa]\s*fino|scadenza|v.lid[oa]\s*at.|data\s*de\s*validade"
        r"|wa.n[ya]\s*do|data\s*wa.no.ci|giltig\s*t(?:ill|\.?\s*o\.?\s*m)|gyldig\s*(?:til|indtil)|udl.bs|utl.psdato"
        r"|platnost\s*do|platn[ýy]\s*do|voimassa", re.I)),
    ("valid_from", re.compile(
        r"valid\s*from|date\s*of\s*issue|issue\s*date|issued|afgifte|uitgegeven|geldig\s*vanaf"
        r"|date\s*de\s*d.livrance|ausstellungsdatum|g.ltig\s*ab|ausgestellt"
        r"|fecha\s*de\s*(?:expedici.n|emisi.n)|v.lid[oa]\s*desde|data\s*di\s*rilascio|rilasciat|valid[oa]\s*dal"
        r"|data\s*de\s*emiss.o|data\s*wydania|wydan|utf.rdad|udstedt|utstedt|datum\s*vyd.n|my.nnetty", re.I)),
)
LABEL_WINDOW = 80  # characters before a date searched for its label, back to the previous date at most
TEXT_DATES_MAX = 500  # dates read per pattern at most (a certificate has a handful; bounds the work on crafted files)


def text_dates(text):
    """The dates in a text as [(ISO date, label or None)], label 'valid_from', 'valid_until' or 'birth'.
    A label belongs to the next date only: in "Valid until 2029-03-11. Printed on 2024-05-02" the second date has
    no label."""
    if isinstance(text, bytes):
        text = text.decode("utf-8", "replace")
    matches = []
    for index, (pattern, order) in enumerate(TEXT_DATES):
        count = 0
        for m in pattern.finditer(text):
            if count >= TEXT_DATES_MAX:
                break
            parts = [m.group(i) for i in order]
            if index == SLASH_DATE and m.group(2) == "/" and int(parts[1]) <= 12 and int(parts[2]) <= 12 \
                    and int(parts[1]) != int(parts[2]):
                continue  # day/month or month/day: ambiguous
            month = parts[1] if parts[1].isdigit() else MONTHS.get(parts[1].casefold())
            try:
                day = datetime.date(int(parts[0]), int(month), int(parts[2]))
            except (TypeError, ValueError):
                continue
            if 1980 <= day.year <= 2100:
                matches.append((m.start(), m.end(), day.isoformat()))
                count += 1
    matches.sort()
    out, seen = [], set()
    previous, ends = 0, []  # the last end of an earlier date before this start; ends of dates not yet passed
    for start, end, day in matches:
        while ends and ends[0] <= start:
            previous = max(previous, heapq.heappop(ends))
        before, label, at = text[max(previous, start - LABEL_WINDOW):start], None, -1
        for name, words in DATE_LABELS:
            for hit in words.finditer(before):
                if hit.start() > at:
                    label, at = name, hit.start()
        if (day, label) not in seen:
            seen.add((day, label))
            out.append((day, label))
        heapq.heappush(ends, end)
    return out


def years_apart(start, until):
    """Whole years (1 to 10) from start to until, also when until is the day before the anniversary."""
    a, b = datetime.date.fromisoformat(start), datetime.date.fromisoformat(until)
    for years in range(1, 11):
        try:
            anniversary = a.replace(year=a.year + years)
        except ValueError:  # 29 February
            anniversary = datetime.date(a.year + years, 3, 1)
        if b in (anniversary, anniversary - datetime.timedelta(days=1)):
            return years
    return None


def validity(dates):
    """(valid_from, valid_until) from [(date, label)]: labelled dates first; otherwise the pair of dates a whole
    number of years apart (EASA certificates run 5 years). None where the document does not say it clearly."""
    start = next((d for d, label in dates if label == "valid_from"), None)
    until = max((d for d, label in dates if label == "valid_until"), default=None)
    if start and until and start > until:
        start = None
    if start is None or until is None:
        days = sorted({d for d, label in dates if label != "birth"})
        pairs = [(a, b) for a in days for b in days if a < b and years_apart(a, b)
                 and (start is None or a == start) and (until is None or b == until)]
        if pairs:
            start, until = max(pairs, key=lambda p: p[1])
    return start, until


READ_FIELDS, READ_SOURCES = ("number", "valid_from", "valid_until"), ("qr", "text", "ocr")
READ_TEXT_MAX = 50000  # characters of a read's text kept (and cached) for suggestions
ALSO_TYPES_MAX = 20    # types one certificate may cover besides the chosen one


def type_tokens(name):
    """The distinctive parts of a type name that a certificate would print: with a digit and a letter (A2, A1/A3,
    STS-01) or capitals only, at least three letters (STS, LUC). Plain words (First aid) give none: such a type is
    never suggested from the text."""
    return [t for t in re.split(r"[\s,;()]+", name or "") if len(t) >= 2
            and ((re.search(r"\d", t) and re.search(r"[A-Za-z]", t)) or (len(t) >= 3 and t.isalpha() and t.isupper()))]


def covered_suggestions(con, text, number, exclude):
    """Types a certificate probably also covers: [{type_id, reason}], reason 'number' (records of that type, of
    anyone, carry the same certificate number: that issuer combines them) or 'text' (a distinctive part of the type
    name appears in the document). Only active types, never `exclude`; no personal data."""
    out, seen = [], {exclude}
    if number:
        for (tid,) in con.execute("SELECT DISTINCT q.type_id FROM qualification_submissions q JOIN qualification_types t"
                                  " ON t.id=q.type_id WHERE t.active=1 AND q.number=? COLLATE NOCASE"
                                  " AND q.status IN ('pending','approved','superseded')", (number,)):
            if tid not in seen:
                seen.add(tid)
                out.append(dict(type_id=tid, reason="number"))
    if text:
        for row in con.execute("SELECT id, name FROM qualification_types WHERE active=1 ORDER BY sort_order, name"):
            if row["id"] not in seen and any(
                    re.search(rf"(?<![\w/-]){re.escape(token)}(?![\w/-])", text, re.I) for token in type_tokens(row["name"])):
                seen.add(row["id"])
                out.append(dict(type_id=row["id"], reason="text"))
    return out


def also_type_ids(raw, main):
    """The `also_type_ids` form field: a JSON list of other type ids (at most ALSO_TYPES_MAX; the chosen type and
    repeats dropped)."""
    if not raw:
        return []
    try:
        ids = json.loads(raw)
    except ValueError as exc:
        raise QualificationError("also_type_ids must be a JSON list of qualification type ids.") from exc
    if not isinstance(ids, list) or any(type(i) is not int for i in ids):
        raise QualificationError("also_type_ids must be a JSON list of qualification type ids.")
    ids = [i for i in dict.fromkeys(ids) if i != main]
    if len(ids) > ALSO_TYPES_MAX:
        raise QualificationError(f"One certificate can cover at most {ALSO_TYPES_MAX + 1} qualifications.")
    return ids

# What the upload dialog read from a file (QR code, PDF text, OCR), by (reader, file SHA-256, wanted fields), so
# submitting the same file does not read it again: reading can take many seconds.
_read_cache, _read_cache_lock = {}, threading.Lock()


def remember_read(key, read):
    with _read_cache_lock:
        now = time.monotonic()
        for k in [k for k, (t, _) in _read_cache.items() if now - t > READ_CACHE_SECONDS]:
            del _read_cache[k]
        if len(_read_cache) >= READ_CACHE_MAX:
            del _read_cache[min(_read_cache, key=lambda k: _read_cache[k][0])]
        _read_cache[key] = (now, read)


def cached_read(key):
    with _read_cache_lock:
        hit = _read_cache.get(key)
        return hit[1] if hit and time.monotonic() - hit[0] <= READ_CACHE_SECONDS else None


def read_claims(raw, entered):
    """{field: source} of the values the upload dialog filled from the evidence and that are still unchanged
    (form field read_from, JSON). Only fields that have a value count; the server checks qr/text claims."""
    if raw in (None, ""):
        return {}
    try:
        claims = json.loads(raw)
    except ValueError:
        claims = None
    if not isinstance(claims, dict) or any(field not in READ_FIELDS or source not in READ_SOURCES
                                           for field, source in claims.items()):
        raise QualificationError("read_from must map number, valid_from or valid_until to qr, text or ocr.")
    return {field: source for field, source in claims.items() if entered.get(field)}


def same_value(field, a, b):
    if field == "number":
        return re.sub(r"\s", "", a or "").upper() == re.sub(r"\s", "", b or "").upper()
    return a == b


def read_evidence(path, compressed, mime, entered, wanted=("number", "valid_from", "valid_until"), ocr=True,
                  seconds=READ_SECONDS, chunks=None):
    """Read number and validity dates from evidence: the QR code, the PDF text and, when something wanted is
    still missing and ocr is set, OCR. The QR code and OCR share one time limit of seconds. Best effort: the reviewer confirms what was read.
    OCR runs only when the PDF has no usable text (it gave no number); a JPEG or PNG is always OCR'd if needed.
    Returns dict(found={field: {value, source}}, sources={source: {field: value}}, dates=[{date, label, source}],
    codes (None: QR not read), qr (licence_qr.check against the entered values), issues: where the document
    differs from what was entered, notes: e.g. that OCR ran out of time). chunks: pdf_chunks, when already read."""
    deadline = time.monotonic() + seconds
    found, dates, sources, notes, texts = {}, [], {}, [], []
    seen = set()  # (date, label) already in dates
    codes = None  # None: not read (no tools, or out of time: then the background read after submit still runs)
    if licence_qr.available(mime == "application/pdf"):
        codes = licence_qr.read_codes(path, compressed, mime, deadline)
        if codes is None:
            notes.append(QR_TOO_LONG)

    def take(source, number, text_found):
        if number and "number" not in found:
            found["number"] = dict(value=number, source=source)
        for day, label in text_found:
            if (day, label) not in seen:
                seen.add((day, label))
                dates.append(dict(date=day, label=label, source=source))
        start, until = validity(text_found)
        for field, value in (("valid_from", start), ("valid_until", until)):
            if value and field not in found:
                found[field] = dict(value=value, source=source)
        sources[source] = dict(number=number, valid_from=start, valid_until=until)

    if codes:
        texts += codes
        facts = licence_qr.facts(codes)
        qr_dates = text_dates("\n".join(codes))
        qr_days = {x[0] for x in qr_dates}
        qr_dates += [(d, None) for d in facts["dates"] if d not in qr_days]
        take("qr", facts["number"], qr_dates)
    text_number = None
    if mime == "application/pdf":
        if chunks is None:
            chunks = pdf_chunks(path, compressed)
        text_number = pdf_number(path, compressed, chunks)
        # pdftotext keeps labels readable also in subset fonts; without it (or no dates) the built-in reader
        plain = pdftotext(path, compressed, deadline)
        texts.append(plain)
        found_dates = text_dates(plain) \
            or text_dates(b"\n".join(pdf_texts(path, compressed, readable=True, chunks=chunks)))
        take("text", text_number, found_dates)
    if ocr and not notes and not text_number and any(field not in found for field in wanted):
        number, text, complete = ocr_read(path, compressed, deadline, mime)
        if number or text:
            texts.append(text.decode("utf-8", "replace") if isinstance(text, bytes) else text)
            take("ocr", number, text_dates(text))
        if not complete:
            notes.append(OCR_TOO_LONG)
    read = dict(found=found, sources=sources, dates=dates, codes=codes, notes=notes,
                text="\n".join(texts)[:READ_TEXT_MAX])  # for suggesting the types a certificate also covers
    return dict(read, **compare_read(read, entered))


def compare_read(read, entered):
    """Where what was read differs from the entered values: dict(issues, qr) (qr: licence_qr.check, None when the
    QR code was not read). Separate from reading, so a read of the same file can be compared again on submit."""
    issues = []
    labels = dict(number="Number", valid_from="Valid from", valid_until="Valid until")
    for field, label in labels.items():
        typed = entered.get(field)
        for source, values in read["sources"].items():
            if source != "qr" and typed and values[field] and not same_value(field, typed, values[field]):
                issues.append(f"{label} in the document ({source.upper() if source == 'ocr' else source}) is "
                              f"{values[field]}, entered {typed}")
    qr = None
    if read["codes"] is not None:
        qr = licence_qr.check(read["codes"], entered.get("number"), entered.get("valid_from"),
                              entered.get("valid_until"))
        issues += [f"QR code: {issue}" for issue in qr["issues"]]
    return dict(issues=issues, qr=qr)


TYPE_DESCRIPTION_MAX = 300
TYPE_GROUP_MAX = 60


def type_description(body):
    """The type's description from a request body; None when it was not sent (keep the stored one)."""
    if "description" not in body or body["description"] is None:
        return None
    if not isinstance(body["description"], str) or len(body["description"].strip()) > TYPE_DESCRIPTION_MAX:
        raise QualificationError(f"The description can be at most {TYPE_DESCRIPTION_MAX} characters.")
    return " ".join(body["description"].split())


def type_group(body):
    """The type's group from a request body; None when it was not sent (keep the stored one), '' for no group."""
    if "grp" not in body or body["grp"] is None:
        return None
    if not isinstance(body["grp"], str) or len(" ".join(body["grp"].split())) > TYPE_GROUP_MAX:
        raise QualificationError(f"The group can be at most {TYPE_GROUP_MAX} characters.")
    return " ".join(body["grp"].split())


def group_spelling(con, grp, type_id=None):
    """An existing group's spelling for a group typed in another case ("drone pilots" joins "Drone pilots"); the type
    itself does not count, so the only type of a group can change its spelling."""
    if not grp:
        return grp
    row = con.execute("SELECT grp FROM qualification_types WHERE grp=? COLLATE NOCASE AND grp<>'' AND id IS NOT ?"
                      " ORDER BY sort_order LIMIT 1", (grp, type_id)).fetchone()
    return row["grp"] if row else grp


def place_in_group(con, type_id, grp):
    """Move a type that joined a group (a new type, or an edited one whose group changed) to the end of that group,
    so the groups keep their order (groups follow the order of their first type). Nothing moves for no group or a
    group with no other types."""
    if not grp:
        return
    rows = con.execute("SELECT id, grp FROM qualification_types ORDER BY sort_order, name").fetchall()
    others = [i for i, r in enumerate(rows) if r["grp"] == grp and r["id"] != type_id]
    if not others:
        return
    ids = [r["id"] for r in rows if r["id"] != type_id]
    last = rows[others[-1]]["id"]
    ids.insert(ids.index(last) + 1, type_id)
    con.executemany("UPDATE qualification_types SET sort_order=? WHERE id=?", [(n, i) for n, i in enumerate(ids, 1)])


# What a module's waiting item (modules.HOOKS "approval_queue") may hold; the others are required.
QUEUE_TEXT = {"kind": 32, "label": 40, "plural": 40, "person": 200, "what": 200, "detail": 500, "submitted_at": 40,
              "hint": 300, "href": 500, "review": 500}
QUEUE_OPTIONAL = {"plural", "detail", "submitted_at", "hint", "review"}


def module_queue_item(item):
    """One waiting item of a module for the approval queue, checked and trimmed: key (unique in the module), kind (a
    lower-case name, its filter), label (its tag), plural (its filter, default label + "s"), person, user_id
    (optional), what, detail, submitted_at (ISO time), href (a page of this site where it is handled), can_approve
    with review (the POST URL taking {action: approve|reject, reason}) or else read-only with hint (how it is
    decided, e.g. a command elsewhere). None for an item that does not fit."""
    if not isinstance(item, dict) or not item.get("key") or not re.fullmatch(r"[a-z]{1,32}", str(item.get("kind", ""))):
        return None
    out = {"key": str(item["key"])[:100], "user_id": item.get("user_id") if isinstance(item.get("user_id"), int) else None}
    for name, size in QUEUE_TEXT.items():
        value = item.get(name)
        if value in (None, "") and name not in QUEUE_OPTIONAL:
            return None
        out[name] = str(value)[:size] if value not in (None, "") else None
    for name in ("href", "review"):
        if out[name] and not re.match(r"/(?!/)", out[name]):  # a page of this site, never another host
            return None
    out["plural"] = out["plural"] or out["label"] + "s"
    out["can_approve"] = bool(item.get("can_approve")) and bool(out["review"])
    if not out["can_approve"]:
        out["review"] = None
    return out


def register(app, connection, root, require_session, history_items=None, queue_items=None):
    """history_items(con, start): approval history items of modules (modules.HOOKS "approval_history");
    queue_items(con, user): their waiting items (modules.HOOKS "approval_queue")."""
    reading, reading_lock = set(), threading.Lock()  # people whose chosen file is being read (one process, threads)
    app.config["QUALIFICATION_EVIDENCE_DIR"] = Path(root) / "qualification-evidence"
    app.config.setdefault("QUALIFICATION_IMPORT_DIR", Path(root).parent / "tmp" / "qual-import")

    @app.get("/qualifications.js")
    def qualifications_script():
        return send_from_directory(Path(__file__).parent.parent / "static", "qualifications.js")

    @app.get("/qualification-<part>.js")
    def qualification_script(part):
        """The parts of the qualifications panel; the pages that show it load them before /qualifications.js."""
        return send_from_directory(Path(__file__).parent.parent / "static", f"qualification-{part}.js")

    @app.get("/api/admin/qualification-types")
    def list_qualification_types():
        admin()
        return jsonify(types=[dict(r) for r in connection().execute(
            "SELECT * FROM qualification_types ORDER BY sort_order, name")])

    @app.put("/api/admin/qualification-types")
    def save_qualification_types():
        admin()
        body = request.get_json(silent=True)
        allowed = {"id", "name", "requires_evidence", "requires_expiry", "requires_start", "requires_number",
                   "internal", "active", "description", "grp"}
        if not isinstance(body, dict) or set(body) - {"types"} or not isinstance(body.get("types"), list):
            raise QualificationError("Invalid qualification request.")
        parsed = []
        seen_names, seen_ids = set(), set()
        for raw in body["types"]:
            if not isinstance(raw, dict) or set(raw) - allowed:
                raise QualificationError("Invalid qualification request.")
            name = raw.get("name")
            if isinstance(name, str) and not name.strip() and raw.get("id") is None:
                continue
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
                raise QualificationError("Type name must be 1-80 characters.")
            name = name.strip()
            if name.casefold() in seen_names:
                raise QualificationError("A type with that name already exists.", 409)
            seen_names.add(name.casefold())
            tid = raw.get("id")
            if tid is not None:
                if type(tid) is not int or isinstance(tid, bool) or tid <= 0:
                    raise QualificationError("Choose a valid qualification type.")
                if tid in seen_ids:
                    raise QualificationError("Invalid qualification request.")
                seen_ids.add(tid)
            if (type(raw.get("requires_evidence")) is not bool
                    or type(raw.get("requires_expiry", False)) is not bool
                    or type(raw.get("requires_start", False)) is not bool
                    or type(raw.get("requires_number", False)) is not bool
                    or type(raw.get("internal", False)) is not bool
                    or type(raw.get("active", True)) is not bool):
                raise QualificationError(
                    "Evidence requirement, date requirements, internal and active must be true or false.")
            parsed.append(dict(
                id=tid, name=name, requires_evidence=raw["requires_evidence"], description=type_description(raw),
                grp=type_group(raw),
                requires_expiry=raw.get("requires_expiry", True), requires_start=raw.get("requires_start", True),
                requires_number=raw.get("requires_number", False),
                internal=raw.get("internal", False), active=raw.get("active", True)))
        con = connection()
        try:
            with db.write_lock, con:
                con.execute("BEGIN IMMEDIATE")
                existing = {r["id"]: r for r in con.execute("SELECT * FROM qualification_types")}
                for item in parsed:
                    if item["id"] is not None and item["id"] not in existing:
                        raise QualificationError("No such qualification type.", 404)
                for item in parsed:
                    if item["description"] is None:  # not sent: keep it
                        item["description"] = existing[item["id"]]["description"] if item["id"] else ""
                    if item["grp"] is None:
                        item["grp"] = existing[item["id"]]["grp"] if item["id"] else ""
                for order, item in enumerate(parsed, 1):
                    if item["id"] is None:
                        item["id"] = con.execute(
                            "INSERT INTO qualification_types(name,requires_evidence,requires_expiry,requires_start,"
                            "requires_number,internal,sort_order,active,description,grp) VALUES (?,?,?,?,?,?,?,?,?,?)",
                            (item["name"], item["requires_evidence"], item["requires_expiry"], item["requires_start"],
                             item["requires_number"], item["internal"], order, item["active"],
                             item["description"], item["grp"])).lastrowid
                    else:
                        con.execute(
                            "UPDATE qualification_types SET name=?,requires_evidence=?,requires_expiry=?,"
                            "requires_start=?,requires_number=?,internal=?,sort_order=?,active=?,description=?,grp=?"
                            " WHERE id=?",
                            (item["name"], item["requires_evidence"], item["requires_expiry"], item["requires_start"],
                             item["requires_number"], item["internal"], order, item["active"], item["description"],
                             item["grp"], item["id"]))
                leftover = [rid for rid in existing if rid not in {item["id"] for item in parsed}]
                leftover.sort(key=lambda rid: (existing[rid]["sort_order"], existing[rid]["name"].casefold()))
                for offset, rid in enumerate(leftover, len(parsed) + 1):
                    con.execute("UPDATE qualification_types SET sort_order=? WHERE id=?", (offset, rid))
                audit(con, None, g.user["id"], "types-updated", dict(types=[
                    {key: item[key] for key in (
                        "id", "name", "requires_evidence", "requires_expiry", "requires_start", "requires_number",
                        "internal", "active", "description", "grp")}
                    for item in parsed]))
        except sqlite3.IntegrityError as exc:
            if "qualification_types.name" not in str(exc):
                raise
            raise QualificationError("A type with that name already exists.", 409) from exc
        return jsonify(ok=True, ids=[item["id"] for item in parsed])

    @app.get("/api/admin/qualification-pending")
    def qualification_pending():
        """Submissions waiting for approval, with what the queue shows: whether approval is possible now (and
        why not), the training pass details, the approved one it would replace and the person's profile."""
        admin()
        con = connection()
        rows = con.execute(
            "SELECT q.*,t.name AS category,t.requires_evidence,t.requires_expiry,t.requires_start,t.requires_number,"
            " t.active,t.description AS type_description,COALESCE(u.display_name,u.username) AS person"
            " FROM qualification_submissions q"
            " JOIN users u ON u.id=q.user_id JOIN qualification_types t ON t.id=q.type_id"
            " WHERE q.status='pending' ORDER BY q.id").fetchall()
        from accounts import profiles
        out = []
        for r in rows:
            link = con.execute(
                "SELECT p.training_id,t.name AS training,p.access_answer,"
                " COALESCE(b.display_name,b.username) AS briefed_by FROM training_progress p"
                " JOIN trainings t ON t.id=p.training_id LEFT JOIN users b ON b.id=p.briefed_by"
                " WHERE p.submission_id=?", (r["id"],)).fetchone()
            current = con.execute(
                "SELECT id,valid_from,valid_until,number FROM qualification_submissions"
                " WHERE user_id=? AND type_id=? AND status='approved'", (r["user_id"], r["type_id"])).fetchone()
            profile = con.execute(
                "SELECT COALESCE(d.name,p.department_text) AS department,ro.name AS role FROM user_profiles p"
                " LEFT JOIN profile_departments d ON d.id=p.department_id LEFT JOIN profile_roles ro ON ro.id=p.role_id"
                " WHERE p.user_id=?", (r["user_id"],)).fetchone() if profiles.enabled() else None
            score = re.search(r"passed (\d+)/(\d+)", r["note"] or "") if link else None
            retake = con.execute(  # a retake for an access extension: sent with the new end date once approved
                "SELECT end_date FROM training_extensions WHERE user_id=? AND training_id=? AND status='retake'"
                " ORDER BY id DESC LIMIT 1", (r["user_id"], link["training_id"])).fetchone() if link else None
            problem = approval_problem(r, evidence_root(), retries=())
            out.append({
                "id": r["id"], "user_id": r["user_id"], "type_id": r["type_id"],
                "category": r["category"], "type_description": r["type_description"] or None,
                "requires_start": r["requires_start"],
                "requires_expiry": r["requires_expiry"], "valid_from": r["valid_from"],
                "valid_until": r["valid_until"], "number": r["number"], "submitted_at": r["submitted_at"],
                "person": r["person"], "has_evidence": bool(r["evidence_path"]),
                "evidence_name": r["filename"] if r["evidence_path"] else None,
                "evidence_mime": r["mime"] if r["evidence_path"] else None,
                "evidence_label": r["note"] or None,
                "training_id": link["training_id"] if link else None,
                "training": link["training"] if link else None,
                "score": f"{score[1]} / {score[2]}" if score else None,
                "briefed_by": link["briefed_by"] if link else None,
                "access_answer": link["access_answer"] if link else None,
                "extension_end": retake["end_date"] if retake else None,
                "replaces": dict(current) if current else None,
                "role": profile["role"] if profile else None,
                "department": profile["department"] if profile else None,
                "can_approve": problem is None, "blocked_reason": problem,
                **(profiles.work_and_supervisors(con, r["user_id"]) if profile else {}),
            })
        return jsonify(submissions=out)

    @app.get("/api/admin/module-pending")
    def module_pending():
        """What modules add to the approval queue (the "approval_queue" hook), oldest first; an item that does not
        fit (module_queue_item) is left out."""
        admin()
        items = [i for i in map(module_queue_item, queue_items(connection(), g.user) if queue_items else ()) if i]
        return jsonify(items=sorted(items, key=lambda i: (i["submitted_at"] or "", i["kind"], i["key"])))

    @app.get("/api/admin/approval-history")
    def approval_history_list():
        """Decided approvals for the queue's Decided view: qualifications, training passes, access extensions and
        what modules add (the agenda: bookings and flight plans), newest decision first, a page at a time
        (approval_history.py)."""
        admin()
        from logbook import approval_history
        kind, period = request.args.get("kind", ""), request.args.get("period", "90d")
        if kind and kind not in approval_history.KINDS:
            raise QualificationError("kind must be training, qualification, booking, extension or operation.")
        if period not in approval_history.PERIODS:
            raise QualificationError("period must be 90d, year or all.")
        try:
            page = int(request.args.get("page") or 1)
        except ValueError:
            page = 0
        if page < 1:
            raise QualificationError("page must be a positive number.")
        size = request.args.get("size", approval_history.PAGE_SIZE, type=int)
        size = size if size in approval_history.SIZES else approval_history.PAGE_SIZE
        items, total = approval_history.history(connection(), kind, request.args.get("q", ""), period, page,
                                                extra=history_items, size=size)
        return jsonify(items=items, total=total, page=page, page_size=size)

    @app.get("/api/admin/qualifications/import/template")
    def qualification_import_template():
        admin()
        return Response(qualification_import.TEMPLATE, mimetype="text/csv", headers={
            "Content-Disposition": 'attachment; filename="qualification-import.csv"',
            "Cache-Control": "private, no-store"})

    @app.post("/api/admin/qualifications/import")
    def qualification_import_preview():
        admin()
        request.max_content_length = qualification_import.MAX_UPLOAD_BYTES + 1024 * 1024
        upload = request.files.get("file")
        if upload is None or not upload.filename:
            raise QualificationError("Choose a CSV or a ZIP that contains manifest.csv.")
        raw = upload.stream.read(qualification_import.MAX_UPLOAD_BYTES + 1)
        if len(raw) > qualification_import.MAX_UPLOAD_BYTES:
            raise QualificationError("Import must be at most 200 MiB.")
        return jsonify(qualification_import.store_preview(app, connection(), upload.filename, raw))

    @app.post("/api/admin/qualifications/import/commit")
    def qualification_import_commit():
        admin()
        body = json_body(("token",))
        token = body.get("token")
        if not isinstance(token, str) or not token:
            raise QualificationError("Upload the CSV or ZIP again to preview it.")
        return jsonify(qualification_import.commit(app, connection(), token)), 201

    @app.errorhandler(QualificationError)
    def qualification_error(exc):
        return jsonify(error=str(exc)), exc.status

    def admin():
        require_session()
        if not g.user["is_admin"]:
            raise QualificationError("Administrator access required.", 403)

    def evidence_root():
        return Path(app.config["QUALIFICATION_EVIDENCE_DIR"])

    def json_body(allowed):
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or set(body) - set(allowed):
            raise QualificationError("Invalid qualification request.")
        return body

    @app.post("/api/qualification-types")
    @app.put("/api/qualification-types/<int:type_id>")
    def save_qualification_type(type_id=None):
        admin()
        body = json_body(("name", "requires_evidence", "requires_expiry", "requires_start", "requires_number",
                          "internal", "active", "description", "grp"))
        description = type_description(body)
        grp = type_group(body)
        name = body.get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
            raise QualificationError("Type name must be 1-80 characters.")
        if (type(body.get("requires_evidence")) is not bool
                or type(body.get("requires_expiry", False)) is not bool
                or type(body.get("requires_start", False)) is not bool
                or type(body.get("requires_number", False)) is not bool
                or type(body.get("internal", False)) is not bool
                or type(body.get("active", True)) is not bool):
            raise QualificationError("Evidence requirement, date requirements, internal and active must be true or false.")
        con = connection()
        try:
            with db.write_lock, con:
                con.execute("BEGIN IMMEDIATE")
                grp = group_spelling(con, grp, type_id)
                if type_id is not None:
                    existing = con.execute("SELECT * FROM qualification_types WHERE id=?", (type_id,)).fetchone()
                    if existing is None:
                        raise QualificationError("No such qualification type.", 404)
                    requires_expiry = body.get("requires_expiry", bool(existing["requires_expiry"]))
                    requires_start = body.get("requires_start", bool(existing["requires_start"]))
                    internal = body.get("internal", bool(existing["internal"]))
                    requires_number = body.get("requires_number", bool(existing["requires_number"]))
                    if description is None:
                        description = existing["description"]
                    if grp is None:
                        grp = existing["grp"]
                    con.execute("UPDATE qualification_types SET name=?,requires_evidence=?,requires_expiry=?,"
                                "requires_start=?,requires_number=?,internal=?,active=?,description=?,grp=? WHERE id=?",
                                (name.strip(), body["requires_evidence"], requires_expiry, requires_start,
                                 requires_number, internal, body.get("active", True), description, grp, type_id))
                    if grp != existing["grp"]:
                        place_in_group(con, type_id, grp)
                else:
                    requires_expiry = body.get("requires_expiry", True)
                    requires_start = body.get("requires_start", True)
                    internal = body.get("internal", False)
                    requires_number = body.get("requires_number", False)
                    nxt = con.execute("SELECT COALESCE(MAX(sort_order),0)+1 FROM qualification_types").fetchone()[0]
                    type_id = con.execute(
                        "INSERT INTO qualification_types(name,requires_evidence,requires_expiry,requires_start,"
                        "requires_number,internal,sort_order,active,description,grp) VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (name.strip(), body["requires_evidence"], requires_expiry, requires_start, requires_number,
                         internal, nxt, body.get("active", True), description or "", grp or "")).lastrowid
                    place_in_group(con, type_id, grp or "")
                audit(con, None, g.user["id"], "type-updated",
                      dict(type_id=type_id, name=name.strip(), requires_evidence=body["requires_evidence"],
                           requires_expiry=requires_expiry, requires_start=requires_start,
                           requires_number=requires_number, internal=internal,
                           active=body.get("active", True), description=description, grp=grp))
        except sqlite3.IntegrityError as exc:
            if "qualification_types.name" not in str(exc):
                raise
            raise QualificationError("A type with that name already exists.", 409) from exc
        return jsonify(ok=True, id=type_id)

    @app.get("/api/users/<int:user_id>/qualifications")
    def list_qualifications(user_id):
        con = connection()
        private_subject(con, g.user, user_id)
        return jsonify(qualifications_payload(con, g.user, user_id))

    @app.post("/api/users/<int:user_id>/qualifications")
    def submit_qualification(user_id):
        require_session()
        con = connection()
        private_subject(con, g.user, user_id)
        request.max_content_length = MAX_EVIDENCE_BYTES + 1024 * 1024
        if set(request.form) - {"type_id", "valid_from", "valid_until", "number", "read_from", "also_type_ids"} \
                or set(request.files) - {"evidence"}:
            raise QualificationError("Send only a type, validity dates, a number and optional evidence.")
        if len(request.files.getlist("evidence")) > 1:
            raise QualificationError("Attach one PDF, JPEG or PNG per submission.")
        tid, until = integer(request.form.get("type_id")), expiry(request.form.get("valid_until"))
        start = expiry(request.form.get("valid_from"), "Valid from")
        number = licence_number(request.form.get("number"))
        if start and until and start > until:
            raise QualificationError("Valid from must be on or before Valid until.")
        claims = read_claims(request.form.get("read_from"), dict(number=number, valid_from=start, valid_until=until))
        also = also_type_ids(request.form.get("also_type_ids"), tid)  # the certificate covers these too
        uploaded = request.files.get("evidence")
        staged = destination = None
        copies = []  # evidence copies for the other records: each record owns its file, so deleting one keeps the rest
        committed = False
        filename = mime = None
        compressed, size = False, 0
        read, filled, unchecked = None, {}, {}
        try:
            if uploaded and uploaded.filename:
                filename = secure_filename(uploaded.filename)[:160]
                if not filename:
                    raise QualificationError("Choose an evidence filename.")
                folder = evidence_root()
                folder.mkdir(parents=True, exist_ok=True, mode=0o700)
                try:
                    staged, compressed, size, _, sha256 = storage.save_attachment(uploaded.stream, folder,
                                                                                    MAX_EVIDENCE_BYTES)
                except ValueError as exc:
                    raise QualificationError("Evidence must be non-empty and at most 20 MiB.") from exc
                mime = evidence_format(staged, compressed, filename)
                kind = con.execute("SELECT * FROM qualification_types WHERE id=?", (tid,)).fetchone()
                # Empty fields are read from the evidence (the reviewer confirms them); typed values are kept.
                wanted = [field for field, key in (("number", "requires_number"), ("valid_from", "requires_start"),
                                                   ("valid_until", "requires_expiry")) if kind is not None and kind[key]]
                entered = dict(number=number, valid_from=start, valid_until=until)
                need_read = claims or any(entered[field] is None for field in wanted)
                # the dialog already read this very file (with OCR): use that instead of reading it again
                read = cached_read((g.user["id"], sha256, tuple(wanted))) if need_read else None
                if read is not None:
                    read = dict(read, **compare_read(read, entered))  # against the values submitted now
                trusted = ("qr", "text", "ocr") if read else ("qr", "text")
                guess_number = number is None and "number" not in wanted and mime == "application/pdf"
                chunks = pdf_chunks(staged, compressed) if mime == "application/pdf" and (
                    (need_read and read is None) or guess_number) else None  # decompressed once for both
                if guess_number:
                    number = entered["number"] = pdf_number(staged, compressed, chunks)  # as before: from the text only
                if need_read:
                    # No OCR here: the dialog already read the chosen file and filled its OCR results into the form.
                    # Values the dialog filled (claims) are checked against the QR code and PDF text read here.
                    if read is None:
                        read = read_evidence(staged, compressed, mime, entered, wanted, ocr=False,
                                             seconds=app.config.get("QUALIFICATION_READ_SECONDS", READ_SECONDS),
                                             chunks=chunks)
                    for field, source in claims.items():
                        # confirmed by any source read on the server (claimed one first); OCR only from the dialog's
                        # read of this same file (it does not run on submit)
                        confirmed = next((s for s in dict.fromkeys((source, "qr", "text")) if s in trusted
                                          and read["sources"].get(s, {}).get(field)
                                          and same_value(field, entered[field], read["sources"][s][field])), None)
                        if confirmed:
                            filled[field] = confirmed
                        else:
                            unchecked[field] = source
                    for field in wanted:
                        if entered[field] is None and field in read["found"]:
                            filled[field] = read["found"][field]["source"]
                            entered[field] = read["found"][field]["value"]
                    if entered["valid_from"] and entered["valid_until"] and entered["valid_from"] > entered["valid_until"]:
                        read_dates = ", ".join(f"{label} {entered[field]}" for field, label in
                                               (("valid_from", "Valid from"), ("valid_until", "Valid until"))
                                               if field in filled and field not in claims)
                        raise QualificationError("Valid from must be on or before Valid until"
                                                 + (f" (read from the evidence: {read_dates})." if read_dates else "."))
                    number, start, until = entered["number"], entered["valid_from"], entered["valid_until"]
            with db.write_lock, con:
                con.execute("BEGIN IMMEDIATE")
                private_subject(con, g.user, user_id)
                kinds = []
                for index, type_id in enumerate([tid] + also):  # the chosen type, then the ones it also covers
                    kind = con.execute("SELECT * FROM qualification_types WHERE id=? AND active=1", (type_id,)).fetchone()
                    if kind is None:
                        raise QualificationError("Choose an active qualification type." if index == 0
                                                 else "A qualification the certificate also covers is not active.")
                    of = f" ({kind['name']}, also covered)" if index else ""  # a covered type is named in the message
                    if kind["requires_evidence"] and staged is None:
                        raise QualificationError(f"This qualification requires evidence{of}.")
                    if kind["requires_expiry"] and until is None:
                        raise QualificationError(f"This qualification requires an expiry date{of}.")
                    if kind["requires_start"] and start is None:
                        raise QualificationError(f"This qualification requires a Valid from date{of}.")
                    if index and kind["requires_number"] and not number:
                        raise QualificationError(f"This qualification requires a number{of}.")
                    if con.execute("SELECT 1 FROM qualification_submissions WHERE user_id=? AND type_id=?"
                                   " AND status='pending'", (user_id, type_id)).fetchone():
                        raise QualificationError("There is already a pending submission for this type"
                                                 + (f" ({kind['name']})" if index else "") + ". Withdraw it first.", 409)
                    kinds.append(kind)
                if staged:
                    destination = evidence_root() / (uuid.uuid4().hex + (".gz" if compressed else ".bin"))
                    os.replace(staged, destination)
                    for _ in also:
                        copy = evidence_root() / (uuid.uuid4().hex + (".gz" if compressed else ".bin"))
                        copies.append(copy)
                        shutil.copyfile(destination, copy)
                files = [destination] + copies if destination else [None] * len(kinds)
                sids = []
                for kind, path in zip(kinds, files):
                    one = con.execute(
                        "INSERT INTO qualification_submissions(user_id,type_id,valid_from,valid_until,number,status,"
                        " submitted_by,submitted_at,evidence_path,filename,mime,compressed,size_bytes)"
                        " VALUES (?,?,?,?,?,'pending',?,?,?,?,?,?,?)",
                        (user_id, kind["id"], start, until, number, g.user["id"], utc_now(),
                         path.name if path else None, filename, mime, int(compressed), size)).lastrowid
                    sids.append(one)
                    if read and read["codes"] is not None:
                        con.execute("UPDATE qualification_submissions SET qr_json=? WHERE id=?",
                                    (json.dumps({"codes": read["codes"], "checked_at": utc_now()}), one))
                    details = dict(id=one, category=kind["name"], valid_from=start, valid_until=until, number=number,
                                   has_evidence=bool(path))
                    if len(kinds) > 1:
                        details["certificate_covers"] = [k["name"] for k in kinds]  # submitted together, one file each
                    if filled:
                        details["read_from"] = filled  # field: 'qr' or 'text' that confirmed it or that it was read from on submit
                    if unchecked:
                        details["read_unchecked"] = unchecked  # what the dialog reports it read, not confirmed on submit
                    if read and read["issues"]:
                        details["differs"] = read["issues"]
                    audit(con, user_id, g.user["id"], "submitted", details)
                sid = sids[0]
                if not g.user["is_admin"]:
                    person = con.execute("SELECT COALESCE(display_name, username) FROM users WHERE id=?",
                                         (user_id,)).fetchone()[0]
                    names = [k["name"] for k in kinds]
                    listed = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
                    mail.notify_admins(con, f"Qualification to approve: {listed} of {person}",
                                       f"{person} submitted {listed}" + (" (one certificate)" if len(names) > 1 else "")
                                       + (f", valid until {until}" if until else "")
                                       + (". They wait" if len(names) > 1 else ". It waits") + " for approval.",
                                       "/people?tab=approvals")
            committed = True
            if destination and not (read and read["codes"] is not None) \
                    and app.config.get("QUALIFICATION_QR_BACKGROUND", True) \
                    and licence_qr.available(pdf=mime == "application/pdf"):
                actor = g.user["id"]

                def read_later():  # a few seconds per PDF: not while the person waits
                    for one in sids:  # one per record (each has its own copy of the file)
                        try:
                            con2 = connection()
                            row = con2.execute("SELECT * FROM qualification_submissions WHERE id=?", (one,)).fetchone()
                            if row:
                                read_qr(con2, row, evidence_root(), actor)
                        except Exception:  # noqa: BLE001 - the reviewer can still run Check QR codes
                            logging.getLogger(__name__).exception("reading the QR code of submission %s failed", one)
                threading.Thread(target=read_later, daemon=True, name="licence-qr").start()
            return jsonify(ok=True, id=sid, ids=sids, number=number, valid_from=start, valid_until=until,
                           read_from=filled, issues=read["issues"] if read else []), 201
        finally:
            if staged:
                staged.unlink(missing_ok=True)
            if not committed:
                for path in [destination] + copies:
                    if path:
                        path.unlink(missing_ok=True)

    @app.post("/api/users/<int:user_id>/qualifications/read")
    def read_qualification_evidence(user_id):
        """What the chosen evidence says, before submitting: nothing is stored and the file is deleted again."""
        require_session()
        con = connection()
        private_subject(con, g.user, user_id)
        request.max_content_length = MAX_EVIDENCE_BYTES + 1024 * 1024
        if set(request.form) - {"type_id", "valid_from", "valid_until", "number"} or set(request.files) != {"evidence"} \
                or len(request.files.getlist("evidence")) > 1:
            raise QualificationError("Send one evidence file and optionally the entered values.")
        entered = dict(valid_from=expiry(request.form.get("valid_from"), "Valid from"),
                       valid_until=expiry(request.form.get("valid_until")),
                       number=licence_number(request.form.get("number")))
        uploaded = request.files["evidence"]
        filename = secure_filename(uploaded.filename or "")[:160]
        if not filename:
            raise QualificationError("Choose an evidence filename.")
        folder = evidence_root()
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        with reading_lock:  # one read at a time per person: each can take up to READ_SECONDS
            if g.user["id"] in reading:
                raise QualificationError("The previous file is still being read; try again when it is done.", 429)
            reading.add(g.user["id"])
        staged = None
        try:
            try:
                staged, compressed, _, _, sha256 = storage.save_attachment(uploaded.stream, folder, MAX_EVIDENCE_BYTES)
            except ValueError as exc:
                raise QualificationError("Evidence must be non-empty and at most 20 MiB.") from exc
            kind = None
            if request.form.get("type_id"):
                kind = con.execute("SELECT * FROM qualification_types WHERE id=?",
                                   (integer(request.form["type_id"]),)).fetchone()
            wanted = READ_FIELDS if kind is None else tuple(
                field for field, key in (("number", "requires_number"), ("valid_from", "requires_start"),
                                         ("valid_until", "requires_expiry")) if kind[key])
            read = read_evidence(staged, compressed, evidence_format(staged, compressed, filename), entered, wanted,
                                 seconds=app.config.get("QUALIFICATION_READ_SECONDS", READ_SECONDS))
            if not read["notes"]:  # a complete read (not cut short by the time limit) is reused on submit
                remember_read((g.user["id"], sha256, tuple(wanted)), read)
        finally:
            with reading_lock:
                reading.discard(g.user["id"])
            if staged:
                staged.unlink(missing_ok=True)
        qr = read["qr"]
        if qr is not None and not g.user["is_admin"]:
            qr = {key: qr[key] for key in ("status", "authority", "issues")}
        number = entered["number"] or read["found"].get("number", {}).get("value")
        suggestions = covered_suggestions(con, read.get("text", ""), number, kind["id"] if kind is not None else None)
        return jsonify(found=read["found"], dates=read["dates"], issues=read["issues"], notes=read["notes"], qr=qr,
                       suggestions=suggestions)

    @app.post("/api/qualification-submissions/<int:sid>/review")
    def review_qualification(sid):
        require_session()
        body = json_body(("action", "reason"))
        action = body.get("action")
        if action not in ("approve", "reject", "withdraw"):
            raise QualificationError("Choose approve, reject or withdraw.")
        reason = body.get("reason") or ""
        if not isinstance(reason, str) or len(reason.strip()) > 500:
            raise QualificationError("The reason is text of at most 500 characters.")
        reason = reason.strip() if action == "reject" else ""
        con = connection()
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = visible_submission(con, g.user, sid)
            if action != "withdraw" and not g.user["is_admin"]:
                raise QualificationError("Administrator approval required.", 403)
            if row["status"] != "pending":
                raise QualificationError("Only pending submissions can be reviewed or withdrawn.", 409)
            if action == "approve":
                problem = approval_problem(row, evidence_root())
                if problem:
                    raise QualificationError(problem)
                con.execute("UPDATE qualification_submissions SET status='superseded'"
                            " WHERE user_id=? AND type_id=? AND status='approved'", (row["user_id"], row["type_id"]))
            state = {"approve": "approved", "reject": "rejected", "withdraw": "withdrawn"}[action]
            con.execute("UPDATE qualification_submissions SET status=?,reviewed_by=?,reviewed_at=?,review_note=? WHERE id=?",
                        (state, g.user["id"], utc_now(), reason or None, sid))
            if action == "approve" and row["user_id"] != g.user["id"]:
                mail.notify(con, row["user_id"], "reviews", f"Approved: {row['category']}",
                            f"An administrator approved your {row['category']}.", "/account")
            if action == "reject":
                mail.notify(con, row["user_id"], "reviews", f"Not approved: {row['category']}",
                            f"An administrator did not approve your {row['category']}."
                            + (f"\n\nReason: {reason}" if reason else "")
                            + "\n\nYou can submit it again from your qualifications.", "/account")
            if action in ("reject", "withdraw"):
                from training.training import clear_progress_for_submission
                clear_progress_for_submission(con, sid)
            else:
                from training.training import queue_access_after_approval
                queue_access_after_approval(con, sid)
            audit(con, row["user_id"], g.user["id"], state,
                  dict(id=sid, category=row["category"], valid_from=row["valid_from"], valid_until=row["valid_until"],
                       **({"reason": reason} if reason else {})))
        return jsonify(ok=True)

    @app.post("/api/qualification-submissions/<int:sid>/revoke")
    def revoke_qualification(sid):
        """Admins take back an approval, with a reason. The record, its approval and its evidence stay."""
        admin()
        reason = json_body(("reason",)).get("reason")
        if not isinstance(reason, str) or not reason.strip() or len(reason.strip()) > 500:
            raise QualificationError("Give a reason of at most 500 characters.")
        reason = reason.strip()
        con = connection()
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = visible_submission(con, g.user, sid)
            if row["status"] != "approved":
                raise QualificationError("Only approved qualifications can be revoked.", 409)
            stamp = utc_now()
            con.execute("UPDATE qualification_submissions SET status='revoked',revoked_by=?,revoked_at=?,revoke_reason=?"
                        " WHERE id=?", (g.user["id"], stamp, reason, sid))
            from training.training import withdraw_open_extensions
            withdraw_open_extensions(con, sid, g.user["id"])
            if row["user_id"] != g.user["id"]:
                mail.notify(con, row["user_id"], "reviews", f"Revoked: {row['category']}",
                            f"An administrator revoked your {row['category']}. It is no longer valid."
                            f"\n\nReason: {reason}", "/account")
            audit(con, row["user_id"], g.user["id"], "revoked",
                  dict(id=sid, category=row["category"], valid_from=row["valid_from"], valid_until=row["valid_until"],
                       reason=reason))
        return jsonify(ok=True)

    @app.put("/api/qualification-submissions/<int:sid>")
    def edit_qualification_dates(sid):
        """Admins correct the validity dates or the number of a submission in any status."""
        admin()
        body = json_body(("valid_from", "valid_until", "number"))
        if not body:
            raise QualificationError("Send valid_from, valid_until and/or number.")
        con = connection()
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = visible_submission(con, g.user, sid)
            start = expiry(body["valid_from"], "Valid from") if "valid_from" in body else row["valid_from"]
            until = expiry(body["valid_until"]) if "valid_until" in body else row["valid_until"]
            if start and until and start > until:
                raise QualificationError("Valid from must be on or before Valid until.")
            if row["requires_expiry"] and until is None:
                raise QualificationError("This qualification requires an expiry date.")
            if row["requires_start"] and start is None:
                raise QualificationError("This qualification requires a Valid from date.")
            number = licence_number(body["number"]) if "number" in body else row["number"]
            if row["requires_number"] and row["status"] == "approved" and number is None:
                raise QualificationError("This qualification requires a number.")
            if (start, until) != (row["valid_from"], row["valid_until"]):
                con.execute("UPDATE qualification_submissions SET valid_from=?,valid_until=? WHERE id=?",
                            (start, until, sid))
                audit(con, row["user_id"], g.user["id"], "dates-changed",
                      dict(id=sid, category=row["category"], valid_from=start, valid_until=until,
                           old_valid_from=row["valid_from"], old_valid_until=row["valid_until"]))
            if number != row["number"]:
                con.execute("UPDATE qualification_submissions SET number=? WHERE id=?", (number, sid))
                audit(con, row["user_id"], g.user["id"], "number-changed",
                      dict(id=sid, category=row["category"], number=number, old_number=row["number"]))
        return jsonify(ok=True)

    @app.get("/api/qualification-submissions/<int:sid>/evidence")
    def download_qualification_evidence(sid):
        return send_evidence(sid, inline=False)

    @app.get("/api/qualification-submissions/<int:sid>/evidence/view")
    def view_qualification_evidence(sid):
        return send_evidence(sid, inline=True)

    def send_evidence(sid, inline):
        row = visible_submission(connection(), g.user, sid)
        if not row["evidence_path"]:
            raise QualificationError("No evidence file is available.", 404)
        path = evidence_root() / row["evidence_path"]
        if problem := storage.stored_file_problem(path):
            app.logger.error("Missing private evidence for qualification submission %s (%s): %s", sid, path, problem)
            raise QualificationError(storage.UNAVAILABLE, 503)
        # Inline only for the same safe types as flight attachments; PDF viewers break under a sandbox.
        mimetype = storage.view_type(row["filename"] or "") if inline else row["mime"]
        if not mimetype:
            raise QualificationError("This file type cannot be viewed in the browser; download it instead.", 415)
        headers = {"Content-Disposition": f'{"inline" if inline else "attachment"}; filename="{row["filename"]}"',
                   "Content-Length": str(row["size_bytes"]), "Cache-Control": "private, no-store",
                   "X-Content-Type-Options": "nosniff"}
        if not (inline and mimetype == "application/pdf"):
            headers["Content-Security-Policy"] = "sandbox; default-src 'none'" + ("; img-src 'self'" if inline else "")
        return Response(storage.chunks(path, bool(row["compressed"])), mimetype=mimetype, headers=headers)

    @app.delete("/api/qualification-submissions/<int:sid>/evidence")
    @app.delete("/api/qualification-submissions/<int:sid>")
    def delete_qualification(sid):
        admin()
        con = connection()
        evidence_only = request.path.endswith("/evidence")
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            row = visible_submission(con, g.user, sid)
            if row["evidence_path"]:
                (evidence_root() / row["evidence_path"]).unlink(missing_ok=True)
            if evidence_only:
                con.execute("UPDATE qualification_submissions SET evidence_path=NULL,filename=NULL,mime=NULL,"
                            " qr_json=NULL,evidence_deleted_at=? WHERE id=?", (utc_now(), sid))
            else:
                con.execute("DELETE FROM qualification_submissions WHERE id=?", (sid,))
            audit(con, row["user_id"], g.user["id"], "evidence-deleted" if evidence_only else "deleted",
                  dict(id=sid, category=row["category"], valid_from=row["valid_from"],
                       valid_until=row["valid_until"], status=row["status"]))
        return jsonify(ok=True)

    @app.post("/api/admin/qualifications/fill-numbers")
    def fill_qualification_numbers():
        """Fill the empty number of approved qualifications of types that require one, from their PDF evidence."""
        admin()
        con = connection()
        rows = con.execute(
            "SELECT q.id,q.user_id,q.evidence_path,q.compressed,q.mime,t.name AS category,"
            " COALESCE(u.display_name,u.username) AS person FROM qualification_submissions q"
            " JOIN qualification_types t ON t.id=q.type_id JOIN users u ON u.id=q.user_id"
            " WHERE q.status='approved' AND t.requires_number=1 AND COALESCE(q.number,'')=''"
            " ORDER BY person, t.sort_order").fetchall()
        found, unread, later = [], [], []
        deadline = time.monotonic() + 90  # OCR takes seconds per scan: stop in time and let the admin run it again
        for row in rows:  # read the PDFs before taking the write lock
            path = evidence_root() / row["evidence_path"] if row["evidence_path"] else None
            pdf = path is not None and row["mime"] == "application/pdf"
            number = pdf_number(path, bool(row["compressed"])) if pdf else None
            if number is None and pdf and ocr_available():
                if time.monotonic() > deadline:
                    later.append(dict(id=row["id"], user_id=row["user_id"], person=row["person"],
                                      category=row["category"]))
                    continue
                number = ocr_number(path, bool(row["compressed"]))
            item = dict(id=row["id"], user_id=row["user_id"], person=row["person"], category=row["category"])
            if number:
                found.append(dict(item, number=number))
            else:
                unread.append(item)
        filled = []
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            for item in found:
                if con.execute("UPDATE qualification_submissions SET number=? WHERE id=? AND COALESCE(number,'')=''",
                               (item["number"], item["id"])).rowcount:
                    audit(con, item["user_id"], g.user["id"], "number-changed",
                          dict(id=item["id"], category=item["category"], number=item["number"], old_number=None,
                               source="evidence"))
                    filled.append(item)
        return jsonify(filled=filled, unread=unread, later=later, ocr=ocr_available())

    @app.post("/api/admin/qualifications/check-qr")
    def check_qualification_qr():
        """Read the QR codes of approved and pending licences with evidence: those not read yet, or with
        {"before": "<UTC time>"} also those last read before then (the dialog's Read all: one run, read once each).
        Reads for about {"seconds": n} (default 20, at most 90) and returns the results with how many are left, so the
        dialog calls it again until none are left and shows the progress."""
        admin()
        if not licence_qr.available():
            raise QualificationError("QR codes cannot be read on this server: install zbar-tools and poppler-utils.", 503)
        body = request.get_json(silent=True) or {}
        before = body.get("before") if isinstance(body.get("before"), str) else None
        seconds = body.get("seconds", 20)
        seconds = min(90, max(0, seconds)) if isinstance(seconds, (int, float)) and not isinstance(seconds, bool) else 20
        con = connection()
        rows = con.execute(
            "SELECT q.*,t.name AS category,COALESCE(u.display_name,u.username) AS person"
            " FROM qualification_submissions q JOIN qualification_types t ON t.id=q.type_id JOIN users u ON u.id=q.user_id"
            " WHERE q.status IN ('approved','pending') AND q.evidence_path IS NOT NULL"
            " AND (q.qr_json IS NULL OR (? IS NOT NULL AND COALESCE(json_extract(q.qr_json,'$.checked_at'),'') < ?))"
            " ORDER BY person, t.sort_order", (before, before)).fetchall()
        if seconds == 0:  # only count, so the dialog can show the progress from the start
            return jsonify(results=[], later=len(rows), total=len(rows))
        results, later = [], 0
        deadline = time.monotonic() + seconds
        for row in rows:
            if time.monotonic() > deadline:
                later += 1
                continue
            try:
                result = read_qr(con, row, evidence_root(), g.user["id"])
            except Exception:  # noqa: BLE001 - one unreadable file must not stop the others
                logging.getLogger(__name__).exception("reading the QR code of submission %s failed", row["id"])
                con.execute("UPDATE qualification_submissions SET qr_json=? WHERE id=?",
                            (json.dumps({"codes": [], "checked_at": utc_now(), "error": True}), row["id"]))
                con.commit()
                result = dict(status="none", number=None, issues=["could not be read"], authority=None, filled=None)
            results.append(dict(id=row["id"], user_id=row["user_id"], person=row["person"], category=row["category"],
                                status=result["status"], number=result["number"], issues=result["issues"],
                                authority=(result["authority"] or {}).get("name"),
                                filled=result["filled"]))
        return jsonify(results=results, later=later, total=len(rows))

    @app.get("/api/pilots")
    def list_pilots():
        """Active people with their approved, unexpired qualifications, for documents such as the Operations
        Manual. Admins only (a read-only API key of an admin account is enough). No contact details."""
        if not g.user["is_admin"]:
            raise QualificationError("Administrator access required.", 403)
        wanted = {name.strip().casefold() for name in (request.args.get("qualification") or "").split(",") if name.strip()}
        only_active = request.args.get("active", "1") not in ("0", "false")
        today = datetime.date.today().isoformat()
        people = {}
        for row in connection().execute(
                "SELECT u.id,COALESCE(u.display_name,u.username) AS name,u.is_active,t.name AS type,q.number,"
                " q.valid_from,q.valid_until,t.internal FROM qualification_submissions q"
                " JOIN users u ON u.id=q.user_id JOIN qualification_types t ON t.id=q.type_id"
                " WHERE q.status='approved' AND (q.valid_until IS NULL OR q.valid_until>=?)"
                " AND (q.valid_from IS NULL OR q.valid_from<=?) ORDER BY name, t.sort_order, t.name", (today, today)):
            if only_active and not row["is_active"]:
                continue
            person = people.setdefault(row["id"], dict(id=row["id"], name=row["name"], qualifications=[]))
            person["qualifications"].append(dict(type=row["type"], number=row["number"], valid_from=row["valid_from"],
                                                 valid_until=row["valid_until"], internal=bool(row["internal"])))
        pilots = [p for p in people.values()
                  if not wanted or wanted & {q["type"].casefold() for q in p["qualifications"]}]
        return jsonify(pilots=pilots, date=today)

    @app.get("/api/users/<int:user_id>/qualification-audit")
    def qualification_history(user_id):
        admin()
        con = connection()
        private_subject(con, g.user, user_id)
        rows = con.execute(
            "SELECT a.action,a.created_at,a.details_json,COALESCE(u.display_name,u.username) AS actor"
            " FROM qualification_audit a LEFT JOIN users u ON u.id=a.actor_id"
            " WHERE a.subject_id=? ORDER BY a.id DESC LIMIT 100", (user_id,)).fetchall()
        return jsonify(events=[dict(r) for r in rows])
