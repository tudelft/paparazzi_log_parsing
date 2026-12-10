"""Documents: a page of shared documents and the person's own qualifications. Off unless LOGDB_DOCUMENTS=1.

Administrators set it up in Edit mode on the page: a text at the top, groups (one level, each with a short text,
in a set order, shown as page tabs) and documents (title, description, file, optional group). The file of a document
can be replaced, keeping its other settings. Administrators see every document. A document can be limited, and a
person must then meet every limit that is set:
  - admin_only: only administrators;
  - type_ids: a current approved qualification of one of these types (for example A1/A3, A2 or STS);
  - roles_limited: one of the profile roles in document_profile_roles (person profiles, profiles.py). This fails
    closed: with person profiles off, or when all its roles were removed, only administrators see the document.
A document can have a validity (valid_from / valid_until, both optional): outside it only administrators see it,
marked, so for example last year's insurance certificate never shows. Replacing the file can set new dates at once.
Every signed-in person also sees their own current approved qualifications, with links to the evidence file when
there is one, and a link to My account to add or renew them.
Any API key reads (list, view, download). Managing documents, groups and the text (every /api/admin/ route here)
needs a browser session or an administrator's key with the documents:upload (add, replace file) or documents:manage
scope (scopes.py, issue 235); old full keys without scopes cannot, so a leaked one cannot change or delete documents.
The ZIP import (document_import.py: manifest.csv and the files) needs a browser session, for every key.
"""
import datetime
import os
import sqlite3
import uuid
from pathlib import Path

from flask import Response, abort, g, jsonify, request, send_from_directory

import db
import profiles
import qualification_import
import storage
from qualifications import has_qualification
from config import env_bool

MAX_BYTES = 100 * 2**20
MAX_INTRO = 5000
MAX_TEXT = 1000


class DocumentError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def enabled():
    return env_bool("DOCUMENTS")


def clip(raw, max_len, label, required=True):
    text = str(raw or "").strip()
    if required and not text:
        raise DocumentError(f"{label} is required.")
    if len(text) > max_len:
        raise DocumentError(f"{label} can be at most {max_len} characters.")
    return text


def optional_id(cid, value, table, label):
    if value in (None, ""):
        return None
    try:
        value = int(value)
    except (TypeError, ValueError):
        raise DocumentError(f"No such {label}.") from None
    if not cid.execute(f"SELECT 1 FROM {table} WHERE id=?", (value,)).fetchone():
        raise DocumentError(f"No such {label}.")
    return value


def date_field(raw, label):
    """An optional YYYY-MM-DD date, or None."""
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        return datetime.date.fromisoformat(text).isoformat()
    except ValueError:
        raise DocumentError(f"{label} must be a date (YYYY-MM-DD).") from None


def validity(body):
    """(valid_from, valid_until) from a form or JSON body."""
    start, until = date_field(body.get("valid_from"), "Valid from"), date_field(body.get("valid_until"), "Valid until")
    if start and until and start > until:
        raise DocumentError("Valid from must be on or before Valid until.")
    return start, until


def is_current(row, today=None):
    today = today or datetime.date.today().isoformat()
    return (not row["valid_from"] or row["valid_from"] <= today) and (not row["valid_until"] or row["valid_until"] >= today)


def role_ids(cid, doc_id):
    return [r[0] for r in cid.execute("SELECT role_id FROM document_profile_roles WHERE document_id=? ORDER BY role_id",
                                      (doc_id,))]


def type_ids(cid, doc_id):
    return [r[0] for r in cid.execute(
        "SELECT type_id FROM document_qualification_types WHERE document_id=? ORDER BY type_id", (doc_id,))]


def can_see(cid, row, user):
    """Administrators see everything; anyone else must meet every limit set on the document."""
    if user["is_admin"]:
        return True
    if row["admin_only"] or not is_current(row):
        return False
    types = type_ids(cid, row["id"])
    if types and not any(has_qualification(cid, user["id"], t) for t in types):
        return False
    if row["roles_limited"]:
        if not profiles.enabled():
            return False
        own = cid.execute("SELECT role_id FROM user_profiles WHERE user_id=?", (user["id"],)).fetchone()
        return bool(own and own["role_id"] in role_ids(cid, row["id"]))
    return True


