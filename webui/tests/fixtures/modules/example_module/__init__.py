"""A minimal optional module (LOGDB_MODULES) for the tests; also a starting point for a real one (TECHNICAL.md, Modules)."""
from flask import jsonify, request

LOGDB_API = 1
LOGDB_SCOPES = ["example"]  # an admin role of this module, granted by an administrator (Module admins)
LOGDB_KEY_SCOPES = {"example:queue": "read and answer the example queue"}  # API keys for holders of that role
AUDIT = []  # the module's own audit rows (a real module keeps them in a table)


def register(core):
    bp = core.blueprint()
    core.migration("1-notes", "CREATE TABLE IF NOT EXISTS example_module_notes ("
                              " id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), text TEXT NOT NULL)")
    core.nav("/example", "Example")
    core.nav("/example/admin", "Example admin", place="directory", admin=True)

    @bp.get("/example")
    def page():
        return core.page("example.html")

    @bp.get("/api/example/notes")
    def notes():
        rows = core.conn().execute("SELECT text FROM example_module_notes WHERE user_id=? ORDER BY id",
                                   (core.user()["id"],)).fetchall()
        return jsonify(notes=[r["text"] for r in rows])

    @bp.post("/api/example/notes")
    def add_note():
        con = core.conn()
        with core.write_lock:
            con.execute("INSERT INTO example_module_notes(user_id, text) VALUES (?,?)",
                        (core.user()["id"], str((request.get_json(silent=True) or {}).get("text", ""))[:200]))
            con.commit()
        return jsonify(ok=True)

    @bp.get("/api/example/flights/<int:flight_id>/files")
    def flight_files(flight_id):
        return jsonify(files=[[row["filename"], core.read_file(row).decode()] for row in core.flight_files(flight_id)])

    core.nav("/example/scoped", "Example scoped", visible=lambda user, con: core.has_scope("example", user))

    def waiting(con, user):  # in the People approval queue for holders of the scope: decided elsewhere, read-only
        if not core.has_scope("example", user):
            return []
        return [{"key": "7", "kind": "example", "label": "Example", "person": "pic", "user_id": 2, "what": "Example 7",
                 "detail": "for testing", "submitted_at": "2026-01-02T03:04:05Z", "href": "/example/7",
                 "hint": "Decided with a command"},
                {"key": "8", "kind": "example", "label": "Example", "person": "pic", "what": "Elsewhere",
                 "href": "https://example.org/8"}]  # not a page of this site: left out
    core.on("approval_queue", waiting)

    @bp.get("/api/example/scoped")
    def scoped():
        core.require_scope("example")
        return jsonify(ok=True)

    @bp.route("/api/example/queue", methods=["GET", "POST"])
    def queue():  # for scripts: only a key with the scope example:queue
        return jsonify(user=core.user()["id"], role=core.has_scope("example"))
    core.key_route("queue", "example:queue")

    @bp.get("/example/step")
    def step():  # part of filling in the profile (Core.profile_step)
        return core.page("example.html")
    core.profile_step("step")

    core.audit_area("Example")  # its area of the Audit log: its own rows and its routes' admin changes
    core.on("audit", lambda con, since, person: [r for r in AUDIT if (not since or r["at"] >= since)
                                                 and person in (None, r["who_id"])])

    @bp.post("/api/example/admin/<kind>")
    def admin_change(kind):
        core.require_admin()
        user = core.user()
        if kind == "own":  # written to the module's own rows: no plain row of the request too
            AUDIT.append(dict(seq=len(AUDIT) + 1, at=core.now(), who="Admin", who_id=user["id"], action="Synced",
                              target="team", result="refused", detail="daily limit"))
            core.audited()
        return jsonify(ok=True)

    @bp.get("/api/example/admin")
    def admin_only():
        core.require_admin()
        return jsonify(ok=True)

    # a Home message that two parts fill (as two modules would), closed for good per person
    core.on("home_messages", lambda con, user: [{"id": "example-setup", "title": "Set up your {topics}", "topic": "notes",
                                                 "html": "<p>Write a note.</p>",
                                                 "actions": [{"label": "Notes", "href": "/example"},
                                                             {"label": "Write", "href": "/example/new", "primary": True}]}])
    core.on("home_messages", lambda con, user: [
        {"id": "example-setup", "topic": "role", "html": "<p>Ask for the role.</p>",
         "actions": [{"label": "Ask", "href": "/example/ask"}, {"label": "Notes", "href": "/example"},
                     {"label": "Elsewhere", "href": "https://example.org"}]},
        {"id": "welcome", "title": "Not a module's"}])  # a base message's id: left out
