"""Paper records: the pages and API for flights logged on paper (historical.py holds the rules).

app.py adds the routes (web.Routes).
"""
import csv
import io
import os
import uuid

from flask import Response, current_app, g, jsonify, request

from logbook import attachments
from catalogs import categories
from catalogs import choices
from core import db
from logbook import historical
from logbook import links
from catalogs import operators
from core import retention
from core import storage
from logbook import tags
import web
from core.config import env_int

routes = web.Routes()


@routes.get("/historical/new")
@routes.get("/historical/<int:record_id>")
def historical_page(record_id=None):
    return web.send_page("historical.html")


@routes.get("/api/historical/options")
def historical_options():
    con = web.conn()
    projects = [dict(r) for r in con.execute("SELECT id,name FROM projects WHERE archived_at IS NULL ORDER BY name")
                if historical.can_edit(con, g.user, r["id"])]
    # These are reference catalogs, like the existing crew menus; no flight details are exposed.
    return jsonify(projects=projects,
                   aircraft=[dict(r) for r in con.execute("SELECT id,name,unique_id,status FROM drones ORDER BY name")],
                   people=[dict(r) for r in con.execute(
                       "SELECT id,username,COALESCE(display_name,username) AS name FROM users ORDER BY username")],
                   places=[dict(r) for r in con.execute("SELECT id,name,indoor FROM places ORDER BY name")],
                   operators=operators.catalog(con), authorisations=categories.catalog(con),
                   categories=categories.CATEGORIES)


