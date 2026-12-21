"""In-app training questionnaires. Off unless LOGDB_TRAINING=1.

A pass is stored with the attempt count and can grant a qualification immediately, or queue it
for admin approval when the training has needs_approval set. Failed answers are not kept.
People may retry until they pass; after a pass they may retake when the linked qualification
has expired, a queued pass was rejected, or an administrator resets their progress.
Questionnaires are created in Edit mode or imported from a JSON/ZIP file kept outside the
repository — nothing is seeded at startup.
"""
import datetime
import io
import json
import random
import re
import sqlite3
import uuid
import zipfile
from pathlib import Path

from flask import abort, g, jsonify, request, send_file, send_from_directory
from werkzeug.utils import secure_filename

from core import db
from core.db import utc_now
from core import mail
from training import qualifications
from core.config import env_bool

KINDS = ("single", "multi", "ranking")
MAX_IMAGE_BYTES = 2 * 1024 * 1024
MAX_QUESTION_IMAGES = 6
MAX_READING_PICTURES = 40
IMAGE_TYPES = {
    ".png": ("image/png", b"\x89PNG\r\n\x1a\n"),
    ".jpg": ("image/jpeg", b"\xff\xd8\xff"),
    ".jpeg": ("image/jpeg", b"\xff\xd8\xff"),
}


class TrainingError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def enabled():
    return env_bool("TRAINING")


def utc_date():
    return datetime.datetime.now(datetime.timezone.utc).date()


def profiles_enabled():
    from accounts import profiles
    return profiles.enabled()


def require_enabled():
    if not enabled():
        abort(404)


def answer_correct(kind, choices, answer):
    """True when the submitted answer matches the question's key."""
    ordered = sorted(choices, key=lambda c: (c["sort_order"], c["id"]))
    if kind == "single":
        if not isinstance(answer, int):
            return False
        return any(c["id"] == answer and c["correct"] for c in choices)
    if kind == "multi":
        if not isinstance(answer, list) or any(type(x) is not int for x in answer):
            return False
        want = {c["id"] for c in choices if c["correct"]}
        return set(answer) == want
    if kind == "ranking":
        if not isinstance(answer, list) or any(type(x) is not int for x in answer):
            return False
        return answer == [c["id"] for c in ordered]
    return False


def score_answers(questions, choices_by_q, answers):
    earned = total = 0
    for q in questions:
        total += q["points"]
        raw = answers.get(q["id"], answers.get(str(q["id"])))
        if answer_correct(q["kind"], choices_by_q.get(q["id"], []), raw):
            earned += q["points"]
    return earned, total


def load_questions(con, training_id):
    questions = [dict(r) for r in con.execute(
        "SELECT id, prompt, kind, points, sort_order FROM training_questions"
        " WHERE training_id=? ORDER BY sort_order, id", (training_id,))]
    images = {}
    for r in con.execute("SELECT id, question_id FROM training_images WHERE training_id=? AND question_id IS NOT NULL"
                         " ORDER BY sort_order, id", (training_id,)):
        images.setdefault(r["question_id"], []).append(r["id"])
    choices = {}
    for q in questions:
        q["images"] = images.get(q["id"], [])
        choices[q["id"]] = [dict(r) for r in con.execute(
            "SELECT id, label, correct, sort_order FROM training_choices WHERE question_id=? ORDER BY sort_order, id",
            (q["id"],))]
    return questions, choices


def briefer_list(con, training_id):
    return [{"id": r["id"], "name": r["name"]} for r in con.execute(
        "SELECT u.id, COALESCE(u.display_name,u.username) AS name FROM training_briefers b"
        " JOIN users u ON u.id=b.user_id WHERE b.training_id=? AND u.is_active=1 AND u.is_external=0"
        " ORDER BY name, u.username", (training_id,))]


def parse_briefers(con, ask, raw):
    if not ask:
        return []
    if not isinstance(raw, list) or not (1 <= len(raw) <= 20):
        raise TrainingError("Choose who can deliver this briefing.")
    ids = []
    for item in raw:
        if type(item) is not int or isinstance(item, bool) or item <= 0 or item in ids:
            raise TrainingError("Choose who can deliver this briefing.")
        ids.append(item)
    found = {r[0] for r in con.execute(
        "SELECT id FROM users WHERE is_active=1 AND is_external=0 AND id IN ("
        + ",".join("?" * len(ids)) + ")", ids)}
    if found != set(ids):
        raise TrainingError("Choose who can deliver this briefing.")
    return ids


def save_briefers(con, training_id, ids):
    con.execute("DELETE FROM training_briefers WHERE training_id=?", (training_id,))
    con.executemany("INSERT INTO training_briefers(training_id,user_id) VALUES (?,?)",
                    [(training_id, uid) for uid in ids])


def public_questions(questions, choices_by_q, draw=None):
    """Questions for a taker: no keys, choices shuffled (ranking too). With a draw (see new_draw) the questions,
    their order and the answer order are the attempt's, so they stay the same until it is submitted."""
    if draw:
        by_id = {q["id"]: q for q in questions}
        questions = [by_id[i] for i in draw["questions"]]
    out = []
    for q in questions:
        opts = [{"id": c["id"], "label": c["label"]} for c in choices_by_q.get(q["id"], [])]
        if draw:
            order = {cid: i for i, cid in enumerate(draw["choices"][str(q["id"])])}
            opts.sort(key=lambda o: order[o["id"]])
        else:
            random.shuffle(opts)
        out.append({"id": q["id"], "prompt": q["prompt"], "kind": q["kind"], "points": q["points"],
                    "images": q["images"], "choices": opts})
    return out


def new_draw(row, questions, choices_by_q):
    """One attempt: the questions asked (all, or question_count of them drawn at random), in the admin's order or
    shuffled, and a shuffled answer order per question."""
    ids = [q["id"] for q in questions]
    count = row["question_count"]
    if count and count < len(ids):
        keep = set(random.sample(ids, count))
        ids = [i for i in ids if i in keep]
    if row["shuffle_questions"]:
        random.shuffle(ids)
    order = {}
    for qid in ids:
        cids = [c["id"] for c in choices_by_q.get(qid, [])]
        random.shuffle(cids)
        order[str(qid)] = cids
    return {"questions": ids, "choices": order}


def valid_draw(raw, questions, choices_by_q):
    """The stored draw when it still matches the training's questions and answers, else None."""
    try:
        draw = json.loads(raw) if raw else None
        by_id = {q["id"]: q for q in questions}
        if not draw or not draw["questions"] or any(i not in by_id for i in draw["questions"]):
            return None
        for qid in draw["questions"]:
            if sorted(draw["choices"][str(qid)]) != sorted(c["id"] for c in choices_by_q.get(qid, [])):
                return None
        return draw
    except (TypeError, ValueError, KeyError):
        return None


