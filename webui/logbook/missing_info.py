"""Administrators: every flight that misses its pre-flight inspection, its date or location, or a registered aircraft.
Home shows the ones still open ADMIN_DAYS days later (summary); the Logbook's filter Missing ▾ lists them all
(static/logbook-missing.js). What counts as missing is decided by the pre-flight rules in app.py, incomplete.py and
unregistered.py.

app.py adds the route (web.Routes).
"""
from flask import abort, g, jsonify

from logbook import incomplete, unregistered
from logbook.incomplete import ADMIN_DAYS
import web

routes = web.Routes()


def overdue(con):
    """{what is missing: [(logbook row, {uploader ids})]} still open ADMIN_DAYS days later, as long as their PIC and
    uploaders are asked about them."""
    return dict(
        preflight=web.app_py.preflight_open(con, ADMIN_DAYS),
        incomplete=[(row, uploaders) for row, uploaders, _, _ in incomplete.everyones(con, ADMIN_DAYS)],
        unregistered=[(row, uploaders) for row, _, uploaders in unregistered.open_entries(con, ADMIN_DAYS)])


def summary(con):
    """For administrators' Home, per kind: the number of flights and the names of their PICs and uploaders."""
    if not g.user["is_admin"]:
        return None
    names = dict(con.execute("SELECT id, COALESCE(display_name, username) FROM users").fetchall())
    out = {}
    for kind, entries in overdue(con).items():
        people = set()
        for row, uploaders in entries:
            pic = (row.get("pic_user") or {}).get("id")
            people |= {names[uid] for uid in uploaders | {pic} if uid in names}
            if not pic and row.get("pic"):  # a PIC written in the log but not linked to an account
                people.add(row["pic"])
        out[kind] = dict(flights=len(entries), days=ADMIN_DAYS, names=sorted(people, key=str.lower))
    return out


@routes.get("/api/logbook/missing")
def missing_flights():
    """Flight ids per kind: all of them, however old, and those on administrators' Home."""
    web.session_required()
    if not g.user["is_admin"]:
        abort(403)
    con = web.conn()
    rows = [r for r in web.app_py.logbook_rows(copy=False) if r["source_type"] == "telemetry"]
    everything = dict(
        preflight=[r for r in rows if r.get("preflight") is None],
        incomplete=[row for row, _, _, _ in incomplete.everyones(con, location_days=None)],
        unregistered=[r for r in rows if r.get("unregistered")])
    ids = lambda found: [row["flight_id"] for row in found]  # noqa: E731
    return jsonify(days=ADMIN_DAYS, all={kind: ids(found) for kind, found in everything.items()},
                   overdue={kind: ids([row for row, _ in entries]) for kind, entries in overdue(con).items()})