def document_json(cid, row):
    return {
        "id": row["id"], "group_id": row["group_id"], "title": row["title"], "description": row["description"],
        "type_ids": type_ids(cid, row["id"]), "admin_only": bool(row["admin_only"]),
        "roles_limited": bool(row["roles_limited"]), "role_ids": role_ids(cid, row["id"]), "filename": row["filename"],
        "size_bytes": row["size_bytes"], "uploaded_at": row["uploaded_at"], "sort_order": row["sort_order"],
        "valid_from": row["valid_from"], "valid_until": row["valid_until"], "current": is_current(row),
        "viewable": storage.view_type(row["filename"]) is not None,
        "view": f"/api/documents/{row['id']}/view", "download": f"/api/documents/{row['id']}/download",
    }


def own_qualifications(cid, user_id):
    """The person's approved qualifications that are valid today, with evidence links when there is a file."""
    today = datetime.date.today().isoformat()
    out = []
    for r in cid.execute(
            "SELECT q.id,t.name AS type,t.grp,q.number,q.valid_from,q.valid_until,q.filename,q.evidence_path,"
            " q.evidence_deleted_at FROM qualification_submissions q JOIN qualification_types t ON t.id=q.type_id"
            " WHERE q.user_id=? AND q.status='approved' AND (q.valid_until IS NULL OR q.valid_until>=?)"
            " AND (q.valid_from IS NULL OR q.valid_from<=?) ORDER BY t.sort_order, t.name",
            (user_id, today, today)):
        item = {"id": r["id"], "type": r["type"], "grp": r["grp"], "number": r["number"], "valid_until": r["valid_until"]}
        if r["evidence_path"] and not r["evidence_deleted_at"]:
            item["download"] = f"/api/qualification-submissions/{r['id']}/evidence"
            if storage.view_type(r["filename"] or ""):
                item["view"] = f"/api/qualification-submissions/{r['id']}/evidence/view"
        out.append(item)
    return out


DOCUMENT_SQL = "SELECT d.* FROM documents d"


