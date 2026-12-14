"""The agenda's tables (bookings, Outdoor operations, SuperSaaS), its schema steps (core.migration, recorded in
module_migrations). They were created by db.py before the agenda was a module: the steps create nothing in a database
that has them already, and its once-only data fixes keep their names in data_migrations, so none runs twice.

The agenda's columns of places (bookable, max_height_m, flight_area, booking_*, supersaas_*) stay in db.py: the
locations of the base keep them.
"""
from core import db

TABLES = """
CREATE TABLE IF NOT EXISTS booking_things (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    place_id INTEGER REFERENCES places(id) ON DELETE SET NULL,
    type_id INTEGER REFERENCES qualification_types(id) ON DELETE SET NULL,  -- qualification needed, if any
    qualification_for TEXT NOT NULL DEFAULT 'booking' CHECK(qualification_for IN ('booking','viewing')),
    colour TEXT,                       -- #rrggbb for its bookings in the All view
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    needs_approval INTEGER NOT NULL DEFAULT 0 CHECK(needs_approval IN (0,1)),  -- bookings wait for an approver
    exclusive INTEGER NOT NULL DEFAULT 0 CHECK(exclusive IN (0,1)),  -- 1: bookings overlap only with a shared option
    kind TEXT CHECK(kind IN ('operations'))  -- NULL: an ordinary item; operations: the fixed Outdoor operations item
);
-- Who may book an item by qualification (Outdoor operations): holders of any listed type; needs_approval per type
CREATE TABLE IF NOT EXISTS booking_thing_rules (
    thing_id INTEGER NOT NULL REFERENCES booking_things(id) ON DELETE CASCADE,
    type_id INTEGER NOT NULL REFERENCES qualification_types(id) ON DELETE CASCADE,
    needs_approval INTEGER NOT NULL DEFAULT 0 CHECK(needs_approval IN (0,1)),
    PRIMARY KEY (thing_id, type_id)
);
-- Outdoor operations (operations.py): a booking of the operations item is a slot at a place, shared by teams
CREATE TABLE IF NOT EXISTS operation_slots (
    booking_id INTEGER PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
    place_id INTEGER NOT NULL REFERENCES places(id),
    -- external booking (places.booking_mode): how it was asked, its state and the external booking number
    external TEXT CHECK(external IN ('mail','supersaas')),
    external_status TEXT CHECK(external_status IN ('requested','booked')),
    external_ref TEXT,
    requested_at TEXT,
    book_by TEXT,                      -- local time it must be booked by (slot start minus the lead hours)
    booked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    booked_at TEXT,
    reminded_at TEXT,
    -- SuperSaaS: the blocks ticked in Plan flight, our bookings found there and the server's last try
    supersaas_blocks TEXT NOT NULL DEFAULT '[]',  -- JSON [{field, start, end}]
    supersaas_found TEXT NOT NULL DEFAULT '[]',   -- JSON [{id, field, start, end, status}]
    supersaas_checked_at TEXT,                    -- UTC time of the last look there
    supersaas_attempted TEXT,                     -- the blocks last tried (JSON): one try per change
    supersaas_error TEXT                          -- why the last try did not book everything
);
CREATE TABLE IF NOT EXISTS place_bookers (  -- who may book a SuperSaaS location (gets the shared login); admins always
    place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (place_id, user_id)
);
CREATE TABLE IF NOT EXISTS supersaas_cancels (  -- bookings there the server still has to cancel (slot moved or gone)
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    external_id INTEGER NOT NULL,
    start TEXT NOT NULL,
    created_at TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    booking_id INTEGER,                           -- the slot (S<id>) it was booked for, for the log
    field TEXT NOT NULL DEFAULT '',
    end TEXT
);
CREATE TABLE IF NOT EXISTS location_booking_log (  -- what the logbook did at locations booked elsewhere (Statistics, admins)
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,                     -- UTC
    place_id INTEGER REFERENCES places(id) ON DELETE SET NULL,
    booking_id INTEGER,                           -- the slot (S<id>); kept when the slot is gone
    action TEXT NOT NULL CHECK(action IN ('requested','booked','not_booked','cancelled','cancel_failed')),
    blocks TEXT NOT NULL DEFAULT '',              -- e.g. "21 Dec Testveld 8 08:30–12:30"
    refs TEXT NOT NULL DEFAULT '',                -- booking numbers there, or why it failed
    reason TEXT NOT NULL DEFAULT '',              -- why: plan approved, time changed, Try again, ...
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL  -- who caused it (none: the logbook by itself)
);
CREATE INDEX IF NOT EXISTS ix_location_booking_log_id ON location_booking_log(action, id);
CREATE TABLE IF NOT EXISTS operation_teams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    pic_id INTEGER NOT NULL REFERENCES users(id),
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    drone_id INTEGER REFERENCES drones(id) ON DELETE SET NULL,
    goal TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('approved','pending','rejected')),
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- set when an approver decided it
    decided_at TEXT,
    review_note TEXT,
    preparation TEXT,                  -- JSON: weather, checks and NOTAM check as they were when the team booked
    height_m INTEGER,                  -- planned maximum height (m)
    flight_area TEXT,                  -- planned flight area (flight geography), JSON [[lat,lon],...]
    buffer_m REAL,                     -- ground risk buffer width (m)
    buffer_method TEXT,                -- how buffer_m was set: '1:1' (= height)
    buffer_inside INTEGER CHECK(buffer_inside IN (0,1)),  -- the area with its buffer stays inside the location
    operator_id INTEGER REFERENCES operators(id),  -- chosen in Plan flight for its flights; NULL = from the PIC, project, location or own
    category TEXT,                     -- chosen in Plan flight (categories.py); NULL = from the project, location or date
    authorisation_id INTEGER REFERENCES authorisations(id)
);
CREATE INDEX IF NOT EXISTS ix_operation_teams ON operation_teams(booking_id);
-- Flights linked to (or kept out of) a team by hand; others match automatically by place, time and people/aircraft.
-- A flight is addressed like in flight_links (log, ac_id, parser flight number, takeoff time), which survives a re-parse.
CREATE TABLE IF NOT EXISTS operation_flight_links (
    team_id INTEGER NOT NULL REFERENCES operation_teams(id) ON DELETE CASCADE,
    log_id INTEGER NOT NULL REFERENCES logs(id) ON DELETE CASCADE,
    ac_id INTEGER NOT NULL,            -- -1 when the log has none
    flight_idx INTEGER NOT NULL,
    takeoff_utc TEXT,                  -- to notice a re-parse that numbered the flights differently
    decision TEXT NOT NULL CHECK(decision IN ('linked','unlinked')),
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at TEXT NOT NULL,
    PRIMARY KEY (team_id, log_id, ac_id, flight_idx)
);
CREATE INDEX IF NOT EXISTS ix_operation_flight_links ON operation_flight_links(log_id, ac_id, flight_idx);
CREATE TABLE IF NOT EXISTS operation_crew (
    team_id INTEGER NOT NULL REFERENCES operation_teams(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (team_id, user_id)
);
CREATE TABLE IF NOT EXISTS operation_projects (  -- the projects a team flies for (operation_teams.project_id is no longer used)
    team_id INTEGER NOT NULL REFERENCES operation_teams(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    PRIMARY KEY (team_id, project_id)
);
CREATE TABLE IF NOT EXISTS operation_drones (  -- the aircraft a team flies (operation_teams.drone_id is no longer used)
    team_id INTEGER NOT NULL REFERENCES operation_teams(id) ON DELETE CASCADE,
    drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
    PRIMARY KEY (team_id, drone_id)
);
CREATE TABLE IF NOT EXISTS booking_approvers (  -- besides administrators: who approves bookings of an item
    thing_id INTEGER NOT NULL REFERENCES booking_things(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (thing_id, user_id)
);
CREATE TABLE IF NOT EXISTS booking_flags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thing_id INTEGER NOT NULL REFERENCES booking_things(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    colour TEXT,                       -- #rrggbb for bookings with this flag
    blocks_overlap INTEGER NOT NULL DEFAULT 0 CHECK(blocks_overlap IN (0,1)),
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thing_id INTEGER NOT NULL REFERENCES booking_things(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    starts_at TEXT NOT NULL,           -- local wall-clock time, YYYY-MM-DDTHH:MM
    ends_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('approved','pending','rejected')),  -- needs_approval items
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at TEXT,
    review_note TEXT,                  -- the approver's reason when rejecting
    CHECK(ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS ix_bookings_time ON bookings(thing_id, starts_at, ends_at);
CREATE TABLE IF NOT EXISTS booking_flag_values (
    booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    flag_id INTEGER NOT NULL REFERENCES booking_flags(id) ON DELETE CASCADE,
    PRIMARY KEY (booking_id, flag_id)
);
CREATE TABLE IF NOT EXISTS calendar_tokens (  -- private calendar feed links (bookings.py), one per person
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);
"""

