"""A minimal optional module (LOGDB_MODULES) for the tests; also a starting point for a real one (TECHNICAL.md, Modules)."""
from flask import jsonify, request

LOGDB_API = 1
LOGDB_SCOPES = ["example"]  # an admin role of this module, granted by an administrator (Module admins)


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

    core.nav("/example/scoped", "Example scoped", visible=lambda user, con: core.has_scope("example", user))

    @bp.get("/api/example/scoped")
    def scoped():
        core.require_scope("example")
        return jsonify(ok=True)

    @bp.get("/example/step")
    def step():  # part of filling in the profile (Core.profile_step)
        return core.page("example.html")
    core.profile_step("step")

    @bp.get("/api/example/admin")
    def admin_only():
        core.require_admin()
        return jsonify(ok=True)