def needed_points(row, asked, questions):
    """Points needed to pass. The pass score is set against all questions; when an attempt asks only some of them,
    it is scaled to the points of those (rounded up). Without a pass score every asked point is needed."""
    asked_total = sum(q["points"] for q in asked)
    if row["pass_score"] is None:
        return asked_total
    all_total = sum(q["points"] for q in questions)
    if asked_total == all_total or not all_total:
        return row["pass_score"]
    return min(asked_total, max(1, -(-row["pass_score"] * asked_total // all_total)))


def parse_answers(body, questions):
    if not isinstance(body, dict) or not isinstance(body.get("answers"), dict):
        raise TrainingError("Send answers as an object keyed by question id.")
    raw = body["answers"]
    answers = {}
    known = {q["id"] for q in questions}
    for key, value in raw.items():
        if not str(key).isdigit() or int(key) not in known:
            raise TrainingError("Unknown question in answers.")
        qid = int(key)
        if isinstance(value, bool) or isinstance(value, float):
            raise TrainingError("Each answer must be a choice id or a list of choice ids.")
        if isinstance(value, int):
            answers[qid] = value
        elif isinstance(value, list):
            if any(type(x) is not int or isinstance(x, bool) or x <= 0 for x in value):
                raise TrainingError("Each answer must be a choice id or a list of choice ids.")
            answers[qid] = value
        else:
            raise TrainingError("Each answer must be a choice id or a list of choice ids.")
    return answers


def clip_text(raw, max_len, label):
    if not isinstance(raw, str):
        raise TrainingError(f"{label} must be text.")
    text = raw.strip()
    if not text or len(text) > max_len:
        raise TrainingError(f"{label} must be 1-{max_len} characters.")
    return text


def optional_int(raw, label, minimum=1):
    if raw in (None, ""):
        return None
    if isinstance(raw, bool) or not isinstance(raw, int) or raw < minimum:
        raise TrainingError(f"{label} must be an integer ≥ {minimum}, or empty.")
    return raw


def parse_question_body(body, index=None):
    """Validate one question dict (edit API or import). Returns prompt, kind, points, choices."""
    where = f"Question {index}: " if index is not None else ""
    if not isinstance(body, dict):
        raise TrainingError(f"{where}each question must be an object.")
    try:
        prompt = clip_text(body.get("prompt"), 2000, "Question")
    except TrainingError as exc:
        raise TrainingError(f"{where}{exc}") from exc
    kind = body.get("kind")
    if kind not in KINDS:
        raise TrainingError(f"{where}kind must be single, multi or ranking.")
    points = body.get("points", 1)
    if type(points) is not int or points < 1 or points > 100:
        raise TrainingError(f"{where}points must be 1-100.")
    raw_choices = body.get("choices")
    if not isinstance(raw_choices, list) or len(raw_choices) < 2 or len(raw_choices) > 20:
        raise TrainingError(f"{where}needs 2-20 choices.")
    choices = []
    for i, item in enumerate(raw_choices):
        if not isinstance(item, dict):
            raise TrainingError(f"{where}each choice needs a label.")
        try:
            label = clip_text(item.get("label"), 400, "Choice")
        except TrainingError as exc:
            raise TrainingError(f"{where}{exc}") from exc
        correct = bool(item.get("correct")) if kind != "ranking" else False
        choices.append((label, correct, i))
    if kind == "single" and sum(c[1] for c in choices) != 1:
        raise TrainingError(f"{where}a single-choice question needs exactly one correct answer.")
    if kind == "multi" and sum(c[1] for c in choices) < 1:
        raise TrainingError(f"{where}a multiple-choice question needs at least one correct answer.")
    image, image_names = body.get("image"), body.get("images")
    if image not in (None, "") and image_names not in (None, []):
        raise TrainingError(f"{where}give either image or images, not both.")
    if image_names in (None, []):
        image_names = [] if image in (None, "") else [image]
    elif not isinstance(image_names, list):
        raise TrainingError(f"{where}images must be a list of file names inside the ZIP.")
    if len(image_names) > MAX_QUESTION_IMAGES:
        raise TrainingError(f"{where}at most {MAX_QUESTION_IMAGES} images per question.")
    return prompt, kind, points, choices, [zip_name(n, where + "image") for n in image_names]


def zip_name(name, label):
    """A file name inside the import ZIP (forward slashes, no absolute path or ..)."""
    if not isinstance(name, str) or not name.strip():
        raise TrainingError(f"{label} must be a file name inside the ZIP.")
    name = name.strip().replace("\\", "/")
    if name.startswith("/") or ".." in Path(name).parts:
        raise TrainingError(f"{label} path is not allowed.")
    return name


MAX_JSON_BYTES = 1 * 1024 * 1024
MAX_READING_BYTES = 20 * 1024 * 1024
MAX_READING_CHARS = 20000


def reading_text(raw):
    """The reading material text: plain text, at most MAX_READING_CHARS characters."""
    if raw is None:
        return ""
    if not isinstance(raw, str):
        raise TrainingError("Reading material must be text.")
    text = raw.strip()
    if len(text) > MAX_READING_CHARS:
        raise TrainingError(f"Reading material must be at most {MAX_READING_CHARS} characters.")
    return text


def reading_html(text, pictures=None):
    """The reading material as HTML, with the welcome message's markup (headings, bold, bullets, links) and the
    training's reading pictures ({file name: picture id}) on lines "![caption](file name)"."""
    from accounts import welcome  # welcome imports this module
    return welcome.render(text, footer=False, pictures={
        name: f"/api/trainings/images/{pid}" for name, pid in (pictures or {}).items()})


PAGE_HEADING = re.compile(r"^## +(\S.*)$")


def reading_pages(text, pictures=None):
    """The reading material as pages, one per "## " heading ([{title, html}]); the text before the first heading
    goes on the first page. A text without such a heading gives [] (shown whole, as reading_html)."""
    pages = []
    intro = []
    for line in text.replace("\r\n", "\n").split("\n"):
        heading = PAGE_HEADING.match(line)
        if heading:
            pages.append({"title": heading[1].replace("**", "").strip(), "lines": intro + [line] if not pages else [line]})
            intro = []
        elif pages:
            pages[-1]["lines"].append(line)
        else:
            intro.append(line)
    return [{"title": page["title"], "html": reading_html("\n".join(page["lines"]), pictures)} for page in pages]


def reading_picture_names(text):
    from accounts import welcome
    return welcome.picture_names(text)


def reading_pictures(con, training_id):
    """The reading pictures of a training, {file name: id}."""
    return {r["name"]: r["id"] for r in con.execute(
        "SELECT id, name FROM training_images WHERE training_id=? AND question_id IS NULL ORDER BY name",
        (training_id,))}


def check_pdf_bytes(name, data):
    if not data or len(data) > MAX_READING_BYTES:
        raise TrainingError(f"The reading PDF must be non-empty and at most 20 MiB ({name}).")
    if not data.startswith(b"%PDF-"):
        raise TrainingError(f"The reading file must be a PDF ({name}).")


def has_reading(row):
    return bool(row["reading"] or row["reading_path"])


def must_read(row, progress):
    """True while the person still has to confirm the reading material before the test. A confirmation counts
    until the next pass, so a retake after an expired or reset pass asks for it again."""
    if not has_reading(row):
        return False
    read_at = progress["read_at"] if progress else None
    return not (read_at and (not progress["passed_at"] or read_at > progress["passed_at"]))


def check_image_bytes(name, data):
    suffix = Path(name).suffix.lower()
    if suffix not in IMAGE_TYPES:
        raise TrainingError(f"Question images must be JPEG or PNG ({name}).")
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise TrainingError(f"Question images must be non-empty and at most 2 MiB ({name}).")
    mime, magic = IMAGE_TYPES[suffix]
    if not data.startswith(magic):
        raise TrainingError(f"Question images must be JPEG or PNG with matching file content ({name}).")
    return mime, suffix


def check_pass_score(pass_score, total_points):
    if pass_score is not None and total_points > 0 and pass_score > total_points:
        raise TrainingError(f"Pass score ({pass_score}) is higher than total points ({total_points}).")


def validity_window(kind, valid_days):
    start = utc_date().isoformat()
    until = (utc_date() + datetime.timedelta(days=valid_days)).isoformat() if valid_days else None
    if kind["requires_expiry"] and until is None:
        raise TrainingError("This training must set validity days because the qualification expires.")
    return start, until


def pass_note(training_name, earned, needed, briefed_by_name=None, when=None):
    """Short label stored on the qualification submission for a training pass."""
    day = (when or utc_now())[:10]
    text = f'Training "{training_name}" passed {earned}/{needed} on {day}'
    if briefed_by_name:
        text += f" · briefed by {briefed_by_name}"
    return text[:300]


def grant_qualification(con, user_id, kind, valid_days, note=None):
    """Insert an approved qualification for a training pass. Returns the submission id or None."""
    if not kind:
        return None
    start, until = validity_window(kind, valid_days)
    con.execute("UPDATE qualification_submissions SET status='withdrawn'"
                " WHERE user_id=? AND type_id=? AND status='pending'", (user_id, kind["id"]))
    con.execute("UPDATE qualification_submissions SET status='superseded'"
                " WHERE user_id=? AND type_id=? AND status='approved'", (user_id, kind["id"]))
    now = utc_now()
    sid = con.execute(
        "INSERT INTO qualification_submissions(user_id,type_id,valid_from,valid_until,status,submitted_by,"
        " submitted_at,reviewed_by,reviewed_at,note) VALUES (?,?,?,?,'approved',?,?,?,?,?)",
        (user_id, kind["id"], start, until, user_id, now, user_id, now, note)).lastrowid
    qualifications.audit(con, user_id, user_id, "training-passed",
                         dict(id=sid, category=kind["name"], valid_from=start, valid_until=until, note=note))
    return sid


def queue_qualification(con, user_id, kind, valid_days, note):
    """Insert a pending qualification for a training pass that needs approval."""
    if not kind:
        raise TrainingError("A pass that needs approval must link to a qualification.")
    start, until = validity_window(kind, valid_days)
    con.execute("UPDATE qualification_submissions SET status='withdrawn'"
                " WHERE user_id=? AND type_id=? AND status='pending'", (user_id, kind["id"]))
    now = utc_now()
    sid = con.execute(
        "INSERT INTO qualification_submissions(user_id,type_id,valid_from,valid_until,status,submitted_by,"
        " submitted_at,note) VALUES (?,?,?,?,'pending',?,?,?)",
        (user_id, kind["id"], start, until, user_id, now, note[:300] if note else None)).lastrowid
    qualifications.audit(con, user_id, user_id, "training-pass-queued",
                         dict(id=sid, category=kind["name"], valid_from=start, valid_until=until, note=note))
    return sid


def clear_progress_for_submission(con, submission_id):
    """Clear a queued training pass so the person can retake after reject or withdraw. An extension that waited for
    this pass (retake) is withdrawn with it."""
    if not submission_id:
        return
    con.execute("UPDATE training_extensions SET status='withdrawn', decided_at=? WHERE status='retake' AND"
                " EXISTS (SELECT 1 FROM training_progress p WHERE p.submission_id=? AND p.user_id=training_extensions.user_id"
                " AND p.training_id=training_extensions.training_id)", (utc_now(), submission_id))
    con.execute(
        "UPDATE training_progress SET passed_at=NULL, answers_json=NULL, submission_id=NULL, briefed_by=NULL,"
        " access_answer=NULL WHERE submission_id=?", (submission_id,))


def withdraw_open_extensions(con, submission_id, actor_id):
    """The qualification of a training pass was revoked: withdraw the extension requests that still wait on that
    pass. The pass itself needs no change: it no longer counts, so the person can take the training again."""
    con.execute("UPDATE training_extensions SET status='withdrawn', decided_by=?, decided_at=?"
                " WHERE status IN ('pending','retake') AND EXISTS (SELECT 1 FROM training_progress p"
                " WHERE p.submission_id=? AND p.user_id=training_extensions.user_id"
                " AND p.training_id=training_extensions.training_id)", (actor_id, utc_now(), submission_id))


def submission_status(con, progress):
    if not progress or not progress["submission_id"]:
        return None
    row = con.execute("SELECT status, valid_until FROM qualification_submissions WHERE id=?",
                      (progress["submission_id"],)).fetchone()
    return dict(row) if row else None


def pass_is_current(con, user_id, training_row, progress):
    """True when the person still holds a valid approved pass (blocks retake)."""
    if not progress or not progress["passed_at"]:
        return False
    today = utc_date().isoformat()
    sub = submission_status(con, progress)
    if progress["submission_id"]:
        if sub is None or sub["status"] != "approved":
            return False
        if sub["valid_until"] and sub["valid_until"] < today:
            return False
        return True
    if training_row["type_id"]:
        current = con.execute(
            "SELECT 1 FROM qualification_submissions WHERE user_id=? AND type_id=? AND status='approved'"
            " AND (valid_until IS NULL OR valid_until>=?)",
            (user_id, training_row["type_id"], today)).fetchone()
        return current is not None
    return True


def pass_awaiting_approval(con, progress):
    """True when a pass is waiting in the qualification approval queue."""
    if not progress or not progress["passed_at"]:
        return False
    sub = submission_status(con, progress)
    return bool(sub and sub["status"] == "pending")


ADDRESS = re.compile(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+")
PLACEHOLDERS = ("{name}", "{email}", "{username}", "{number}", "{department}", "{role}", "{supervisor}", "{end_date}",
                "{training}", "{date}", "{valid_until}", "{briefed_by}", "{request}", "{note}")
EXTENSION_MODES = ("off", "direct", "approval", "retake")


def addresses_field(raw):
    """Several addresses separated by commas, semicolons or spaces, as one "a, b" text; checked."""
    if not isinstance(raw, str):
        raise TrainingError("The access mail fields must be text.")
    addresses = [a for a in re.split(r"[,;\s]+", raw) if a]
    bad = [a for a in addresses if not ADDRESS.fullmatch(a)]
    if bad:
        raise TrainingError(f"Not an email address: {bad[0][:80]}")
    return ", ".join(addresses)


def access_fields(body):
    """The access request mail settings of a training: (to, text, question, cc, cc_to, extension). Several addresses
    are separated by commas or semicolons; without a To address the mail is off. cc is a copy to the person, cc_to
    fixed addresses in copy (e.g. a secretary, while To is a mailbox a mail flow reads). extension: whether people
    with a current pass may ask for access until a later expected end date (off, direct, approval or retake)."""
    text, question = body.get("access_mail_text") or "", body.get("access_question") or ""
    if not all(isinstance(v, str) for v in (text, question)):
        raise TrainingError("The access mail fields must be text.")
    to = addresses_field(body.get("access_mail_to") or "")
    cc_to = addresses_field(body.get("access_mail_cc_to") or "")
    text, question = text.strip(), " ".join(question.split())
    if len(to) > 300 or len(cc_to) > 300 or len(text) > 5000 or len(question) > 200:
        raise TrainingError("The access mail has at most 300 characters of addresses (To and Cc each), 5000 of text "
                            "and 200 of question.")
    if to and not text:
        raise TrainingError("Type the access mail, or remove its address.")
    role_blocks(text)
    if cc_to and not to:
        raise TrainingError("Add a To address for the access mail, or remove its Cc.")
    if type(body.get("access_mail_cc", False)) is not bool:
        raise TrainingError("Copy to the person must be true or false.")
    extension = body.get("access_extension") or "off"
    if extension not in EXTENSION_MODES:
        raise TrainingError("Extension requests must be off, direct, approval or retake.")
    if extension != "off" and not to:
        raise TrainingError("Extension requests need the access mail: add its To address.")
    return to, text, question, int(body.get("access_mail_cc", False)), cc_to, extension


def access_question(row):
    """The Yes/No question asked at submit, when the training sends an access mail and asks one first."""
    return row["access_question"] if row["access_mail_to"] and row["access_question"] and mail.enabled() else None


def parse_access_answer(row, body):
    if not access_question(row):
        return None
    answer = body.get("access_answer")
    if answer not in ("yes", "no"):
        raise TrainingError("Answer the question: " + row["access_question"])
    return answer


CONDITION = re.compile(r"^[ \t]*\{(if role:[^}\n]*|elif role:[^}\n]*|else|end)\}[ \t]*$", re.M | re.I)


def role_blocks(text, what="the access mail"):
    """The text split on its role conditions, one line each: {if role: A, B}, {elif role: C}, {else}, {end} (not
    nested). Gives [(roles or None for else, part) ...] per condition chain between plain text; TrainingError when
    the conditions do not pair up."""
    out, chain, pos = [], None, 0
    for m in CONDITION.finditer(text):
        word = m[1].split()[0].lower()
        part = text[pos:m.start()]
        if chain is None:
            if word != "if":
                raise TrainingError(f"{{{m[1].strip()}}} in {what} has no {{if role: ...}} before it.")
            out.append(part)
        elif word == "if":
            raise TrainingError(f"Close each {{if role: ...}} in {what} with {{end}} before the next one.")
        else:
            chain[-1][1] = part
        if word in ("if", "elif"):
            roles = {r.strip().lower() for r in m[1].split(":", 1)[1].split(",") if r.strip()}
            if not roles:
                raise TrainingError("Name one or more roles in {if role: ...}, e.g. {if role: PhD Student, Staff}.")
            chain = (chain or []) + [[roles, ""]]
        elif word == "else":
            chain.append([None, ""])
        else:
            out.append(chain)
            chain = None
        pos = m.end() + (1 if text[m.end():m.end() + 1] == "\n" else 0)
    if chain is not None:
        raise TrainingError(f"Close each {{if role: ...}} in {what} with {{end}}.")
    out.append(text[pos:])
    return out


def fill_access(text, values):
    """The mail text for one person: the part of each role condition that matches their profile role, then tags."""
    role = values["{role}"].strip().lower()
    parts = []
    for block in role_blocks(text):
        if isinstance(block, str):
            parts.append(block)
        else:
            parts.append(next((part for roles, part in block if roles is None or role in roles), ""))
    text = "".join(parts)
    for key in PLACEHOLDERS:
        text = text.replace(key, values[key])
    return text


def person_details(con, user_id):
    """Name, email, username and the person profile (when profiles are on) for the access mail; "-" when unknown."""
    from accounts import profiles
    person = con.execute("SELECT COALESCE(display_name, username) AS name, username, email FROM users WHERE id=?",
                         (user_id,)).fetchone()
    if person is None:
        return None
    out = {"name": person["name"], "username": person["username"] or "-", "email": person["email"] or "",
           "number": "-", "department": "-", "role": "-", "supervisor": "-", "supervisor_email": "-",
           "end_date": "-"}
    profile = con.execute(
        "SELECT p.number, p.end_date, p.indefinite, COALESCE(d.name, p.department_text) AS department, r.name AS role"
        " FROM user_profiles p LEFT JOIN profile_departments d ON d.id=p.department_id"
        " LEFT JOIN profile_roles r ON r.id=p.role_id WHERE p.user_id=?", (user_id,)).fetchone()
    if profiles.enabled() and profile is not None:
        rows = con.execute("SELECT COALESCE(u.display_name, u.username, s.external_name), u.email FROM user_supervisors s"
                           " LEFT JOIN users u ON u.id=s.supervisor_id WHERE s.user_id=? ORDER BY s.id",
                           (user_id,)).fetchall()
        supervisors = [r[0] for r in rows]
        out["supervisor_email"] = ", ".join(r[1] for r in rows if r[1]) or "-"
        out.update(number=profile["number"] or "-", department=profile["department"] or "-",
                   role=profile["role"] or "-", supervisor=", ".join(n for n in supervisors if n) or "-",
                   end_date="indefinite" if profile["indefinite"] else profile["end_date"] or "-")
    return out


def access_details(person, row, day, valid_until, briefed_by, reference, extension=None):
    """A fixed block at the end of the access mail, one "Key: value" per line, so a mail flow (e.g. Power Automate)
    can copy the request into a list; the reference is the same for a repeated mail of one pass. Type and Note come
    first, so a note cannot hide a later label from a flow that reads the text after the last "Label:"."""
    lines = ["Request details:", f"Type: {'extension' if extension else 'new'}",
             f"Note: {(extension or {}).get('note') or '-'}", f"Person: {person['name']}",
             f"Email: {person['email'] or '-'}",
             f"Username: {person['username']}", f"Number: {person['number']}", f"Department: {person['department']}",
             f"Role: {person['role']}", f"Supervisor: {person['supervisor']}",
             f"Supervisor email: {person['supervisor_email']}", f"Until: {person['end_date']}",
             f"Previous until: {(extension or {}).get('previous_end') or '-'}", f"Training: {row['name']}", f"Passed: {day}", f"Valid until: {valid_until}", f"Briefed by: {briefed_by}",
             f"Reference: {reference}"]
    return "\n".join(" ".join(line.split()) for line in lines)


def access_mail(con, user_id, row, when=None, briefed_by=None, test=False, extension=None):
    """(subject, body, person email) of the training's access request for `user_id`, or None without that person.
    A test mail has the same subject and body, only its reference ends in -test. With `extension` (end_date,
    previous_end, note and id of a training_extensions row) it asks for access until that later end date."""
    person = person_details(con, user_id)
    if person is None:
        return None
    if extension:
        person["end_date"] = extension["end_date"]
    email = person["email"]
    day = (when or utc_now())[:10]
    valid_until = ((datetime.date.fromisoformat(day) + datetime.timedelta(days=row["valid_days"])).isoformat()
                   if row["valid_days"] else "-")
    briefed_by = briefed_by or "-"
    values = {"{name}": person["name"], "{email}": email or "(no email address)", "{username}": person["username"],
              "{number}": person["number"], "{department}": person["department"], "{role}": person["role"],
              "{supervisor}": person["supervisor"], "{end_date}": person["end_date"], "{training}": row["name"],
              "{date}": day, "{valid_until}": valid_until, "{briefed_by}": briefed_by,
              "{request}": "extension" if extension else "new", "{note}": (extension or {}).get("note") or "-"}
    reference = (f"T{row['id']}-U{user_id}-{day}" + (f"-E{extension['id']}" if extension and extension.get("id") else "")
                 + ("-test" if test else ""))
    subject = (f"Access request: {person['name']}, extension of {row['name']} until {extension['end_date']}" if extension
               else f"Access request: {person['name']} passed {row['name']}")
    return (subject, fill_access(row["access_mail_text"], values) + "\n\n" + access_details(
                person, row, day, valid_until, briefed_by, reference, extension), email)


def queue_access_mail(con, user_id, row, answer, when=None, briefed_by=None, extension=None):
    """Queue the training's access request for a granted pass: always without a question, else only after "No".
    An extension request is always sent (the person already has access)."""
    if not row["access_mail_to"] or (row["access_question"] and answer != "no" and not extension):
        return False
    built = access_mail(con, user_id, row, when, briefed_by, extension=extension)
    if built is None:
        return False
    subject, body, email = built
    cc = [a for a in (row["access_mail_cc_to"], email if row["access_mail_cc"] else "") if a]
    return mail.queue_access(con, row["access_mail_to"], subject, body, cc_addr=", ".join(cc) or None,
                             reply_to=email or None)


def send_extension(con, ext, row, decided_by=None, when=None, briefed_by=None):
    """Grant an access extension: save the new expected end date in the profile and queue the access mail.
    `when` is the pass the mail names (the current pass, or the new one of a retake)."""
    from accounts import profiles
    profiles.extend_end_date(con, ext["user_id"], ext["end_date"])
    con.execute("UPDATE training_extensions SET status='sent', decided_by=?, decided_at=? WHERE id=?",
                (decided_by, utc_now(), ext["id"]))
    if when is None:
        progress = con.execute(
            "SELECT p.passed_at, COALESCE(u.display_name, u.username) AS briefer FROM training_progress p"
            " LEFT JOIN users u ON u.id=p.briefed_by WHERE p.user_id=? AND p.training_id=?",
            (ext["user_id"], ext["training_id"])).fetchone()
        when, briefed_by = (progress["passed_at"], progress["briefer"]) if progress else (None, None)
    return queue_access_mail(con, ext["user_id"], row, None, when, briefed_by, extension=dict(ext))


def waiting_retake(con, user_id, training_id):
    """The extension request that waits for this person's new pass of the training (retake), or None."""
    return con.execute("SELECT * FROM training_extensions WHERE user_id=? AND training_id=? AND status='retake'"
                       " ORDER BY id DESC LIMIT 1", (user_id, training_id)).fetchone()


def extension_offer(con, user_id, row, current, awaiting):
    """What the training page needs for Request extension, or None when the person cannot ask: the training offers
    extensions, sends an access mail (email and person profiles on), the person holds a current pass and has a dated
    profile. Gives the mode, the expected end date, the latest date the role allows and an open request."""
    from accounts import profiles
    if (row["access_extension"] == "off" or not row["access_mail_to"] or not mail.enabled() or not profiles.enabled()
            or not current or awaiting):
        return None
    dates = profiles.extension_dates(con, user_id)
    if dates is None:
        return None
    open_request = con.execute(
        "SELECT id, status, end_date, note, created_at FROM training_extensions WHERE user_id=? AND training_id=?"
        " AND status IN ('pending','retake') ORDER BY id DESC LIMIT 1", (user_id, row["id"])).fetchone()
    return {"mode": row["access_extension"], "end_date": dates[0], "latest": dates[1], "today": utc_date().isoformat(),
            "open": dict(open_request) if open_request else None}


def extendable(con, user_id):
    """[(id, name)] of the active trainings where this person can ask for an access extension now (reminders)."""
    out = []
    for row in con.execute("SELECT * FROM trainings WHERE active=1 AND access_extension!='off' AND access_mail_to!=''"
                           " ORDER BY sort_order, name").fetchall():
        progress = con.execute("SELECT * FROM training_progress WHERE user_id=? AND training_id=?",
                               (user_id, row["id"])).fetchone()
        current = pass_is_current(con, user_id, row, progress)
        if extension_offer(con, user_id, row, current, pass_awaiting_approval(con, progress)):
            out.append((row["id"], row["name"]))
    return out


def queue_access_after_approval(con, submission_id):
    """An administrator approved a queued training pass: send its access request now (an extension when the pass
    was a retake for one)."""
    progress = con.execute(
        "SELECT p.user_id, p.training_id, p.access_answer, COALESCE(u.display_name, u.username) AS briefer"
        " FROM training_progress p LEFT JOIN users u ON u.id=p.briefed_by WHERE p.submission_id=?",
        (submission_id,)).fetchone()
    if progress is None:
        return False
    row = con.execute("SELECT * FROM trainings WHERE id=?", (progress["training_id"],)).fetchone()
    if not row:
        return False
    retake = waiting_retake(con, progress["user_id"], progress["training_id"])
    if retake:
        return send_extension(con, retake, row, when=utc_now(), briefed_by=progress["briefer"])
    return queue_access_mail(con, progress["user_id"], row, progress["access_answer"], briefed_by=progress["briefer"])


def register(app, connection, root, require_session):
    app.config["TRAINING_IMAGE_DIR"] = Path(root) / "training-images"

    def con():
        return connection()

    def admin():
        require_session()
        require_enabled()
        if not g.user["is_admin"]:
            raise TrainingError("Administrator access required.", 403)

    def signed_in():
        require_session()
        require_enabled()

    def image_dir():
        folder = Path(app.config["TRAINING_IMAGE_DIR"])
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        return folder

    def training_row(cid, training_id, active_only=False):
        sql = "SELECT * FROM trainings WHERE id=?"
        params = [training_id]
        if active_only:
            sql += " AND active=1"
        row = cid.execute(sql, params).fetchone()
        if row is None:
            raise TrainingError("No such training.", 404)
        return row

    def linkable_types(cid):
        return [{"id": r["id"], "name": r["name"], "grp": r["grp"], "requires_expiry": bool(r["requires_expiry"])}
                for r in cid.execute(
                    "SELECT id, name, grp, requires_expiry FROM qualification_types"
                    " WHERE active=1 AND requires_evidence=0 ORDER BY sort_order, name")]

    def resolve_type(cid, type_id, valid_days):
        if not type_id:
            return None
        kind = cid.execute(
            "SELECT id, name, requires_expiry, requires_evidence, active FROM qualification_types WHERE id=?",
            (type_id,)).fetchone()
        if kind is None:
            raise TrainingError("No such qualification type.", 404)
        if kind["requires_evidence"]:
            raise TrainingError("Trainings cannot link to a type that requires evidence.")
        if kind["requires_expiry"] and valid_days is None:
            raise TrainingError("This qualification expires, so set validity days.")
        return kind

    def payload_list(cid, user):
        mine = {r["training_id"]: dict(r) for r in cid.execute(
            "SELECT training_id, attempts, passed_at, submission_id FROM training_progress WHERE user_id=?",
            (user["id"],))}
        items = []
        for row in cid.execute("SELECT t.*, qt.name AS type_name FROM trainings t"
                               " LEFT JOIN qualification_types qt ON qt.id=t.type_id ORDER BY t.sort_order, t.name"):
            if not row["active"] and not user["is_admin"]:
                continue
            progress = mine.get(row["id"]) or {}
            prog = progress or None
            current = pass_is_current(cid, user["id"], row, prog)
            awaiting = pass_awaiting_approval(cid, prog)
            items.append({
                "id": row["id"], "name": row["name"], "description": row["description"],
                "type_id": row["type_id"], "type_name": row["type_name"],
                "pass_score": row["pass_score"], "valid_days": row["valid_days"],
                "ask_briefed_by": bool(row["ask_briefed_by"]),
                "needs_approval": bool(row["needs_approval"]),
                "shuffle_questions": bool(row["shuffle_questions"]), "question_count": row["question_count"],
                "active": bool(row["active"]),
                "passed_at": progress.get("passed_at") if current else None,
                "awaiting_approval": awaiting,
                "expired_pass": bool(progress.get("passed_at") and not current and not awaiting),
                "attempts": progress.get("attempts") or 0,
            })
        return items

    def delete_training_images(cid, training_id):
        for r in cid.execute("SELECT path FROM training_images WHERE training_id=?", (training_id,)):
            (image_dir() / r["path"]).unlink(missing_ok=True)
        reading = cid.execute("SELECT reading_path FROM trainings WHERE id=?", (training_id,)).fetchone()
        if reading and reading["reading_path"]:
            (image_dir() / reading["reading_path"]).unlink(missing_ok=True)

    def store_image(cid, training_id, question_id, name, data, order, written):
        """Write one picture file and its training_images row; the file is appended to written so a failed write can
        remove it."""
        mime, suffix = check_image_bytes(name, data)
        stored = uuid.uuid4().hex + suffix
        (image_dir() / stored).write_bytes(data)
        written.append(stored)
        return cid.execute("INSERT INTO training_images(training_id,question_id,name,path,mime,sort_order)"
                           " VALUES (?,?,?,?,?,?)", (training_id, question_id, name, stored, mime, order)).lastrowid

    def insert_questions(cid, training_id, parsed_questions, image_blobs, written):
        """Insert questions; new image files are appended to written so a failed import can remove them."""
        for i, (prompt, kind, points, choices, image_names) in enumerate(parsed_questions):
            qid = cid.execute(
                "INSERT INTO training_questions(training_id,prompt,kind,points,sort_order) VALUES (?,?,?,?,?)",
                (training_id, prompt, kind, points, i)).lastrowid
            for order, image_name in enumerate(image_names):
                store_image(cid, training_id, qid, image_name, image_blobs[image_name], order, written)
            cid.executemany(
                "INSERT INTO training_choices(question_id,label,correct,sort_order) VALUES (?,?,?,?)",
                [(qid, label, int(correct), order) for label, correct, order in choices])

    def read_zip_json(zf):
        names = [n for n in zf.namelist() if not n.endswith("/") and not Path(n).name.startswith(".")]
        json_names = [n for n in names if n.lower().endswith(".json")]
        if len(json_names) != 1:
            raise TrainingError("A ZIP must contain exactly one JSON questionnaire file.")
        info = zf.getinfo(json_names[0])
        if info.file_size > MAX_JSON_BYTES:
            raise TrainingError("The questionnaire JSON must be at most 1 MiB.")
        try:
            data = json.loads(zf.read(json_names[0]).decode("utf-8"))
        except UnicodeDecodeError as exc:
            raise TrainingError("The questionnaire JSON must be UTF-8.") from exc
        except json.JSONDecodeError as exc:
            raise TrainingError("The questionnaire JSON is not valid.") from exc
        return data, names, json_names[0]

    def read_import_payload():
        uploaded = request.files.get("file")
        if uploaded is None or not uploaded.filename:
            raise TrainingError("Choose a JSON or ZIP file.")
        filename = secure_filename(uploaded.filename)[:160] or "training.json"
        raw = uploaded.read()
        if not raw:
            raise TrainingError("The import file is empty.")
        images = {}
        suffix = Path(filename).suffix.lower()
        if suffix == ".zip" or raw[:2] == b"PK":
            try:
                with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                    data, names, json_name = read_zip_json(zf)
                # Image bytes are filled after parse_import knows which names are referenced.
                return data, {"_raw": raw, "_names": names, "_json_name": json_name}
            except zipfile.BadZipFile as exc:
                raise TrainingError("The ZIP file is not valid.") from exc
        if len(raw) > MAX_JSON_BYTES:
            raise TrainingError("The questionnaire JSON must be at most 1 MiB.")
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise TrainingError("The import file must be UTF-8 JSON or a ZIP containing one JSON file.") from exc
        return data, images

    def load_referenced_images(images, needed):
        """Read only referenced image entries; check ZipInfo.file_size before loading."""
        if "_raw" not in images:
            return images
        raw = images["_raw"]
        names = images["_names"]
        json_name = images["_json_name"]
        out = {}
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            by_rel = {n.replace("\\", "/"): n for n in names if n != json_name}
            by_base = {}
            for rel, original in by_rel.items():
                by_base.setdefault(Path(rel).name, original)
            for wanted in needed:
                original = by_rel.get(wanted) or by_base.get(Path(wanted).name)
                if original is None:
                    continue
                info = zf.getinfo(original)
                if info.file_size > MAX_IMAGE_BYTES:
                    raise TrainingError(f"Question images must be non-empty and at most 2 MiB ({wanted}).")
                if info.file_size <= 0:
                    raise TrainingError(f"Question images must be non-empty and at most 2 MiB ({wanted}).")
                entry = zf.read(original)
                rel = original.replace("\\", "/")
                out[rel] = entry
                out[Path(rel).name] = entry
                out[wanted] = entry
        return out

    def load_reading_file(images, wanted):
        """The reading PDF named in the JSON, from the ZIP (size checked before reading)."""
        if "_raw" not in images:
            raise TrainingError("A reading file needs a ZIP with the JSON and that PDF.")
        with zipfile.ZipFile(io.BytesIO(images["_raw"])) as zf:
            names = {n.replace("\\", "/"): n for n in images["_names"] if n != images["_json_name"]}
            original = names.get(wanted) or next((n for rel, n in names.items() if Path(rel).name == Path(wanted).name), None)
            if original is None:
                raise TrainingError(f"Missing reading file: {wanted}.")
            if zf.getinfo(original).file_size > MAX_READING_BYTES:
                raise TrainingError(f"The reading PDF must be non-empty and at most 20 MiB ({wanted}).")
            data = zf.read(original)
        check_pdf_bytes(wanted, data)
        return data

    def parse_import(cid, data, images, type_id):
        if not isinstance(data, dict):
            raise TrainingError("The questionnaire JSON must be an object.")
        unknown = set(data) - {"name", "description", "pass_score", "valid_days", "ask_briefed_by",
                               "needs_approval", "questions", "sort_order", "qualification", "reading", "reading_file"}
        if "qualification" in data:
            raise TrainingError("Do not put a qualification name in the file; pick an existing type when importing.")
        if unknown:
            raise TrainingError("Unknown fields: " + ", ".join(sorted(unknown)) + ".")
        name = clip_text(data.get("name"), 80, "Name")
        description = (data.get("description") or "").strip()
        if len(description) > 2000:
            raise TrainingError("Description must be at most 2000 characters.")
        reading = reading_text(data.get("reading"))
        reading_file = data.get("reading_file")
        if reading_file is not None and (not isinstance(reading_file, str) or not reading_file.strip()
                                         or not reading_file.lower().endswith(".pdf")):
            raise TrainingError("reading_file must be the name of a PDF in the ZIP.")
        pass_score = optional_int(data.get("pass_score"), "Pass score")
        valid_days = optional_int(data.get("valid_days"), "Validity days")
        if "ask_briefed_by" in data and type(data.get("ask_briefed_by")) is not bool:
            raise TrainingError("Ask who briefed must be true or false.")
        ask_briefed_by = bool(data.get("ask_briefed_by", False))
        if "needs_approval" in data and type(data.get("needs_approval")) is not bool:
            raise TrainingError("A pass needs approval must be true or false.")
        needs_approval = bool(data.get("needs_approval", False))
        if needs_approval and not type_id:
            raise TrainingError("A pass that needs approval must link to a qualification.")
        resolve_type(cid, type_id, valid_days)
        raw_questions = data.get("questions")
        if not isinstance(raw_questions, list):
            raise TrainingError("Questions must be a list.")
        if len(raw_questions) > 200:
            raise TrainingError("A training can have at most 200 questions.")
        parsed = []
        needed_images = set()
        for i, item in enumerate(raw_questions, start=1):
            prompt, kind, points, choices, image_names = parse_question_body(item, index=i)
            needed_images.update(image_names)
            parsed.append((prompt, kind, points, choices, image_names))
        pictures = list(dict.fromkeys(zip_name(n, "Reading picture") for n in reading_picture_names(reading)))
        if len(pictures) > MAX_READING_PICTURES:
            raise TrainingError(f"The reading material can show at most {MAX_READING_PICTURES} pictures.")
        needed_images.update(pictures)
        check_pass_score(pass_score, sum(p[2] for p in parsed))
        reading_blob = load_reading_file(images, reading_file.strip()) if reading_file else None
        images = load_referenced_images(images, needed_images)
        missing = sorted(n for n in needed_images if n not in images and Path(n).name not in images)
        if missing:
            raise TrainingError("Missing image file(s): " + ", ".join(missing) + ".")
        for name_key in needed_images:
            blob = images.get(name_key) or images.get(Path(name_key).name)
            check_image_bytes(name_key, blob)
        existing = cid.execute("SELECT id FROM trainings WHERE name=?", (name,)).fetchone()
        return {
            "name": name, "description": description, "pass_score": pass_score, "valid_days": valid_days,
            "ask_briefed_by": ask_briefed_by, "needs_approval": needs_approval, "type_id": type_id,
            "questions": parsed, "existing_id": existing["id"] if existing else None,
            "question_count": len(parsed),
            "image_count": len(needed_images),
            "images": images,
            "reading": reading,
            "reading_pictures": pictures,
            "reading_name": Path(reading_file.strip()).name[:160] if reading_file else None,
            "reading_blob": reading_blob,
        }

    @app.get("/training")
    def training_page():
        require_enabled()
        return send_from_directory(Path(__file__).parent.parent / "static", "training.html")

    @app.get("/api/trainings")
    def list_trainings():
        signed_in()
        cid = con()
        out = {"trainings": payload_list(cid, g.user)}
        if g.user["is_admin"]:
            out["types"] = linkable_types(cid)
        return jsonify(out)

    @app.get("/api/trainings/<int:training_id>")
    def get_training(training_id):
        signed_in()
        cid = con()
        row = training_row(cid, training_id, active_only=not g.user["is_admin"])
        questions, choices = load_questions(cid, training_id)
        progress = cid.execute("SELECT attempts, passed_at, briefed_by, submission_id, answers_json, read_at"
                               " FROM training_progress WHERE user_id=? AND training_id=?",
                               (g.user["id"], training_id)).fetchone()
        current = pass_is_current(cid, g.user["id"], row, progress)
        awaiting = pass_awaiting_approval(cid, progress)
        # a retake for an access extension: the test opens again while the current pass stays
        retake = bool(current and row["access_extension"] == "retake" and waiting_retake(cid, g.user["id"], training_id))
        briefer = None
        if progress and progress["briefed_by"] and (current or awaiting):
            briefer = cid.execute("SELECT COALESCE(display_name, username) AS name FROM users WHERE id=?",
                                  (progress["briefed_by"],)).fetchone()
        pass_score_text = None
        if (awaiting or current) and progress and progress["answers_json"]:  # the score of the person's own pass
            try:
                stored = json.loads(progress["answers_json"])
                # only the questions this pass answered; after the questions were replaced (replace-import) none
                # of them are left, and the pass shows no score instead of 0
                asked = [q for q in questions if str(q["id"]) in stored]
                if asked:
                    earned, total = score_answers(asked, choices, stored)
                    needed = needed_points(row, asked, questions)
                    pass_score_text = f"{earned}/{needed}"
            except (TypeError, ValueError, json.JSONDecodeError):
                pass_score_text = None
        pictures = reading_pictures(cid, training_id)
        out = {
            "id": row["id"], "name": row["name"], "description": row["description"],
            "type_id": row["type_id"], "pass_score": row["pass_score"], "valid_days": row["valid_days"],
            "ask_briefed_by": bool(row["ask_briefed_by"]),
            "needs_approval": bool(row["needs_approval"]),
            "shuffle_questions": bool(row["shuffle_questions"]), "question_count": row["question_count"],
            "active": bool(row["active"]),
            "passed_at": progress["passed_at"] if progress and current else None,
            "submitted_at": progress["passed_at"] if progress and awaiting else None,
            "awaiting_approval": awaiting,
            "pass_score_text": pass_score_text,
            "expired_pass": bool(progress and progress["passed_at"] and not current and not awaiting),
            # until when the qualification of a current pass is valid (None: no qualification or no end date)
            "valid_until": (cid.execute("SELECT valid_until FROM qualification_submissions WHERE id=?",
                                        (progress["submission_id"],)).fetchone() or {"valid_until": None})["valid_until"]
                           if progress and progress["submission_id"] and current else None,
            "attempts": progress["attempts"] if progress else 0,
            "briefed_by": progress["briefed_by"] if progress and (current or awaiting) else None,
            "briefed_by_name": briefer["name"] if briefer else None,
            "briefers": briefer_list(cid, training_id),
            "total_points": sum(q["points"] for q in questions),
            "reading": row["reading"] or "",
            "reading_html": reading_html(row["reading"] or "", pictures),
            "reading_pages": reading_pages(row["reading"] or "", pictures),
            "reading_file": bool(row["reading_path"]),
            "reading_name": row["reading_name"],
            "must_read": must_read(row, progress) and (not current or retake) and not awaiting,
            "type_name": cid.execute("SELECT name FROM qualification_types WHERE id=?",
                                     (row["type_id"],)).fetchone()["name"] if row["type_id"] else None,
            "access_question": None if retake else access_question(row),
            "extension": extension_offer(cid, g.user["id"], row, current, awaiting),
            "extension_retake": retake,
        }
        practising = (out["passed_at"] or awaiting) and request.args.get("practice") == "1" and questions and not retake
        if g.user["is_admin"]:
            out.update(access_mail_to=row["access_mail_to"], access_mail_text=row["access_mail_text"],
                       access_question_text=row["access_question"], access_mail_cc=bool(row["access_mail_cc"]),
                       access_mail_cc_to=row["access_mail_cc_to"], access_extension=row["access_extension"],
                       mail_enabled=mail.enabled(), profiles_enabled=profiles_enabled(),
                       pictures=[{"id": pid, "name": name} for name, pid in pictures.items()])
        # the test as this person takes it: their draw, shuffled, without the answers (administrators too)
        test = []
        if practising:
            # practice after a pass: a fresh draw each time, not stored; the result changes nothing
            draw = new_draw(row, questions, choices)
            test, out["practice"] = public_questions(questions, choices, draw), True
        elif questions and (retake or not (out["passed_at"] or awaiting)):
            draw = current_draw(cid, training_id, row, questions, choices)
            test = public_questions(questions, choices, draw)
        if test:
            asked = [q for q in questions if q["id"] in set(draw["questions"])]
            out["needed"], out["asked_points"] = needed_points(row, asked, questions), sum(q["points"] for q in asked)
        if g.user["is_admin"]:
            # questions: the editor's list, in order and with the answers; test_questions: their own test (Training tab)
            out["test_questions"] = test
            out["questions"] = [{
                "id": q["id"], "prompt": q["prompt"], "kind": q["kind"], "points": q["points"],
                "images": q["images"],
                "choices": [{"id": c["id"], "label": c["label"], "correct": bool(c["correct"]),
                             "sort_order": c["sort_order"]} for c in choices.get(q["id"], [])],
            } for q in questions]
        else:
            out["questions"] = test
        return jsonify(out)

    def current_draw(cid, training_id, row, questions, choices):
        """This person's attempt (kept in training_progress.draw_json); a new one when none matches."""
        stored = cid.execute("SELECT draw_json FROM training_progress WHERE user_id=? AND training_id=?",
                             (g.user["id"], training_id)).fetchone()
        draw = valid_draw(stored["draw_json"] if stored else None, questions, choices)
        if draw is None:
            draw = new_draw(row, questions, choices)
            with db.write_lock, cid:
                cid.execute("BEGIN IMMEDIATE")
                cid.execute("INSERT INTO training_progress(user_id,training_id,attempts,draw_json) VALUES (?,?,0,?)"
                            " ON CONFLICT(user_id,training_id) DO UPDATE SET draw_json=excluded.draw_json",
                            (g.user["id"], training_id, json.dumps(draw)))
        return draw

    @app.get("/api/trainings/images/<int:image_id>")
    def training_image(image_id):
        """A picture of a question or of the reading material, for signed-in people (an inactive training's only
        for administrators, as its reading PDF)."""
        signed_in()
        cid = con()
        row = cid.execute("SELECT training_id, path, mime FROM training_images WHERE id=?", (image_id,)).fetchone()
        if not row:
            abort(404)
        training_row(cid, row["training_id"], active_only=not g.user["is_admin"])
        path = image_dir() / row["path"]
        if not path.is_file():
            abort(404)
        return send_file(path, mimetype=row["mime"])

    @app.get("/api/trainings/<int:training_id>/reading-file")
    def reading_file(training_id):
        signed_in()
        row = training_row(con(), training_id, active_only=not g.user["is_admin"])
        path = image_dir() / row["reading_path"] if row["reading_path"] else None
        if path is None or not path.is_file():
            abort(404)
        return send_file(path, mimetype="application/pdf", download_name=row["reading_name"] or "reading.pdf")

    @app.post("/api/trainings/<int:training_id>/read")
    def confirm_reading(training_id):
        """The person confirms having read and understood the material; the test opens after this."""
        signed_in()
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            row = training_row(cid, training_id, active_only=not g.user["is_admin"])
            if not has_reading(row):
                raise TrainingError("This training has no reading material.")
            stamp = utc_now()
            cid.execute("INSERT INTO training_progress(user_id,training_id,attempts,read_at) VALUES (?,?,0,?)"
                        " ON CONFLICT(user_id,training_id) DO UPDATE SET read_at=excluded.read_at",
                        (g.user["id"], training_id, stamp))
        return jsonify(ok=True, read_at=stamp)

    @app.post("/api/trainings/<int:training_id>/submit")
    def submit_training(training_id):
        signed_in()
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            row = training_row(cid, training_id, active_only=not g.user["is_admin"])
            progress = cid.execute("SELECT * FROM training_progress WHERE user_id=? AND training_id=?",
                                   (g.user["id"], training_id)).fetchone()
            body = request.get_json(silent=True) or {}
            if body.get("practice") is True:
                return practice_result(cid, row, training_id, body)
            retake = waiting_retake(cid, g.user["id"], training_id) if row["access_extension"] == "retake" else None
            if pass_is_current(cid, g.user["id"], row, progress) and not retake:
                raise TrainingError("You have already passed this training.", 409)
            if pass_awaiting_approval(cid, progress):
                raise TrainingError("Your pass is waiting for approval.", 409)
            if must_read(row, progress):
                raise TrainingError("Read the material and confirm it before the test.", 409)
            questions, choices = load_questions(cid, training_id)
            if not questions:
                raise TrainingError("This training has no questions yet.")
            draw = valid_draw(progress["draw_json"] if progress else None, questions, choices)
            if draw is None and (row["question_count"] or row["shuffle_questions"]):
                raise TrainingError("The questions of this training changed; open it again to start a new attempt.", 409)
            asked = [q for q in questions if q["id"] in set(draw["questions"])] if draw else questions
            answers = parse_answers(body, asked)
            access_answer = None if retake else parse_access_answer(row, body)
            briefed_by = None
            briefer_name = None
            if row["ask_briefed_by"]:
                raw = body.get("briefed_by")
                if type(raw) is not int or isinstance(raw, bool) or raw <= 0:
                    raise TrainingError("Choose who delivered the briefing.")
                briefer = cid.execute(
                    "SELECT u.id, COALESCE(u.display_name,u.username) AS name FROM training_briefers b"
                    " JOIN users u ON u.id=b.user_id WHERE b.training_id=? AND b.user_id=?",
                    (training_id, raw)).fetchone()
                if briefer is None:
                    raise TrainingError("Choose who delivered the briefing.")
                briefed_by = raw
                briefer_name = briefer["name"]
            earned, total = score_answers(asked, choices, answers)
            needed = needed_points(row, asked, questions)
            passed = earned >= needed and total > 0
            attempts = (progress["attempts"] if progress else 0) + 1
            submission_id = None
            passed_at = None
            stored_answers = None
            awaiting = False
            if passed:
                passed_at = utc_now()
                stored_answers = json.dumps(answers)
                kind = cid.execute("SELECT * FROM qualification_types WHERE id=?", (row["type_id"],)).fetchone() if row["type_id"] else None
                if row["type_id"] and kind is None:
                    raise TrainingError("The linked qualification type is missing.")
                if kind and not kind["active"]:
                    raise TrainingError("The linked qualification type is disabled.")
                if kind and kind["requires_evidence"]:
                    raise TrainingError("Trainings cannot link to a type that requires evidence.")
                note = pass_note(row["name"], earned, needed, briefer_name, passed_at)
                if row["needs_approval"]:
                    submission_id = queue_qualification(cid, g.user["id"], kind, row["valid_days"], note)
                    awaiting = True
                else:
                    submission_id = grant_qualification(cid, g.user["id"], kind, row["valid_days"], note)
                    if retake:
                        send_extension(cid, retake, row, when=passed_at, briefed_by=briefer_name)
                    else:
                        queue_access_mail(cid, g.user["id"], row, access_answer, passed_at, briefer_name)
                cid.execute(
                    "INSERT INTO training_progress(user_id,training_id,attempts,passed_at,answers_json,submission_id,"
                    "briefed_by,access_answer) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id,training_id) DO UPDATE SET"
                    " attempts=excluded.attempts, passed_at=excluded.passed_at,"
                    " answers_json=excluded.answers_json, submission_id=excluded.submission_id,"
                    " briefed_by=excluded.briefed_by, access_answer=excluded.access_answer, draw_json=NULL",
                    (g.user["id"], training_id, attempts, passed_at, stored_answers, submission_id, briefed_by,
                     access_answer))
            else:
                cid.execute(
                    "INSERT INTO training_progress(user_id,training_id,attempts) VALUES (?,?,?)"
                    " ON CONFLICT(user_id,training_id) DO UPDATE SET attempts=excluded.attempts, draw_json=NULL",
                    (g.user["id"], training_id, attempts))
        return jsonify(passed=passed, score=earned, total=total, needed=needed, attempts=attempts,
                       passed_at=passed_at, qualification_id=submission_id, awaiting_approval=awaiting)

    @app.post("/api/trainings/<int:training_id>/extension")
    def request_extension(training_id):
        """Ask for access until a later expected end date (end_date, optional note), for a current pass of a training
        that offers it. direct: the end date is saved and the access mail queued now; approval: it waits in the
        approval queue; retake: it waits for a new pass of the test. A new request replaces an open one."""
        signed_in()
        body = request.get_json(silent=True) or {}
        note = body.get("note") or ""
        if not isinstance(note, str) or len(note.strip()) > 300:
            raise TrainingError("The note is text of at most 300 characters.")
        note = " ".join(note.split())
        cid = con()
        from accounts import profiles
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            row = training_row(cid, training_id, active_only=True)
            progress = cid.execute("SELECT * FROM training_progress WHERE user_id=? AND training_id=?",
                                   (g.user["id"], training_id)).fetchone()
            offer = extension_offer(cid, g.user["id"], row, pass_is_current(cid, g.user["id"], row, progress),
                                    pass_awaiting_approval(cid, progress))
            if offer is None:
                raise TrainingError("This training offers no access extension to you now.", 409)
            if problem := profiles.extension_problem(cid, g.user["id"], body.get("end_date")):
                raise TrainingError(problem)
            mode, stamp = offer["mode"], utc_now()
            if mode == "direct" and cid.execute(
                    "SELECT 1 FROM training_extensions WHERE user_id=? AND training_id=? AND status='sent'"
                    " AND substr(created_at,1,10)=?", (g.user["id"], training_id, stamp[:10])).fetchone():
                raise TrainingError("You already asked for an extension of this training today.", 409)
            cid.execute("UPDATE training_extensions SET status='withdrawn', decided_by=?, decided_at=?"
                        " WHERE user_id=? AND training_id=? AND status IN ('pending','retake')",
                        (g.user["id"], stamp, g.user["id"], training_id))
            status = {"direct": "sent", "approval": "pending", "retake": "retake"}[mode]
            eid = cid.execute(
                "INSERT INTO training_extensions(training_id,user_id,mode,end_date,previous_end,note,status,created_at)"
                " VALUES (?,?,?,?,?,?,?,?)", (training_id, g.user["id"], mode, body["end_date"], offer["end_date"],
                                             note, "pending" if mode == "direct" else status, stamp)).lastrowid
            ext = cid.execute("SELECT * FROM training_extensions WHERE id=?", (eid,)).fetchone()
            if mode == "direct":
                send_extension(cid, ext, row)
            elif mode == "approval":
                person = g.user["display_name"] or g.user["username"]
                mail.notify_admins(cid, f"Access extension to approve: {row['name']} of {person}",
                                   f"{person} asks for access ({row['name']}) until {body['end_date']}"
                                   f" (now {offer['end_date'] or '-'})." + (f"\n\nNote: {note}" if note else ""),
                                   "/people?tab=approvals&kind=extension")
        return jsonify(ok=True, id=eid, status=status)

    @app.delete("/api/trainings/<int:training_id>/extension")
    def withdraw_extension(training_id):
        """Withdraw one's own open extension request (waiting for approval or for a new pass)."""
        signed_in()
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            done = cid.execute("UPDATE training_extensions SET status='withdrawn', decided_by=?, decided_at=?"
                               " WHERE user_id=? AND training_id=? AND status IN ('pending','retake')",
                               (g.user["id"], utc_now(), g.user["id"], training_id)).rowcount
            if not done:
                raise TrainingError("There is no open extension request.", 404)
            cid.execute("UPDATE training_progress SET draw_json=NULL WHERE user_id=? AND training_id=?",
                        (g.user["id"], training_id))
        return jsonify(ok=True)

    @app.get("/api/admin/extension-pending")
    def extension_pending():
        """Access extension requests waiting for an administrator (the People approval queue)."""
        admin()
        from accounts import profiles
        rows = con().execute(
            "SELECT e.*, t.name AS training, COALESCE(u.display_name, u.username) AS person,"
            " COALESCE(d.name, p.department_text) AS department, r.name AS role, p.end_date AS profile_end"
            " FROM training_extensions e JOIN trainings t ON t.id=e.training_id JOIN users u ON u.id=e.user_id"
            " LEFT JOIN user_profiles p ON p.user_id=e.user_id LEFT JOIN profile_departments d ON d.id=p.department_id"
            " LEFT JOIN profile_roles r ON r.id=p.role_id WHERE e.status='pending' ORDER BY e.id").fetchall()
        show = profiles.enabled()
        return jsonify(extensions=[{
            "id": r["id"], "user_id": r["user_id"], "person": r["person"], "training_id": r["training_id"],
            "training": r["training"], "end_date": r["end_date"], "previous_end": r["previous_end"],
            "profile_end": r["profile_end"], "note": r["note"], "submitted_at": r["created_at"],
            "role": r["role"] if show else None, "department": r["department"] if show else None,
            **(profiles.work_and_supervisors(con(), r["user_id"]) if show else {}),
        } for r in rows])

    @app.post("/api/training-extensions/<int:extension_id>/review")
    def review_extension(extension_id):
        """An administrator approves (end date saved, access mail queued) or rejects (optional reason, mailed to the
        person) an access extension request."""
        admin()
        body = request.get_json(silent=True) or {}
        action, reason = body.get("action"), body.get("reason") or ""
        if action not in ("approve", "reject"):
            raise TrainingError("Choose approve or reject.")
        if not isinstance(reason, str) or len(reason.strip()) > 500:
            raise TrainingError("The reason is text of at most 500 characters.")
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            ext = cid.execute("SELECT * FROM training_extensions WHERE id=?", (extension_id,)).fetchone()
            if ext is None:
                raise TrainingError("No such extension request.", 404)
            if ext["status"] != "pending":
                raise TrainingError("Only waiting extension requests can be approved or rejected.", 409)
            row = training_row(cid, ext["training_id"])
            if action == "approve":
                send_extension(cid, ext, row, decided_by=g.user["id"])
                mail.notify(cid, ext["user_id"], "reviews", f"Approved: access extension for {row['name']}",
                            f"An administrator approved your access extension for {row['name']} until"
                            f" {ext['end_date']}.", f"/training?id={row['id']}")
            else:
                reason = reason.strip()
                cid.execute("UPDATE training_extensions SET status='rejected', decided_by=?, decided_at=?, review_note=?"
                            " WHERE id=?", (g.user["id"], utc_now(), reason or None, extension_id))
                mail.notify(cid, ext["user_id"], "reviews", f"Not approved: access extension for {row['name']}",
                            f"An administrator did not approve your access extension for {row['name']} until"
                            f" {ext['end_date']}." + (f"\n\nReason: {reason}" if reason else "")
                            + "\n\nYour expected end date is unchanged.", f"/training?id={row['id']}")
        return jsonify(ok=True)

    def practice_result(cid, row, training_id, body):
        """Score a practice attempt (after a pass): the answered questions are the ones drawn; nothing is stored."""
        questions, choices = load_questions(cid, training_id)
        answers = parse_answers(body, questions)
        expected = min(row["question_count"] or len(questions), len(questions))
        if len(answers) != expected:
            raise TrainingError(f"Answer all {expected} questions.")
        asked = [q for q in questions if q["id"] in answers]
        earned, total = score_answers(asked, choices, answers)
        needed = needed_points(row, asked, questions)
        return jsonify(practice=True, passed=earned >= needed and total > 0, score=earned, total=total, needed=needed)

    def training_fields(cid, body, training_id=None):
        name = clip_text(body.get("name"), 80, "Name")
        description = (body.get("description") or "").strip()
        if len(description) > 2000:
            raise TrainingError("Description must be at most 2000 characters.")
        type_id = optional_int(body.get("type_id"), "Qualification type")
        pass_score = optional_int(body.get("pass_score"), "Pass score")
        valid_days = optional_int(body.get("valid_days"), "Validity days")
        if type(body.get("ask_briefed_by", False)) is not bool:
            raise TrainingError("Ask who briefed must be true or false.")
        ask_briefed_by = body.get("ask_briefed_by", False)
        if type(body.get("needs_approval", False)) is not bool:
            raise TrainingError("A pass needs approval must be true or false.")
        needs_approval = body.get("needs_approval", False)
        if needs_approval and not type_id:
            raise TrainingError("A pass that needs approval must link to a qualification.")
        briefers = parse_briefers(cid, ask_briefed_by, body.get("briefers"))
        resolve_type(cid, type_id, valid_days)
        if training_id is not None:
            total = cid.execute("SELECT COALESCE(SUM(points),0) FROM training_questions WHERE training_id=?",
                                (training_id,)).fetchone()[0]
            check_pass_score(pass_score, total)
        if type(body.get("shuffle_questions", False)) is not bool:
            raise TrainingError("Shuffle questions must be true or false.")
        draw = (int(body.get("shuffle_questions", False)), optional_int(body.get("question_count"), "Questions per attempt"),
                reading_text(body.get("reading")))
        draw += access_fields(body)
        return name, description, type_id, pass_score, valid_days, ask_briefed_by, needs_approval, briefers, draw

    @app.post("/api/admin/trainings")
    def add_training():
        admin()
        cid = con()
        name, description, type_id, pass_score, valid_days, ask_briefed_by, needs_approval, briefers, draw = \
            training_fields(cid, request.get_json(silent=True) or {})
        try:
            with db.write_lock, cid:
                cid.execute("BEGIN IMMEDIATE")
                nxt = cid.execute("SELECT COALESCE(MAX(sort_order),0)+1 FROM trainings").fetchone()[0]
                tid = cid.execute(
                    "INSERT INTO trainings(name,description,type_id,pass_score,valid_days,ask_briefed_by,"
                    "needs_approval,sort_order,shuffle_questions,question_count,reading,access_mail_to,access_mail_text,"
                    "access_question,access_mail_cc,access_mail_cc_to,access_extension)"
                    " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (name, description, type_id, pass_score, valid_days, int(ask_briefed_by),
                     int(needs_approval), nxt, *draw)).lastrowid
                save_briefers(cid, tid, briefers)
        except sqlite3.IntegrityError as exc:
            raise TrainingError("A training with that name already exists.", 409) from exc
        return jsonify(ok=True, id=tid), 201

    @app.put("/api/admin/trainings/<int:training_id>")
    def edit_training(training_id):
        admin()
        body = request.get_json(silent=True) or {}
        if type(body.get("active", True)) is not bool:
            raise TrainingError("Active must be true or false.")
        cid = con()
        name, description, type_id, pass_score, valid_days, ask_briefed_by, needs_approval, briefers, draw = \
            training_fields(cid, body, training_id=training_id)
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            training_row(cid, training_id)
            try:
                cid.execute("UPDATE trainings SET name=?,description=?,type_id=?,pass_score=?,valid_days=?,"
                            "ask_briefed_by=?,needs_approval=?,active=?,shuffle_questions=?,question_count=?,reading=?,"
                            "access_mail_to=?,access_mail_text=?,access_question=?,access_mail_cc=?,access_mail_cc_to=?,"
                            "access_extension=? WHERE id=?",
                            (name, description, type_id, pass_score, valid_days, int(ask_briefed_by),
                             int(needs_approval), body.get("active", True), *draw, training_id))
                cid.execute("UPDATE training_progress SET draw_json=NULL WHERE training_id=?", (training_id,))
                save_briefers(cid, training_id, briefers)
            except sqlite3.IntegrityError as exc:
                raise TrainingError("A training with that name already exists.", 409) from exc
        return jsonify(ok=True)

    @app.post("/api/admin/trainings/<int:training_id>/test-access-mail")
    def test_access_mail(training_id):
        """Send the access mail as if `user_id` passed today, with the mail text and To of the form (saved or not),
        to the To addresses (a mail flow handles it like a real request), with the form's Cc addresses when
        include_cc, or only to the administrator. No copy to the person or to administrators."""
        admin()
        body = request.get_json(silent=True) or {}
        to, text, _, _, cc_to, _ = access_fields({**body, "access_mail_cc": False, "access_extension": "off"})
        if type(body.get("include_cc", False)) is not bool:
            raise TrainingError("Include Cc must be true or false.")
        if type(body.get("extension", False)) is not bool:
            raise TrainingError("Extension must be true or false.")
        if not mail.enabled():
            raise TrainingError("Email is not set up on this server.")
        if body.get("send_to") == "me":
            to = g.user["email"]
            if not to:
                raise TrainingError("Your account has no email address.")
        elif body.get("send_to") != "to":
            raise TrainingError("Send to must be to or me.")
        cc = cc_to if body.get("send_to") == "to" and body.get("include_cc") else ""
        if not to or not text:
            raise TrainingError("Fill in the To addresses and the mail first.")
        user_id = body.get("user_id")
        cid = con()
        person = cid.execute("SELECT id FROM users WHERE id=? AND is_active=1",
                             (user_id if type(user_id) is int else -1,)).fetchone()
        if person is None:
            raise TrainingError("Choose an active person.")
        row = {**dict(training_row(cid, training_id)), "access_mail_text": text}
        extension = None
        if body.get("extension"):  # as if the person asked to stay a year longer than their expected end date
            end = person_details(cid, user_id)["end_date"]
            later = (datetime.date.fromisoformat(end) + datetime.timedelta(days=365)).isoformat() \
                if re.fullmatch(r"\d{4}-\d\d-\d\d", end) else "-"
            extension = {"id": None, "end_date": later, "previous_end": end, "note": "Test of an extension request"}
        subject, text, email = access_mail(cid, user_id, row, test=True, extension=extension)
        with db.write_lock, cid:
            mail.queue_access(cid, to, subject, text, cc_addr=cc or None, reply_to=email or None, copies=False)
        return jsonify(ok=True, to=to, cc=cc or None)

    @app.delete("/api/admin/trainings/<int:training_id>")
    def delete_training(training_id):
        admin()
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            training_row(cid, training_id)
            delete_training_images(cid, training_id)
            cid.execute("DELETE FROM trainings WHERE id=?", (training_id,))
        return jsonify(ok=True)

    @app.post("/api/admin/trainings/import")
    def import_training():
        """Import one questionnaire from JSON or a ZIP (JSON + JPEG/PNG images).
        With form field preview=1 nothing is written. An existing name is rejected unless replace=1."""
        admin()
        cid = con()
        preview = request.form.get("preview") == "1"
        replace = request.form.get("replace") == "1"
        type_raw = (request.form.get("type_id") or "").strip()
        type_id = None
        if type_raw:
            if not type_raw.isdigit():
                raise TrainingError("Qualification type must be an id.")
            type_id = int(type_raw)
        data, images = read_import_payload()
        parsed = parse_import(cid, data, images, type_id)
        action = "create"
        if parsed["existing_id"] is not None:
            if not replace:
                raise TrainingError(
                    f"A training named '{parsed['name']}' already exists. Re-check with Replace existing enabled,"
                    " or rename the questionnaire.", 409)
            action = "replace"
        result = {
            "preview": preview, "action": action, "name": parsed["name"],
            "description": parsed["description"], "pass_score": parsed["pass_score"],
            "valid_days": parsed["valid_days"], "ask_briefed_by": parsed["ask_briefed_by"],
            "needs_approval": parsed["needs_approval"],
            "type_id": type_id, "question_count": parsed["question_count"],
            "image_count": parsed["image_count"], "existing_id": parsed["existing_id"],
            "reading_chars": len(parsed["reading"]), "reading_file": parsed["reading_name"],
        }
        if type_id:
            kind = cid.execute("SELECT name FROM qualification_types WHERE id=?", (type_id,)).fetchone()
            result["type_name"] = kind["name"] if kind else None
        else:
            result["type_name"] = None
        warnings = []
        if parsed["ask_briefed_by"]:
            warnings.append("Who can deliver the briefing must be set in Edit mode after import.")
        if action == "replace":
            warnings.append("Questions and images are replaced in place; existing pass records are kept.")
        if warnings:
            result["warning"] = " ".join(warnings)
        if preview:
            return jsonify(result)
        image_blobs = parsed["images"]
        old_paths, written = [], []
        try:
            tid = write_import(cid, action, parsed, type_id, image_blobs, old_paths, written)
        except Exception:
            for path in written:
                (image_dir() / path).unlink(missing_ok=True)
            raise
        for path in old_paths:
            (image_dir() / path).unlink(missing_ok=True)
        result["id"] = tid
        return jsonify(result), (200 if action == "replace" else 201)

    def write_import(cid, action, parsed, type_id, image_blobs, old_paths, written):
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            if action == "replace":
                tid = parsed["existing_id"]
                old_paths[:] = [r["path"] for r in cid.execute(
                    "SELECT path FROM training_images WHERE training_id=?", (tid,))]
                old_reading = cid.execute("SELECT reading_path FROM trainings WHERE id=?", (tid,)).fetchone()
                if old_reading["reading_path"]:
                    old_paths.append(old_reading["reading_path"])
                cid.execute(
                    "UPDATE trainings SET description=?,type_id=?,pass_score=?,valid_days=?,ask_briefed_by=?,"
                    "needs_approval=? WHERE id=?",
                    (parsed["description"], type_id, parsed["pass_score"], parsed["valid_days"],
                     int(parsed["ask_briefed_by"]), int(parsed["needs_approval"]), tid))
                if not parsed["ask_briefed_by"]:
                    cid.execute("DELETE FROM training_briefers WHERE training_id=?", (tid,))
                cid.execute("DELETE FROM training_images WHERE training_id=?", (tid,))
                cid.execute("DELETE FROM training_questions WHERE training_id=?", (tid,))
            else:
                nxt = cid.execute("SELECT COALESCE(MAX(sort_order),0)+1 FROM trainings").fetchone()[0]
                try:
                    tid = cid.execute(
                        "INSERT INTO trainings(name,description,type_id,pass_score,valid_days,ask_briefed_by,"
                        "needs_approval,sort_order) VALUES (?,?,?,?,?,?,?,?)",
                        (parsed["name"], parsed["description"], type_id, parsed["pass_score"],
                         parsed["valid_days"], int(parsed["ask_briefed_by"]),
                         int(parsed["needs_approval"]), nxt)).lastrowid
                except sqlite3.IntegrityError as exc:
                    raise TrainingError("A training with that name already exists.", 409) from exc
            insert_questions(cid, tid, parsed["questions"], image_blobs, written)
            for name in parsed["reading_pictures"]:
                store_image(cid, tid, None, name, image_blobs[name], 0, written)
            stored = None
            if parsed["reading_blob"]:
                stored = uuid.uuid4().hex + ".pdf"
                (image_dir() / stored).write_bytes(parsed["reading_blob"])
                written.append(stored)
            cid.execute("UPDATE trainings SET reading=?, reading_path=?, reading_name=? WHERE id=?",
                        (parsed["reading"], stored, parsed["reading_name"] if stored else None, tid))
        return tid

    @app.get("/api/admin/trainings/<int:training_id>/export")
    def export_training(training_id):
        admin()
        cid = con()
        row = training_row(cid, training_id)
        questions, choices = load_questions(cid, training_id)
        payload = {
            "name": row["name"],
            "description": row["description"] or "",
            "pass_score": row["pass_score"],
            "valid_days": row["valid_days"],
            "ask_briefed_by": bool(row["ask_briefed_by"]),
            "needs_approval": bool(row["needs_approval"]),
            "questions": [],
        }
        files = {}
        for name, pid in reading_pictures(cid, training_id).items():
            src = cid.execute("SELECT path FROM training_images WHERE id=?", (pid,)).fetchone()["path"]
            if (image_dir() / src).is_file():
                files[name] = (image_dir() / src).read_bytes()
        if row["reading"]:
            payload["reading"] = row["reading"]
        if row["reading_path"] and (image_dir() / row["reading_path"]).is_file():
            name = secure_filename(row["reading_name"] or "") or "reading.pdf"
            payload["reading_file"] = name if name.lower().endswith(".pdf") else name + ".pdf"
            files[payload["reading_file"]] = (image_dir() / row["reading_path"]).read_bytes()
        for q in questions:
            item = {
                "prompt": q["prompt"], "kind": q["kind"], "points": q["points"],
                "choices": [{"label": c["label"], **({"correct": True} if c["correct"] and q["kind"] != "ranking" else {})}
                            for c in choices.get(q["id"], [])],
            }
            for n, image_id in enumerate(q["images"], start=1):
                src = image_dir() / cid.execute("SELECT path FROM training_images WHERE id=?",
                                                (image_id,)).fetchone()["path"]
                if src.is_file():
                    name = f"question-{q['id']}-{n}{src.suffix.lower()}"
                    item.setdefault("images", []).append(name)
                    files[name] = src.read_bytes()
            payload["questions"].append(item)
        safe = secure_filename(row["name"])[:60] or "training"
        if not files:
            return send_file(io.BytesIO(json.dumps(payload, indent=2).encode("utf-8")),
                             mimetype="application/json",
                             as_attachment=True, download_name=f"{safe}.json")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(f"{safe}.json", json.dumps(payload, indent=2))
            for name, data in files.items():
                zf.writestr(name, data)
        buf.seek(0)
        return send_file(buf, mimetype="application/zip", as_attachment=True,
                         download_name=f"{safe}.zip")

    @app.post("/api/admin/trainings/<int:training_id>/questions")
    def add_question(training_id):
        admin()
        return save_question(con(), training_id, None)

    @app.put("/api/admin/trainings/<int:training_id>/questions/<int:question_id>")
    def edit_question(training_id, question_id):
        admin()
        return save_question(con(), training_id, question_id)

    @app.delete("/api/admin/trainings/<int:training_id>/questions/<int:question_id>")
    def delete_question(training_id, question_id):
        admin()
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            row = cid.execute("SELECT * FROM training_questions WHERE id=? AND training_id=?",
                              (question_id, training_id)).fetchone()
            if row is None:
                raise TrainingError("No such question.", 404)
            paths = [r["path"] for r in cid.execute("SELECT path FROM training_images WHERE question_id=?",
                                                    (question_id,))]
            cid.execute("DELETE FROM training_questions WHERE id=?", (question_id,))
            cid.execute("UPDATE training_progress SET draw_json=NULL WHERE training_id=?", (training_id,))
            total = cid.execute("SELECT COALESCE(SUM(points),0) FROM training_questions WHERE training_id=?",
                                (training_id,)).fetchone()[0]
            pass_score = cid.execute("SELECT pass_score FROM trainings WHERE id=?", (training_id,)).fetchone()[0]
            check_pass_score(pass_score, total)
        for path in paths:
            (image_dir() / path).unlink(missing_ok=True)
        return jsonify(ok=True)

    @app.put("/api/admin/trainings/order")
    def training_order():
        """The order of the training list (everyone sees the same order); every training exactly once."""
        admin()
        ids = (request.get_json(silent=True) or {}).get("training_ids")
        if not isinstance(ids, list) or any(type(i) is not int for i in ids):
            raise TrainingError("training_ids must be a list of training ids.")
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            existing = {r[0] for r in cid.execute("SELECT id FROM trainings")}
            if len(ids) != len(existing) or set(ids) != existing:
                raise TrainingError("Give every training exactly once (reload the page if someone added one).")
            cid.executemany("UPDATE trainings SET sort_order=? WHERE id=?", [(i, tid) for i, tid in enumerate(ids, 1)])
        return jsonify(ok=True)

    @app.put("/api/admin/trainings/<int:training_id>/question-order")
    def order_questions(training_id):
        """Set the order of a training's questions: {"question_ids": [...]} with every question once."""
        admin()
        ids = (request.get_json(silent=True) or {}).get("question_ids")
        if not isinstance(ids, list) or any(type(i) is not int for i in ids):
            raise TrainingError("question_ids must be a list of question ids.")
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            training_row(cid, training_id)
            existing = {r[0] for r in cid.execute("SELECT id FROM training_questions WHERE training_id=?", (training_id,))}
            if len(ids) != len(existing) or set(ids) != existing:
                raise TrainingError("Give every question of this training exactly once.")
            cid.executemany("UPDATE training_questions SET sort_order=? WHERE id=?",
                            [(i, qid) for i, qid in enumerate(ids, 1)])
            cid.execute("UPDATE training_progress SET draw_json=NULL WHERE training_id=?", (training_id,))
        return jsonify(ok=True)

    def save_question(cid, training_id, question_id):
        body = request.get_json(silent=True) or {}
        prompt, kind, points, choices, _image = parse_question_body(body)
        created = question_id is None
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            row = training_row(cid, training_id)
            if created:
                nxt = cid.execute("SELECT COALESCE(MAX(sort_order),0)+1 FROM training_questions WHERE training_id=?",
                                  (training_id,)).fetchone()[0]
                question_id = cid.execute(
                    "INSERT INTO training_questions(training_id,prompt,kind,points,sort_order) VALUES (?,?,?,?,?)",
                    (training_id, prompt, kind, points, nxt)).lastrowid
            else:
                existing = cid.execute("SELECT id FROM training_questions WHERE id=? AND training_id=?",
                                       (question_id, training_id)).fetchone()
                if existing is None:
                    raise TrainingError("No such question.", 404)
                cid.execute("UPDATE training_questions SET prompt=?,kind=?,points=? WHERE id=?",
                            (prompt, kind, points, question_id))
                cid.execute("DELETE FROM training_choices WHERE question_id=?", (question_id,))
            cid.executemany(
                "INSERT INTO training_choices(question_id,label,correct,sort_order) VALUES (?,?,?,?)",
                [(question_id, label, int(correct), order) for label, correct, order in choices])
            cid.execute("UPDATE training_progress SET draw_json=NULL WHERE training_id=?", (training_id,))
            if not created:  # adding a question only raises the total, so a quiz can be built one question at a time
                total = cid.execute("SELECT COALESCE(SUM(points),0) FROM training_questions WHERE training_id=?",
                                    (training_id,)).fetchone()[0]
                check_pass_score(row["pass_score"], total)
        return jsonify(ok=True, id=question_id), (201 if created else 200)

    def uploaded_images():
        """The JPEG/PNG files of the form field image (one or more), checked, as (file name, bytes)."""
        files = [f for f in request.files.getlist("image") if f and f.filename]
        if not files:
            raise TrainingError("Choose a JPEG or PNG image.")
        out = []
        for uploaded in files:
            filename = secure_filename(uploaded.filename)[:160]
            if Path(filename).suffix.lower() not in IMAGE_TYPES:
                raise TrainingError("Question images must be JPEG or PNG.")
            data = uploaded.read(MAX_IMAGE_BYTES + 1)
            check_image_bytes(filename, data)
            out.append((filename, data))
        return out

    def store_uploads(cid, training_id, question_id, files, replace_names=False):
        """Store uploaded pictures after the existing ones; with replace_names a picture of the same name is
        replaced (reading pictures are referred to by name). Returns the replaced files to remove."""
        written, old = [], []
        try:
            with db.write_lock, cid:
                cid.execute("BEGIN IMMEDIATE")
                training_row(cid, training_id)
                where = "question_id=?" if question_id else "training_id=? AND question_id IS NULL"
                key = question_id or training_id
                for name, data in files:
                    if replace_names:
                        for r in cid.execute(f"SELECT id, path FROM training_images WHERE {where} AND name=?",
                                             (key, name)).fetchall():
                            old.append(r["path"])
                            cid.execute("DELETE FROM training_images WHERE id=?", (r["id"],))
                    order = cid.execute(f"SELECT COALESCE(MAX(sort_order),-1)+1 FROM training_images WHERE {where}",
                                        (key,)).fetchone()[0]
                    store_image(cid, training_id, question_id, name, data, order, written)
                count = cid.execute(f"SELECT COUNT(*) FROM training_images WHERE {where}", (key,)).fetchone()[0]
                limit = MAX_QUESTION_IMAGES if question_id else MAX_READING_PICTURES
                if count > limit:
                    raise TrainingError(f"At most {limit} pictures " + ("per question." if question_id else
                                                                         "for the reading material."))
        except Exception:
            for path in written:
                (image_dir() / path).unlink(missing_ok=True)
            raise
        for path in old:
            (image_dir() / path).unlink(missing_ok=True)

    def remove_image(cid, training_id, image_id, question_id):
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            row = cid.execute("SELECT path FROM training_images WHERE id=? AND training_id=? AND question_id IS ?",
                              (image_id, training_id, question_id)).fetchone()
            if row is None:
                raise TrainingError("No such picture.", 404)
            cid.execute("DELETE FROM training_images WHERE id=?", (image_id,))
        (image_dir() / row["path"]).unlink(missing_ok=True)

    @app.post("/api/admin/trainings/<int:training_id>/questions/<int:question_id>/image")
    def upload_question_image(training_id, question_id):
        """Add one or more pictures to a question, after the ones it has."""
        admin()
        files = uploaded_images()
        cid = con()
        if cid.execute("SELECT 1 FROM training_questions WHERE id=? AND training_id=?",
                       (question_id, training_id)).fetchone() is None:
            raise TrainingError("No such question.", 404)
        store_uploads(cid, training_id, question_id, files)
        return jsonify(ok=True)

    @app.delete("/api/admin/trainings/<int:training_id>/questions/<int:question_id>/images/<int:image_id>")
    def delete_question_image(training_id, question_id, image_id):
        admin()
        remove_image(con(), training_id, image_id, question_id)
        return jsonify(ok=True)

    @app.post("/api/admin/trainings/<int:training_id>/pictures")
    def upload_reading_pictures(training_id):
        """Add pictures for the reading material; one with the name of an existing picture replaces it."""
        admin()
        files = uploaded_images()
        cid = con()
        store_uploads(cid, training_id, None, files, replace_names=True)
        return jsonify(ok=True, pictures=[{"id": pid, "name": name}
                                          for name, pid in reading_pictures(cid, training_id).items()])

    @app.delete("/api/admin/trainings/<int:training_id>/pictures/<int:image_id>")
    def delete_reading_picture(training_id, image_id):
        admin()
        remove_image(con(), training_id, image_id, None)
        return jsonify(ok=True)

    @app.post("/api/admin/trainings/<int:training_id>/reading-file")
    def upload_reading_file(training_id):
        """Add or replace a training's reading PDF (same checks as the import); the old file is removed."""
        admin()
        uploaded = request.files.get("file")
        if uploaded is None or not uploaded.filename:
            raise TrainingError("Choose a PDF.")
        name = secure_filename(uploaded.filename)[:160] or "reading.pdf"
        if not name.lower().endswith(".pdf"):
            raise TrainingError("The reading file must be a PDF.")
        data = uploaded.read(MAX_READING_BYTES + 1)
        check_pdf_bytes(name, data)
        cid = con()
        stored = uuid.uuid4().hex + ".pdf"
        (image_dir() / stored).write_bytes(data)
        try:
            with db.write_lock, cid:
                cid.execute("BEGIN IMMEDIATE")
                old = training_row(cid, training_id)["reading_path"]
                cid.execute("UPDATE trainings SET reading_path=?, reading_name=? WHERE id=?", (stored, name, training_id))
        except Exception:
            (image_dir() / stored).unlink(missing_ok=True)
            raise
        if old:
            (image_dir() / old).unlink(missing_ok=True)
        return jsonify(ok=True, reading_name=name)

    @app.delete("/api/admin/trainings/<int:training_id>/reading-file")
    def remove_reading_file(training_id):
        admin()
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            old = training_row(cid, training_id)["reading_path"]
            cid.execute("UPDATE trainings SET reading_path=NULL, reading_name=NULL WHERE id=?", (training_id,))
        if old:
            (image_dir() / old).unlink(missing_ok=True)
        return jsonify(ok=True)

    @app.get("/api/admin/trainings/<int:training_id>/results")
    def training_results(training_id):
        admin()
        cid = con()
        training_row(cid, training_id)
        rows = [dict(r) for r in cid.execute(
            "SELECT p.user_id, COALESCE(u.display_name,u.username) AS person, p.attempts, p.passed_at,"
            " p.briefed_by, COALESCE(b.display_name,b.username) AS briefed_by_name, p.submission_id,"
            " p.answers_json"
            " FROM training_progress p JOIN users u ON u.id=p.user_id"
            " LEFT JOIN users b ON b.id=p.briefed_by"
            " WHERE p.training_id=? AND p.passed_at IS NOT NULL ORDER BY p.passed_at", (training_id,))]
        today = utc_date().isoformat()
        for row in rows:
            current = True
            if row["submission_id"]:
                sub = cid.execute("SELECT status, valid_until FROM qualification_submissions WHERE id=?",
                                  (row["submission_id"],)).fetchone()
                current = bool(sub and sub["status"] == "approved"
                               and (not sub["valid_until"] or sub["valid_until"] >= today))
            row["current"] = current
            try:
                row["answers"] = json.loads(row["answers_json"]) if row["answers_json"] else None
            except (TypeError, ValueError, json.JSONDecodeError):
                row["answers"] = None
            del row["answers_json"]
            del row["submission_id"]
        return jsonify(results=rows)

    @app.delete("/api/admin/trainings/<int:training_id>/progress/<int:user_id>")
    def reset_progress(training_id, user_id):
        """Clear a person's pass so they can retake. Withdraws the linked training-granted qualification."""
        admin()
        cid = con()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            training_row(cid, training_id)
            progress = cid.execute("SELECT * FROM training_progress WHERE user_id=? AND training_id=?",
                                   (user_id, training_id)).fetchone()
            if progress is None:
                raise TrainingError("No progress for that person.", 404)
            if progress["submission_id"]:
                sub = cid.execute("SELECT * FROM qualification_submissions WHERE id=?",
                                  (progress["submission_id"],)).fetchone()
                if sub and sub["status"] == "approved":
                    cid.execute("UPDATE qualification_submissions SET status='withdrawn' WHERE id=?",
                                (progress["submission_id"],))
                    qualifications.audit(cid, user_id, g.user["id"], "training-reset",
                                         dict(id=progress["submission_id"], training_id=training_id))
            cid.execute("DELETE FROM training_progress WHERE user_id=? AND training_id=?",
                        (user_id, training_id))
            cid.execute("UPDATE training_extensions SET status='withdrawn', decided_by=?, decided_at=?"
                        " WHERE user_id=? AND training_id=? AND status IN ('pending','retake')",
                        (g.user["id"], utc_now(), user_id, training_id))
        return jsonify(ok=True)

    @app.errorhandler(TrainingError)
    def training_error(exc):
        return jsonify(error=str(exc)), exc.status