OPERATION_DRONES_FROM_TEAMS = ("INSERT OR IGNORE INTO operation_drones(team_id, drone_id)"
                               " SELECT o.id, o.drone_id FROM operation_teams o JOIN drones d ON d.id=o.drone_id")
OPERATION_PROJECTS_FROM_TEAMS = ("INSERT OR IGNORE INTO operation_projects(team_id, project_id)"
                                 " SELECT o.id, o.project_id FROM operation_teams o JOIN projects p ON p.id=o.project_id")

# Tables the logbook never reads (db.LOGBOOK_UNRELATED): writes to them leave the logbook cache alone.
LOGBOOK_UNRELATED = ("booking_things", "booking_thing_rules", "operation_projects", "booking_flags",
                     "booking_flag_values", "calendar_tokens", "location_booking_log", "supersaas_cancels")

# Every bookable item has a colour (its bookings, its tab's dot); a new one gets the first of these no item uses yet.
ITEM_COLOURS = ("#4493f8", "#2da44e", "#e5534b", "#f0883e", "#a371f7", "#db61a2", "#1f9eb3", "#c69026", "#768390")


def item_colour(con):
    used = {(r[0] or "").lower() for r in con.execute("SELECT colour FROM booking_things")}
    return next((c for c in ITEM_COLOURS if c not in used), ITEM_COLOURS[len(used) % len(ITEM_COLOURS)])


