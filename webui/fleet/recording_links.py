"""Linking a recording (an aircraft in a log) to a fleet aircraft by hand, also through a request for a new aircraft:
the request remembers the flights it is for and links them once it is approved."""
import json

import web

MAX_REQUEST_FLIGHTS = 20


def recordings(con, flight_ids):
    """{flight id: {log_id, ac_id, board}}; board is None when it is unknown, simulated, already linked to an aircraft or
    excluded from matching."""
    out = {}
    for i in range(0, len(flight_ids), 500):
        chunk = flight_ids[i:i + 500]
        marks = ",".join("?" * len(chunk))
        for r in con.execute(
                "SELECT f.id, a.log_id, a.ac_id, a.mcu_uid, a.simulation, b.mcu_uid IS NOT NULL AS decided FROM flights f"
                " JOIN aircraft a ON a.id=f.aircraft_id LEFT JOIN drone_boards b ON b.mcu_uid=a.mcu_uid"
                f" WHERE f.id IN ({marks})", chunk):
            simulated = (json.loads(r["simulation"] or "{}") or {}).get("detected")
            board = None if simulated or r["decided"] else r["mcu_uid"] or None
            out[r["id"]] = dict(log_id=r["log_id"], ac_id=r["ac_id"], board=board)
    return out


def link(con, log_id, ac_id, drone_id, learn_board=True):
    """Assign a recording to a fleet aircraft by hand (None: clear it, its name decides again). Without learn_board its
    autopilot board says nothing about other recordings. The caller commits."""
    con.execute("DELETE FROM log_aircraft_links WHERE log_id=? AND ac_id=?", (log_id, ac_id))
    if drone_id is not None:
        con.execute("INSERT INTO log_aircraft_links(log_id, ac_id, drone_id, learn_board) VALUES (?,?,?,?)",
                    (log_id, ac_id, drone_id, int(learn_board)))
    web.app_py.link_log_aircraft(con, log_id, ac_id=ac_id)


# ---- A requested aircraft

def requested_flights(con, body):
    """({(log id, ac_id)}, learn the board) of the flight_ids and same_board of an aircraft request; ValueError unless
    this person may change those flights."""
    ids = body.get("flight_ids", [])
    same_board = body.get("same_board", True)
    if not isinstance(ids, list) or len(ids) > MAX_REQUEST_FLIGHTS or any(type(i) is not int for i in ids):
        raise ValueError(f"flight_ids must be a list of at most {MAX_REQUEST_FLIGHTS} flight numbers")
    if not isinstance(same_board, bool):
        raise ValueError("same_board must be true or false")
    if any(web.app_py.visible_editable_flight(con, i)[1] for i in ids):
        raise ValueError("you cannot change the aircraft of this flight")
    return {(r["log_id"], r["ac_id"]) for r in recordings(con, ids).values()}, same_board


def remember_request(con, request_id, wanted, learn_board):
    con.executemany("INSERT INTO drone_request_recordings(request_id, log_id, ac_id, learn_board) VALUES (?,?,?,?)",
                    [(request_id, log_id, ac_id, int(learn_board)) for log_id, ac_id in sorted(wanted)])


def waiting(con):
    """{(log id, ac_id)} of the recordings that wait for a requested aircraft."""
    return {tuple(r) for r in con.execute("SELECT log_id, ac_id FROM drone_request_recordings")}


def link_requested(con, request_id, drone_id):
    """The request is approved: link its recordings to the new aircraft, except one that got an aircraft by now. Returns
    whether any was linked. The caller commits."""
    rows = con.execute(
        "SELECT DISTINCT q.log_id, q.ac_id, q.learn_board FROM drone_request_recordings q JOIN aircraft a"
        " ON a.log_id=q.log_id AND a.ac_id=q.ac_id WHERE q.request_id=? AND a.drone_id IS NULL", (request_id,)).fetchall()
    for r in rows:
        link(con, r["log_id"], r["ac_id"], drone_id, r["learn_board"])
    return bool(rows)
