"""The documents of one aircraft: its manual, insurance, registration. General documents are on Documents
(documents/documents.py); photos and reports of maintenance are files of a technical log entry."""
from flask import abort, g, jsonify, request

from core import db
from fleet import aircraft_shared as shared
from fleet.aircraft_shared import AircraftError, answers_errors
import web

routes = web.Routes()


@routes.get("/api/drones/<int:drone_id>/documents")
def drone_documents(drone_id):
    con = web.conn()
    drone = shared.visible_drone(con, drone_id)
    rows = con.execute("SELECT d.*, COALESCE(u.display_name, u.username) AS by_name FROM drone_documents d"
                       " LEFT JOIN users u ON u.id=d.uploaded_by WHERE d.drone_id=? ORDER BY d.title COLLATE NOCASE",
                       (drone_id,))
    documents = [dict(shared.file_payload(row, f"/api/drone-documents/{row['id']}"), title=row["title"],
                      valid_until=row["valid_until"], uploaded_at=row["uploaded_at"], by=row["by_name"])
                 for row in rows]
    return jsonify(documents=documents, can_edit=shared.can_edit(con, drone))


def document_fields():
    return (shared.text_field(request.form.get("title"), "The title", 160),
            shared.date_field(request.form.get("valid_until"), "Valid until"))


def uploaded_file():
    uploaded = request.files.get("file")
    return shared.store_upload(uploaded) if uploaded and uploaded.filename else None


@routes.post("/api/drones/<int:drone_id>/documents")
@answers_errors
def add_drone_document(drone_id):
    """Form: title, valid_until and file."""
    con = web.conn()
    shared.drone_to_change(con, drone_id, shared.can_edit)
    shared.limit_upload()
    title, valid_until = document_fields()
    stored = uploaded_file()
    if stored is None:
        raise AircraftError("Choose a file.")
    values = dict(stored, drone_id=drone_id, title=title, valid_until=valid_until, uploaded_by=g.user["id"],
                  uploaded_at=web.now())
    try:
        with db.write_lock, con:
            con.execute(f"INSERT INTO drone_documents({','.join(values)}) VALUES ({','.join('?' * len(values))})",
                        tuple(values.values()))
    except Exception:
        shared.drop_files([stored["stored_path"]])
        raise
    return jsonify(ok=True), 201


def document_row(con, document_id):
    row = con.execute("SELECT * FROM drone_documents WHERE id=?", (document_id,)).fetchone()
    if row is None:
        abort(404)
    return row


@routes.put("/api/drone-documents/<int:document_id>")
@answers_errors
def edit_drone_document(document_id):
    """Form: title, valid_until and, to replace it, file."""
    con = web.conn()
    row = document_row(con, document_id)
    shared.drone_to_change(con, row["drone_id"], shared.can_edit)
    shared.limit_upload()
    title, valid_until = document_fields()
    stored = uploaded_file()
    values = dict(title=title, valid_until=valid_until)
    if stored:
        values.update(stored, uploaded_by=g.user["id"], uploaded_at=web.now())
    try:
        with db.write_lock, con:
            con.execute(f"UPDATE drone_documents SET {','.join(f'{column}=?' for column in values)} WHERE id=?",
                        (*values.values(), document_id))
    except Exception:
        shared.drop_files([stored["stored_path"]] if stored else [])
        raise
    shared.drop_files([row["stored_path"]] if stored else [])
    return jsonify(ok=True)


@routes.delete("/api/drone-documents/<int:document_id>")
def delete_drone_document(document_id):
    con = web.conn()
    row = document_row(con, document_id)
    shared.drone_to_change(con, row["drone_id"], shared.can_edit)
    with db.write_lock, con:
        con.execute("DELETE FROM drone_documents WHERE id=?", (document_id,))
    shared.drop_files([row["stored_path"]])
    return jsonify(ok=True)


def send_document(document_id, inline):
    con = web.conn()
    row = document_row(con, document_id)
    shared.visible_drone(con, row["drone_id"])
    return shared.send_file(row, inline)


@routes.get("/api/drone-documents/<int:document_id>/view")
@answers_errors
def view_drone_document(document_id):
    return send_document(document_id, inline=True)


@routes.get("/api/drone-documents/<int:document_id>/download")
@answers_errors
def download_drone_document(document_id):
    return send_document(document_id, inline=False)