def register(app, connection, root, pages_dir):
    import document_import  # imports this module
    app.config["DOCUMENTS_DIR"] = Path(root) / "documents"
    app.config.setdefault("DOCUMENT_IMPORT_DIR", Path(root).parent / "tmp" / "doc-import")

    def folder():
        return Path(app.config["DOCUMENTS_DIR"])

    def signed_in():  # a browser session or an API key (require_login checked it; read-only keys only GET)
        if not enabled():
            abort(404)

    def admin(session=False):
        """session=True: a browser session only, never an API key (the ZIP import)."""
        signed_in()
        if not g.user["is_admin"]:
            raise DocumentError("Administrator access required.", 403)
        if g.via_key and session:
            raise DocumentError("Importing documents needs a signed-in browser.", 403)
        if g.via_key and g.key_scopes is None:  # scoped keys were checked against their scopes in require_login
            raise DocumentError("Managing documents needs a signed-in browser or an API key with a documents "
                                "scope.", 403)

    def document_row(cid, doc_id):
        row = cid.execute(DOCUMENT_SQL + " WHERE d.id=?", (doc_id,)).fetchone()
        if row is None or not can_see(cid, row, g.user):
            raise DocumentError("No such document.", 404)
        return row

    @app.get("/documents")
    def documents_page():
        if not enabled():
            abort(404)
        return send_from_directory(pages_dir, "documents.html")

    @app.get("/api/documents")
    def list_documents():
        signed_in()
        cid = connection()
        intro = cid.execute("SELECT intro FROM document_settings WHERE id=1").fetchone()
        docs = [document_json(cid, r) for r in cid.execute(DOCUMENT_SQL + " ORDER BY d.sort_order, d.title")
                if can_see(cid, r, g.user)]
        groups = [dict(r) for r in cid.execute(
            "SELECT id, name, description, sort_order FROM document_groups ORDER BY sort_order, name")]
        out = {"intro": intro["intro"] if intro else "", "groups": groups, "documents": docs,
               "qualifications": own_qualifications(cid, g.user["id"]), "can_edit": bool(g.user["is_admin"])}
        if g.user["is_admin"]:
            # inactive types too: a document may still be limited to one, and its edit dialog must keep that
            out["types"] = [dict(r) for r in cid.execute(
                "SELECT id, name, active, grp FROM qualification_types ORDER BY sort_order, name")]
            out["profiles"] = profiles.enabled()
            out["roles"] = [dict(r) for r in cid.execute("SELECT id, name FROM profile_roles ORDER BY sort_order, name")]
            out["max_bytes"] = MAX_BYTES
        return jsonify(out)

    def send(doc_id, inline):
        signed_in()
        row = document_row(connection(), doc_id)
        path = folder() / row["stored_path"]
        if problem := storage.stored_file_problem(path):
            app.logger.error("Missing document file for document %s (%s): %s", doc_id, path, problem)
            raise DocumentError(storage.UNAVAILABLE, 503)
        mimetype = storage.view_type(row["filename"]) if inline else "application/octet-stream"
        if not mimetype:
            raise DocumentError("This file type cannot be viewed in the browser; download it instead.", 415)
        headers = {"Content-Disposition": f'{"inline" if inline else "attachment"}; filename="{row["filename"]}"',
                   "Content-Length": str(row["size_bytes"]), "Cache-Control": "private, no-store",
                   "X-Content-Type-Options": "nosniff"}
        if not (inline and mimetype == "application/pdf"):
            headers["Content-Security-Policy"] = "sandbox; default-src 'none'" + ("; img-src 'self'" if inline else "")
        return Response(storage.chunks(path, bool(row["compressed"])), mimetype=mimetype, headers=headers)

    @app.get("/api/documents/<int:doc_id>/view")
    def view_document(doc_id):
        return send(doc_id, inline=True)

    @app.get("/api/documents/<int:doc_id>/download")
    def download_document(doc_id):
        return send(doc_id, inline=False)

    @app.put("/api/admin/documents/intro")
    def save_intro():
        admin()
        text = clip((request.get_json(silent=True) or {}).get("intro"), MAX_INTRO, "The text", required=False)
        cid = connection()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            cid.execute("INSERT INTO document_settings(id,intro) VALUES (1,?)"
                        " ON CONFLICT(id) DO UPDATE SET intro=excluded.intro", (text,))
        return jsonify(ok=True)

    def group_fields(body):
        order = body.get("sort_order", 0)
        if type(order) is not int:
            raise DocumentError("sort_order must be a whole number.")
        return (clip(body.get("name"), 80, "A name"),
                clip(body.get("description"), MAX_TEXT, "The description", required=False), order)

    @app.post("/api/admin/document-groups")
    def add_group():
        admin()
        fields = group_fields(request.get_json(silent=True) or {})
        cid = connection()
        try:
            with db.write_lock, cid:
                cid.execute("BEGIN IMMEDIATE")
                gid = cid.execute("INSERT INTO document_groups(name,description,sort_order) VALUES (?,?,?)",
                                  fields).lastrowid
        except sqlite3.IntegrityError as exc:
            raise DocumentError("A group with that name already exists.", 409) from exc
        return jsonify(ok=True, id=gid), 201

    @app.put("/api/admin/document-groups/<int:group_id>")
    def edit_group(group_id):
        admin()
        fields = group_fields(request.get_json(silent=True) or {})
        cid = connection()
        try:
            with db.write_lock, cid:
                cid.execute("BEGIN IMMEDIATE")
                if not cid.execute("UPDATE document_groups SET name=?,description=?,sort_order=? WHERE id=?",
                                   (*fields, group_id)).rowcount:
                    raise DocumentError("No such group.", 404)
        except sqlite3.IntegrityError as exc:
            raise DocumentError("A group with that name already exists.", 409) from exc
        return jsonify(ok=True)

    @app.delete("/api/admin/document-groups/<int:group_id>")
    def delete_group(group_id):
        admin()
        cid = connection()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            if cid.execute("SELECT 1 FROM documents WHERE group_id=?", (group_id,)).fetchone():
                raise DocumentError("This group still holds documents; move or delete them first.", 409)
            if not cid.execute("DELETE FROM document_groups WHERE id=?", (group_id,)).rowcount:
                raise DocumentError("No such group.", 404)
        return jsonify(ok=True)

    def id_list(cid, values, table, label):
        out = []
        for value in values:
            item = optional_id(cid, value, table, label)
            if item is not None and item not in out:
                out.append(item)
        return out

    def document_fields(cid, body, roles, types):
        """(title, description, group_id, admin_only, roles_limited, sort_order, valid_from, valid_until), the role ids
        and the qualification type ids.
        roles_limited set with no roles left (for example all removed from the profile lists) means: only admins."""
        order = body.get("sort_order", 0)
        try:
            order = int(order)
        except (TypeError, ValueError):
            raise DocumentError("sort_order must be a whole number.") from None
        role_list = id_list(cid, roles, "profile_roles", "role")
        return (clip(body.get("title"), 120, "A title"),
                clip(body.get("description"), MAX_TEXT, "The description", required=False),
                optional_id(cid, body.get("group_id"), "document_groups", "group"),
                flag(body.get("admin_only")), int(flag(body.get("roles_limited")) or bool(role_list)), order,
                *validity(body)), role_list, id_list(cid, types, "qualification_types", "qualification")

    def flag(value):
        return int(str(value).lower() in ("1", "true"))

    def set_limits(cid, doc_id, role_list, type_list):
        cid.execute("DELETE FROM document_profile_roles WHERE document_id=?", (doc_id,))
        cid.executemany("INSERT INTO document_profile_roles(document_id, role_id) VALUES (?,?)",
                        [(doc_id, r) for r in role_list])
        cid.execute("DELETE FROM document_qualification_types WHERE document_id=?", (doc_id,))
        cid.executemany("INSERT INTO document_qualification_types(document_id, type_id) VALUES (?,?)",
                        [(doc_id, t) for t in type_list])

    def store_upload(upload):
        """Saves an uploaded file in <LOG_DIR>/documents: (filename, stored name, compressed, size, sha256)."""
        if upload is None or not upload.filename:
            raise DocumentError("Choose a file.")
        filename = Path(upload.filename.replace("\\", "/")).name.replace('"', "")[:200]
        if not filename:
            raise DocumentError("The file needs a name.")
        folder().mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            staged, compressed, size, _, sha256 = storage.save_attachment(upload.stream, folder(), MAX_BYTES)
        except ValueError as exc:
            raise DocumentError(str(exc), 413 if "limit" in str(exc) else 400) from exc
        stored = uuid.uuid4().hex + (".gz" if compressed else "")
        os.replace(staged, folder() / stored)
        return filename, stored, int(compressed), size, sha256

    def utc_now():
        return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    @app.post("/api/admin/documents")
    def add_document():
        """Multipart form: file, title, description, group_id, type_ids (repeated), admin_only, roles_limited, role_ids
        (repeated), sort_order, valid_from, valid_until."""
        admin()
        if "type_id" in request.form:
            raise DocumentError("type_id is replaced by type_ids (repeated).")
        cid = connection()
        fields, role_list, type_list = document_fields(cid, request.form, request.form.getlist("role_ids"),
                                                       request.form.getlist("type_ids"))
        filename, stored, compressed, size, sha256 = store_upload(request.files.get("file"))
        try:
            with db.write_lock, cid:
                cid.execute("BEGIN IMMEDIATE")
                did = cid.execute(
                    "INSERT INTO documents(title,description,group_id,admin_only,roles_limited,sort_order,"
                    "valid_from,valid_until,filename,stored_path,compressed,size_bytes,sha256,uploaded_by,uploaded_at)"
                    " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (*fields, filename, stored, compressed, size, sha256, g.user["id"], utc_now())).lastrowid
                set_limits(cid, did, role_list, type_list)
        except Exception:
            (folder() / stored).unlink(missing_ok=True)
            raise
        return jsonify(ok=True, id=did), 201

    @app.put("/api/admin/documents/<int:doc_id>")
    def edit_document(doc_id):
        admin()
        cid = connection()
        body = request.get_json(silent=True) or {}
        if "type_id" in body:
            raise DocumentError("type_id is replaced by type_ids (a list).")
        roles, types = body.get("role_ids") or [], body.get("type_ids") or []
        if not isinstance(roles, list) or not isinstance(types, list):
            raise DocumentError("role_ids and type_ids must be lists.")
        fields, role_list, type_list = document_fields(cid, body, roles, types)
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            if not cid.execute("SELECT 1 FROM documents WHERE id=?", (doc_id,)).fetchone():
                raise DocumentError("No such document.", 404)
            cid.execute("UPDATE documents SET title=?,description=?,group_id=?,admin_only=?,roles_limited=?,"
                        "sort_order=?,valid_from=?,valid_until=? WHERE id=?", (*fields, doc_id))
            set_limits(cid, doc_id, role_list, type_list)
        return jsonify(ok=True)

    @app.post("/api/admin/documents/<int:doc_id>/file")
    def replace_document_file(doc_id):
        """Multipart form: file, optional valid_from and valid_until. Replaces the file (for example a renewed
        certificate); sent dates replace the old ones, the rest stays."""
        admin()
        cid = connection()
        dates = {k: v for k, v in zip(("valid_from", "valid_until"), validity(request.form)) if k in request.form}
        if not cid.execute("SELECT 1 FROM documents WHERE id=?", (doc_id,)).fetchone():
            raise DocumentError("No such document.", 404)
        filename, stored, compressed, size, sha256 = store_upload(request.files.get("file"))
        try:
            with db.write_lock, cid:
                cid.execute("BEGIN IMMEDIATE")
                old = cid.execute("SELECT stored_path FROM documents WHERE id=?", (doc_id,)).fetchone()
                if old is None:
                    raise DocumentError("No such document.", 404)
                cid.execute("UPDATE documents SET filename=?,stored_path=?,compressed=?,size_bytes=?,sha256=?,"
                            "uploaded_by=?,uploaded_at=? WHERE id=?",
                            (filename, stored, compressed, size, sha256, g.user["id"], utc_now(), doc_id))
                for col, value in dates.items():  # column names from the fixed tuple above
                    cid.execute(f"UPDATE documents SET {col}=? WHERE id=?", (value, doc_id))
                start, until = cid.execute("SELECT valid_from, valid_until FROM documents WHERE id=?",
                                           (doc_id,)).fetchone()
                if start and until and start > until:
                    raise DocumentError("Valid from must be on or before Valid until.")
        except Exception:
            (folder() / stored).unlink(missing_ok=True)
            raise
        (folder() / old["stored_path"]).unlink(missing_ok=True)
        return jsonify(ok=True)

    @app.delete("/api/admin/documents/<int:doc_id>")
    def delete_document(doc_id):
        admin()
        cid = connection()
        with db.write_lock, cid:
            cid.execute("BEGIN IMMEDIATE")
            row = cid.execute("SELECT stored_path FROM documents WHERE id=?", (doc_id,)).fetchone()
            if row is None:
                raise DocumentError("No such document.", 404)
            cid.execute("DELETE FROM documents WHERE id=?", (doc_id,))
        (folder() / row["stored_path"]).unlink(missing_ok=True)
        return jsonify(ok=True)

    @app.get("/api/admin/documents/import/template")
    def document_import_template():
        admin(session=True)
        return Response(document_import.TEMPLATE, mimetype="text/csv", headers={
            "Content-Disposition": 'attachment; filename="manifest.csv"', "Cache-Control": "private, no-store"})

    @app.post("/api/admin/documents/import")
    def document_import_preview():
        """Multipart form: file, a ZIP with manifest.csv and the files. Returns the checked rows and a token."""
        admin(session=True)
        limit = qualification_import.MAX_UPLOAD_BYTES
        request.max_content_length = limit + 2**20
        upload = request.files.get("file")
        if upload is None or not upload.filename:
            raise DocumentError("Choose a ZIP that contains manifest.csv and the files.")
        raw = upload.stream.read(limit + 1)
        if len(raw) > limit:
            raise DocumentError(f"The ZIP can be at most {limit // 2**20} MiB.", 413)
        return jsonify(document_import.store_preview(app, connection(), upload.filename, raw))

    @app.post("/api/admin/documents/import/commit")
    def document_import_commit():
        admin(session=True)
        token = (request.get_json(silent=True) or {}).get("token")
        if not isinstance(token, str):
            raise DocumentError("Upload the ZIP again to preview it.")
        return jsonify(document_import.commit(app, connection(), token, folder(), utc_now())), 201

    @app.errorhandler(DocumentError)
    def document_error(exc):
        return jsonify(error=str(exc)), exc.status