@routes.get("/api/historical/template")
def historical_template():
    web.admin_required()
    return Response(",".join(historical.COLUMNS) + "\n", mimetype="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="historical-flights.csv"'})


def set_record_tags(con, record_id, body):
    """The tags of a paper record from its form ({"tags": [names]}), when sent (tags.py)."""
    if isinstance(body, dict) and "tags" in body:
        try:
            tags.change(con, "flight_records", record_id, replace=tags.resolve(con, body["tags"], g.user["id"], web.now()))
        except tags.TagError as exc:
            raise historical.RecordError(str(exc), exc.status) from None


def check_record_choice(con, values, row=None):
    """A paper record's operator or category, when new or changed, must be one the editor and its PIC may choose."""
    choice = {}
    if row is None or values.get("operator_id") != row["operator_id"]:
        choice["operator_id"] = values.get("operator_id")
    if row is None or (values.get("category"), values.get("authorisation_id")) != (row["category"], row["authorisation_id"]):
        choice.update(category=values.get("category"), authorisation_id=values.get("authorisation_id"))
    try:
        choices.check(con, g.user, values.get("pic_user_id"), **choice)
    except choices.ChoiceError as exc:
        raise historical.RecordError(str(exc), exc.status) from None


@routes.post("/api/historical")
def create_historical():
    # API keys may add paper records (scripted transcription of old logbooks); changing and deleting
    # them stays browser-only, like key and account management
    con = web.conn()
    try:
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            values = historical.validate(con, g.user, request.get_json(silent=True))
            historical.check_aircraft(con, g.user, values)
            historical.require_preflight(con, values)
            check_record_choice(con, values)
            record_id = historical.store(con, values, g.user["id"], web.now())
            set_record_tags(con, record_id, request.get_json(silent=True))
            links.auto_link(con, web.now())
        return jsonify(id=record_id), 201
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@routes.route("/api/historical/<int:record_id>", methods=["GET", "PUT", "DELETE"])
def historical_record(record_id):
    con = web.conn()
    try:
        row = historical.visible(con, g.user, record_id)
        editable = historical.can_edit(con, g.user, row["project_id"])
        if request.method in ("GET", "HEAD"):
            record = dict(row)
            record["project_name"] = con.execute("SELECT name FROM projects WHERE id=?", (row["project_id"],)).fetchone()["name"]
            names = tags.names(con)
            record["tags"] = sorted((names[i][0] for i in tags.ids_of(row["tags"]) if i in names), key=str.casefold)
            record["kept_until"] = retention.while_kept(retention.kept_until(row["date"], env_int("RETENTION_YEARS")))
            return jsonify(record=record, can_edit=editable, can_delete=historical.can_delete(con, g.user, row["project_id"]),
                           is_admin=bool(g.user["is_admin"]))
        web.session_required()
        with db.write_lock:
            with con:
                con.execute("BEGIN IMMEDIATE")
                row = historical.visible(con, g.user, record_id)
                if not historical.can_edit(con, g.user, row["project_id"]):
                    raise historical.RecordError("Edit access to the project is required to change this record.", 403)
                if request.method == "DELETE" and not historical.can_delete(con, g.user, row["project_id"]):
                    raise historical.RecordError("Full project access is required to delete this record.", 403)
                values = historical.validate(con, g.user, request.get_json(silent=True)) if request.method == "PUT" else None
                if request.method == "DELETE":
                    try:  # flight records are kept for RETENTION_YEARS (retention.py)
                        reason = retention.check_delete(retention.kept_until(row["date"], env_int("RETENTION_YEARS")),
                                                        g.user, request.get_json(silent=True))
                    except retention.RetentionError as exc:
                        return jsonify(error=str(exc), kept_until=exc.kept_until), exc.status
                    if reason:
                        retention.record_deletion(con, "paper", record_id, f"Paper record {record_id} ({row['date']})",
                                                  dict(row), reason, g.user, web.now())
                    con.execute("DELETE FROM flight_records WHERE id=?", (record_id,))
                else:
                    historical.check_aircraft(con, g.user, values, row)
                    check_record_choice(con, values, row)
                    historical.store(con, values, g.user["id"], web.now(), record_id)
                    set_record_tags(con, record_id, request.get_json(silent=True))
                    links.auto_link(con, web.now())
            if request.method == "DELETE":
                attachments.prune(con, web.STORAGE_DIR)
        return jsonify(ok=True)
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status


@routes.post("/api/historical/import")
def import_historical():
    web.admin_required()  # also with an admin's API key, for scripted imports of old logbooks
    upload = request.files.get("file")
    if upload is None:
        return jsonify(error="Choose a CSV file."), 400
    raw = upload.stream.read(1_000_001)
    if len(raw) > 1_000_000:
        return jsonify(error="CSV must be at most 1 MB."), 400
    filename = (upload.filename or "paper-records.csv").replace("\\", "/").split("/")[-1]
    if not filename or len(filename) > 255 or any(ord(c) < 32 or ord(c) == 127 for c in filename):
        return jsonify(error="Supply a CSV filename of at most 255 characters without control characters."), 400
    con = web.conn()
    staged = final = None
    committed = False
    try:
        if request.form.get("preview") == "1":
            # What an import would do: run it, including the automatic linking to logs, then roll it all back.
            with db.write_lock:
                con.execute("BEGIN IMMEDIATE")
                try:
                    records = historical.parse_csv(con, g.user, raw.decode("utf-8-sig"))
                    existing = {r["line"]: r["record_id"] for r in records}
                    historical.save_import(con, records, g.user["id"], web.now())
                    links.auto_link(con, web.now())
                    rows = [dict({k: r[k] for k in ("line", "action", "hidden", "changes", "label")},
                                 record_id=existing[r["line"]],
                                 logs=links.record_matches(con, r["record_id"]) if r["record_id"] else None)
                            for r in records]
                finally:
                    con.rollback()
            return jsonify(preview=True, rows=rows)
        attachment_id = None
        with db.write_lock, con:
            con.execute("BEGIN IMMEDIATE")
            records = historical.parse_csv(con, g.user, raw.decode("utf-8-sig"))
            written = historical.save_import(con, records, g.user["id"], web.now())
            links.auto_link(con, web.now())
            if written:  # the source CSV is linked to every record it created or changed
                staged, compressed, size, stored, sha = storage.save_attachment(
                    io.BytesIO(raw), web.STORAGE_DIR / ".incoming-attachments", 1_000_000)
                relative = f"attachments/{uuid.uuid4().hex}" + (".gz" if compressed else ".bin")
                final = web.STORAGE_DIR / relative
                final.parent.mkdir(parents=True, exist_ok=True)
                os.replace(staged, final)
                attachment_id = con.execute(
                    "INSERT INTO attachments(filename,description,path,compressed,size_bytes,stored_bytes,sha256,"
                    " uploaded_by,uploaded_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (filename, "Original paper-record CSV import", relative, int(compressed), size, stored, sha,
                     g.user["id"], web.now())).lastrowid
                attachments.add_links(con, attachment_id, [dict(kind="paper", id=identity) for identity in written])
        committed = True
        by_action = {a: [r for r in records if r["action"] == a] for a in ("create", "update", "unchanged")}
        return jsonify(imported=len(by_action["create"]), updated=len(by_action["update"]),
                       unchanged=len(by_action["unchanged"]),
                       flights=sum(r["values"]["flight_count"] for r in by_action["create"]),
                       ids=[r["record_id"] for r in by_action["create"]],
                       updated_ids=[r["record_id"] for r in by_action["update"]],
                       unchanged_ids=[r["record_id"] for r in by_action["unchanged"]],
                       attachment_id=attachment_id), 201 if by_action["create"] else 200
    except historical.RecordError as exc:
        return jsonify(error=str(exc)), exc.status
    except (UnicodeError, csv.Error) as exc:
        return jsonify(error=f"Invalid UTF-8 CSV: {exc}"), 400
    except OSError:
        current_app.logger.exception("Could not store the original paper-record import CSV")
        return jsonify(error="Could not store the source CSV. No records were imported; retry or contact an administrator."), 503
    finally:
        if staged:
            staged.unlink(missing_ok=True)
        if final and not committed:
            final.unlink(missing_ok=True)