def add_columns(con, table, columns):
    have = {r[1] for r in con.execute(f"PRAGMA table_info({table})")}
    for column, ddl in columns:
        if column not in have:
            con.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def upgrade(con):
    """Databases from before a column was added (as db.py did at every start until the agenda became a module)."""
    add_columns(con, "booking_things", (
        ("needs_approval", "INTEGER NOT NULL DEFAULT 0 CHECK(needs_approval IN (0,1))"),
        ("exclusive", "INTEGER NOT NULL DEFAULT 0 CHECK(exclusive IN (0,1))"),  # bookings.check_overlap
        ("kind", "TEXT CHECK(kind IN ('operations'))")))
    add_columns(con, "bookings", (
        ("status", "TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('approved','pending','rejected'))"),
        ("decided_by", "INTEGER REFERENCES users(id) ON DELETE SET NULL"), ("decided_at", "TEXT"),
        ("review_note", "TEXT")))
    add_columns(con, "operation_slots", (
        ("external", "TEXT CHECK(external IN ('mail','supersaas'))"),
        ("external_status", "TEXT CHECK(external_status IN ('requested','booked'))"),
        ("external_ref", "TEXT"), ("requested_at", "TEXT"), ("book_by", "TEXT"),
        ("booked_by", "INTEGER REFERENCES users(id) ON DELETE SET NULL"), ("booked_at", "TEXT"),
        ("reminded_at", "TEXT"), ("supersaas_blocks", "TEXT NOT NULL DEFAULT '[]'"),
        ("supersaas_found", "TEXT NOT NULL DEFAULT '[]'"), ("supersaas_checked_at", "TEXT"),
        ("supersaas_attempted", "TEXT"), ("supersaas_error", "TEXT")))
    add_columns(con, "supersaas_cancels", (
        ("booking_id", "INTEGER"), ("field", "TEXT NOT NULL DEFAULT ''"), ("end", "TEXT")))
    add_columns(con, "operation_teams", (
        ("height_m", "INTEGER"), ("flight_area", "TEXT"), ("buffer_m", "REAL"), ("buffer_method", "TEXT"),
        ("buffer_inside", "INTEGER CHECK(buffer_inside IN (0,1))"),
        ("operator_id", "INTEGER REFERENCES operators(id)"), ("category", "TEXT"),
        ("authorisation_id", "INTEGER REFERENCES authorisations(id)")))
    # a team flies several aircraft (operation_drones) and for several projects (operation_projects); its one aircraft
    # and project from before move there (once: the names are those db.py used)
    db.run_once(con, "operation_drones_from_teams", OPERATION_DRONES_FROM_TEAMS)
    db.run_once(con, "operation_projects_from_teams", OPERATION_PROJECTS_FROM_TEAMS)
    for (item_id,) in con.execute("SELECT id FROM booking_things WHERE colour IS NULL ORDER BY sort_order, id").fetchall():
        con.execute("UPDATE booking_things SET colour=? WHERE id=?", (item_colour(con), item_id))  # colours are required
    # SuperSaaS became a booking mode: older databases only allow mail (db.widen_check commits)
    db.widen_check(con, "operation_slots", "CHECK(external IN ('mail'))", "CHECK(external IN ('mail','supersaas'))")
