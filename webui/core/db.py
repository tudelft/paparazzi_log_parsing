"""SQLite storage for parsed Paparazzi logs."""
from core import countries
from logbook import gps_quality
import datetime
import gzip
import hashlib
import html
import json
import logging
import math
import re
import sqlite3
import statistics
import threading
import time
from xml.etree import ElementTree

SCHEMA = """
CREATE TABLE IF NOT EXISTS firmware_cache (
    cache_key TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    expires_at REAL
);
CREATE TABLE IF NOT EXISTS bulk_reservations (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    size_bytes INTEGER NOT NULL,
    expires_at REAL NOT NULL,
    uploading INTEGER NOT NULL DEFAULT 0,
    ingest_id INTEGER REFERENCES ingest(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL UNIQUE,
    compressed INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    stored_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    uploaded_at TEXT NOT NULL,
    category TEXT                      -- LOGDB_ATTACHMENT_CATEGORIES; NULL = uncategorised
);
CREATE TABLE IF NOT EXISTS attachment_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attachment_id INTEGER NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    flight_id INTEGER REFERENCES flights(id) ON DELETE CASCADE,
    log_id INTEGER REFERENCES logs(id) ON DELETE CASCADE,
    record_id INTEGER REFERENCES flight_records(id) ON DELETE CASCADE,
    -- a newer file with the same name uploaded to this target; the old one stays as an earlier version
    superseded_by INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
    superseded_at TEXT,
    CHECK((flight_id IS NOT NULL) + (log_id IS NOT NULL) + (record_id IS NOT NULL) = 1),
    UNIQUE(attachment_id, flight_id),
    UNIQUE(attachment_id, log_id),
    UNIQUE(attachment_id, record_id)
);
CREATE INDEX IF NOT EXISTS ix_attachment_flight ON attachment_links(flight_id);
CREATE INDEX IF NOT EXISTS ix_attachment_log ON attachment_links(log_id);
CREATE INDEX IF NOT EXISTS ix_attachment_record ON attachment_links(record_id);
CREATE TABLE IF NOT EXISTS attachment_media (  -- media sync (logbook/media.py): one time per video or photo, read once
    attachment_id INTEGER PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
    kind TEXT CHECK(kind IN ('video','video360','photo')),  -- as read; `projection` overrides video/video360
    origin TEXT CHECK(origin IN ('onboard','ground')),
    origin_set TEXT CHECK(origin_set IN ('manual','guessed')),
    camera TEXT,                       -- make model serial, as read from the file
    meta_start_utc TEXT,               -- start from the file's own metadata (ISO, UTC)
    time_source TEXT,                  -- video | name | exif | exif-local | gps
    duration_s REAL,
    width INTEGER,
    height INTEGER,
    lat REAL,                          -- where the photo was taken: EXIF GPS, or a point picked in Edit file
    lon REAL,
    alt REAL,
    position_source TEXT CHECK(position_source IN ('exif','manual')),
    offset_s REAL NOT NULL DEFAULT 0,  -- correction in seconds: effective start = meta_start_utc + offset_s
    projection TEXT CHECK(projection IN ('flat','equirect')),  -- NULL: from the file (spherical metadata or 2:1)
    probed_at TEXT,
    probe_error TEXT,                  -- kept, so a failed read is not retried on every page load
    synced_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    synced_at TEXT
);
CREATE TABLE IF NOT EXISTS camera_origin (  -- onboard/ground chosen for a (non-360) camera: later files of it follow
    camera TEXT PRIMARY KEY,
    origin TEXT NOT NULL CHECK(origin IN ('onboard','ground')),
    set_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    set_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS flight_records (
    id INTEGER PRIMARY KEY,
    hidden INTEGER NOT NULL DEFAULT 0,
    source_type TEXT NOT NULL DEFAULT 'paper' CHECK(source_type='paper'),
    drone_id INTEGER NOT NULL REFERENCES drones(id),
    pic_user_id INTEGER NOT NULL REFERENCES users(id),
    pac_user_id INTEGER REFERENCES users(id),
    gcs_user_id INTEGER REFERENCES users(id),
    project_id INTEGER NOT NULL REFERENCES projects(id),
    date TEXT NOT NULL,
    takeoff_time TEXT,
    kind TEXT NOT NULL CHECK(kind IN ('flight','daily')),
    flight_count INTEGER NOT NULL CHECK(flight_count BETWEEN 1 AND 1000),
    duration_s REAL NOT NULL CHECK(duration_s > 0 AND duration_s <= 86400),
    place_id INTEGER REFERENCES places(id),
    goal TEXT, comment TEXT, reference TEXT,
    operator_id INTEGER REFERENCES operators(id),  -- NULL = from project, place or own operator (operators.py)
    category TEXT,                      -- operation category; NULL = from project, place or date (categories.py)
    authorisation_id INTEGER REFERENCES authorisations(id),
    preflight INTEGER CHECK(preflight IS NULL OR preflight=1),  -- 1 = pre-flight inspection completed; NULL = not recorded
    preflight_special TEXT,             -- special conditions: risks of the location, airspace or weather and their mitigation
    tags TEXT,                          -- JSON list of tags.id (tags.py)
    fingerprint TEXT NOT NULL UNIQUE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS operators (       -- UAS operators flights are flown under (operators.py)
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    registration TEXT,                  -- operator registration (operations) number
    country TEXT,
    own INTEGER NOT NULL DEFAULT 0 CHECK(own IN (0,1)),  -- our own registration: the default for every flight
    note TEXT,                          -- e.g. the authorisation flown under
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_operators_own ON operators(own) WHERE own=1;
CREATE TABLE IF NOT EXISTS authorisations (  -- ROCs, operational authorisations, LUCs flights are flown under (categories.py)
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,  -- e.g. its number
    category TEXT NOT NULL CHECK(category IN ('national','specific','luc')),
    operator_id INTEGER REFERENCES operators(id),  -- holder; NULL = our own operator
    valid_from TEXT, valid_until TEXT,   -- YYYY-MM-DD, inclusive; NULL = open-ended
    link TEXT, note TEXT,
    exemption INTEGER NOT NULL DEFAULT 0,  -- 1 = only applies where set, never as the date default
    created_at TEXT NOT NULL
);
-- Who may choose an operator, a category or an authorisation for a flight or a planned slot (choices.py): holders of a
-- current qualification of a listed type; nothing listed = everyone. ref: the operator or authorisation id, or the
-- category key.
CREATE TABLE IF NOT EXISTS choice_qualifications (
    kind TEXT NOT NULL CHECK(kind IN ('operator','authorisation','category')),
    ref TEXT NOT NULL,
    type_id INTEGER NOT NULL REFERENCES qualification_types(id) ON DELETE CASCADE,
    PRIMARY KEY (kind, ref, type_id)
);
CREATE TABLE IF NOT EXISTS flight_links (     -- paper record <-> telemetry flight decisions (links.py)
    id INTEGER PRIMARY KEY,
    record_id INTEGER NOT NULL REFERENCES flight_records(id) ON DELETE CASCADE,
    log_id INTEGER NOT NULL REFERENCES logs(id) ON DELETE CASCADE,
    ac_id INTEGER NOT NULL,             -- aircraft.ac_id, -1 when the log has none
    idx INTEGER NOT NULL,               -- flights.idx: log_id + ac_id + idx survive re-parsing
    takeoff_utc TEXT,                   -- takeoff when decided; a re-parse that moves it marks the link stale
    same INTEGER NOT NULL,              -- 1 = same flight, 0 = not the same flight (blocks automatic linking)
    origin TEXT NOT NULL CHECK (origin IN ('auto', 'manual')),
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE (record_id, log_id, ac_id, idx)
);
CREATE TABLE IF NOT EXISTS source_links (    -- manual join/split of two logged recordings (links.py)
    id INTEGER PRIMARY KEY,
    a_log_id INTEGER NOT NULL REFERENCES logs(id) ON DELETE CASCADE,
    a_ac_id INTEGER NOT NULL, a_idx INTEGER NOT NULL, a_takeoff_utc TEXT,
    b_log_id INTEGER NOT NULL REFERENCES logs(id) ON DELETE CASCADE,
    b_ac_id INTEGER NOT NULL, b_idx INTEGER NOT NULL, b_takeoff_utc TEXT,   -- (a) < (b), keys as in flight_links
    same INTEGER NOT NULL,              -- 1 = one flight (join), 0 = different flights (split)
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE (a_log_id, a_ac_id, a_idx, b_log_id, b_ac_id, b_idx)
);
CREATE TABLE IF NOT EXISTS log_uploaders (   -- people who uploaded the same file after logs.uploaded_by
    log_id INTEGER NOT NULL REFERENCES logs(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    uploaded_at TEXT NOT NULL,
    PRIMARY KEY (log_id, user_id)
);
CREATE TABLE IF NOT EXISTS conflict_reviews (  -- a person accepted the log value where a linked paper record differs
    record_id INTEGER NOT NULL REFERENCES flight_records(id) ON DELETE CASCADE,
    field TEXT NOT NULL, paper TEXT NOT NULL, log TEXT NOT NULL,  -- as shown; other values make it a new conflict
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TEXT NOT NULL,
    PRIMARY KEY (record_id, field, paper, log)
);
CREATE TABLE IF NOT EXISTS weather_cache (
    cache_key TEXT PRIMARY KEY,
    payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT,
    email TEXT,
    password_hash TEXT,                -- NULL for accounts that only sign in through an external provider
    password_until TEXT,               -- YYYY-MM-DD: last day the password signs in (UTC); NULL = no end; SSO unaffected
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    provider TEXT NOT NULL DEFAULT 'local',   -- 'local' or 'saml' (TU Delft NetID)
    subject TEXT,                      -- id of the user at the external provider
    created_at TEXT NOT NULL,
    last_login TEXT,
    last_used TEXT,                    -- last page opened or change made in a browser, to the hour (accounts.note_use)
    default_project_id INTEGER,        -- used when a flight has no aircraft default
    is_external INTEGER NOT NULL DEFAULT 0 CHECK(is_external IN (0,1)),  -- crew from another operator; cannot sign in
    operator_id INTEGER,               -- operators.id this person flies for (external crew); NULL = our own
    home_place_id INTEGER REFERENCES places(id) ON DELETE SET NULL,  -- Home page weather; NULL: most-flown place
    home_cards TEXT,                                -- Home page cards (JSON {order, off}, app.py); NULL: the default
    saml_attributes TEXT,              -- JSON: every attribute of the last TU Delft sign-in (admins only)
    saml_attributes_at TEXT,           -- when those were received
    session_key TEXT,                  -- in the cookie of each signed-in browser; a new one signs out everywhere
    UNIQUE (provider, subject)
);
CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,                -- original file name / relative path
    sha256 TEXT NOT NULL UNIQUE,       -- sha256 of the .data file (dedupe key)
    size_bytes INTEGER,
    data_path TEXT NOT NULL,           -- stored .data file, relative to the log dir
    log_path TEXT,                     -- stored companion .log file (NULL if not uploaded)
    paths_file TEXT,                   -- gzip JSON list of flight paths next to the log (flights.path_idx)
    status TEXT NOT NULL,              -- queued | parsing | done | error
    error TEXT,
    uploaded_at TEXT NOT NULL,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    project_id INTEGER,                 -- projects.id; cleared when that project is deleted
    parser_name TEXT,                  -- which parser (and version) produced the stored result
    parser_version TEXT,
    parser_path_rate_hz REAL,
    log_type TEXT,                     -- onboard_sd | gcs | unknown (detected by the parser)
    parsed_at TEXT,
    parse_seconds REAL,
    parse_starts INTEGER NOT NULL DEFAULT 0,  -- parses begun since the last one that finished
    start_utc TEXT, first_data_utc TEXT, end_utc TEXT, duration_s REAL,
    timing TEXT,                       -- JSON clock evidence; original clock is never overwritten
    date_estimated INTEGER NOT NULL DEFAULT 0 CHECK(date_estimated IN (0,1)),
    date_override TEXT,                -- YYYY-MM-DD typed in when the file clock is missing or 1980; kept across re-parse
    date_override_by INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- who set it
    date_override_note TEXT,           -- why, e.g. the GCS log a suggested date was taken from
    upload_tags TEXT                   -- JSON list of tags.id given with its uploads; its new flights get them
);
CREATE TABLE IF NOT EXISTS drones (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    unique_id TEXT NOT NULL UNIQUE COLLATE NOCASE,  -- fleet ID you assign; stays the same if the name changes
    default_project_id INTEGER,        -- projects.id; used when a matching log has no project yet
    manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- post holder / responsible person (an account)
    current_user TEXT,                 -- who currently has the aircraft
    status TEXT,                       -- Ready | Maintenance | Development | Discard
    bought_on TEXT,                    -- YYYY-MM-DD
    inventory_project TEXT,            -- project name from the organisation fleet list
    comments TEXT,
    created_at TEXT NOT NULL,
    model_3d TEXT,                     -- quad | plane | custom: the aircraft in a flight's 3D view; NULL = guessed per flight
    model_file TEXT,                   -- uploaded 3D model under LOG_DIR (models/<sha256>.glb|stl|obj), for custom
    model_file_name TEXT,              -- its original file name
    model_axes TEXT,                   -- its nose and up axes, e.g. "+z,+y"
    model_parts TEXT                   -- JSON: its moving parts (fleet.parse_model_parts)
);
CREATE TABLE IF NOT EXISTS drone_aliases (
    id INTEGER PRIMARY KEY,
    drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
    alias TEXT NOT NULL UNIQUE COLLATE NOCASE   -- name as it appears in the log aircraft field
);
CREATE TABLE IF NOT EXISTS drone_boards (
    mcu_uid TEXT PRIMARY KEY,          -- autopilot board unique ID (hex)
    drone_id INTEGER REFERENCES drones(id) ON DELETE CASCADE,  -- NULL = never use this board for matching
    source TEXT NOT NULL CHECK(source IN ('auto', 'manual')),
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ambiguous_drone_names (
    name TEXT PRIMARY KEY COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS log_aircraft_links (
    log_id INTEGER NOT NULL REFERENCES logs(id) ON DELETE CASCADE,
    ac_id INTEGER NOT NULL,
    drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
    learn_board INTEGER NOT NULL DEFAULT 1 CHECK(learn_board IN (0,1)),  -- 0: only this recording, not its board's others
    PRIMARY KEY(log_id, ac_id)
);
CREATE TABLE IF NOT EXISTS drone_projects (
    id INTEGER PRIMARY KEY,
    drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    start_date TEXT,                   -- YYYY-MM-DD this airframe joined the project; NULL = from the start (first period)
    end_date TEXT                      -- YYYY-MM-DD last day, NULL = still on this project
);
CREATE INDEX IF NOT EXISTS ix_drone_projects_drone ON drone_projects(drone_id, start_date);
CREATE TABLE IF NOT EXISTS aircraft (
    id INTEGER PRIMARY KEY,
    log_id INTEGER NOT NULL REFERENCES logs(id) ON DELETE CASCADE,
    drone_id INTEGER,                  -- drones.id when the logged name matches a drone or alias
    ac_id INTEGER,
    name TEXT,
    pic TEXT, pac TEXT, gcs TEXT, goal TEXT,
    autopilot_versions TEXT,           -- JSON list
    first_utc TEXT, last_utc TEXT,
    num_flights INTEGER,
    total_flight_time_s REAL,
    total_flight_distance_m REAL,
    preflight_checks TEXT,             -- JSON
    info_messages TEXT,                -- JSON (older rows; new ones use info_messages_gz)
    info_messages_gz BLOB,             -- gzip JSON list of the log's text messages (see info_messages())
    simulation TEXT,                   -- JSON detection/evidence; NULL = not assessed
    config_gz BLOB,                    -- gzip JSON: flight_plan, settings, xml, waypoint_moves, nav_origins
    mcu_uid TEXT,                      -- autopilot board unique ID (hex) from AUTOPILOT_VERSION, parser 1.9.0+
    airframe_name TEXT,                -- names in the airframe and flight plan of config_gz (config_names);
    flight_plan_name TEXT,             -- '' = none, NULL = not read yet (fill_config_names)
    airframe_hash TEXT,                -- of their contents (contents_hash), the same way
    flight_plan_hash TEXT
);
CREATE TABLE IF NOT EXISTS flights (
    id INTEGER PRIMARY KEY,
    hidden INTEGER NOT NULL DEFAULT 0,
    aircraft_id INTEGER NOT NULL REFERENCES aircraft(id) ON DELETE CASCADE,
    idx INTEGER,
    duration_s REAL,
    distance_m REAL,                   -- horizontal path length flown from the parser [m]
    from_takeoff_m REAL,               -- horizontal range from takeoff at landing / last sample [m]
    max_from_takeoff_m REAL,           -- farthest horizontal range from takeoff during the flight [m]
    landed INTEGER,
    takeoff_time_s REAL, takeoff_utc TEXT, takeoff_lat REAL, takeoff_lon REAL, takeoff_alt_m REAL, takeoff_voltage_v REAL,
    landing_time_s REAL, landing_utc TEXT, landing_lat REAL, landing_lon REAL, landing_alt_m REAL, landing_voltage_v REAL,
    takeoff_json TEXT, landing_json TEXT,   -- full takeoff/landing objects (wind, ins, ...)
    num_points INTEGER,
    has_gps_position INTEGER CHECK(has_gps_position IN (0,1)),
    track_quality TEXT,                -- JSON timing/density summary; SQL NULL = not backfilled
    link_json TEXT,                    -- datalink summary from the parser (ping, longest gap, errors, signal); NULL = none
    verdict TEXT,                      -- parser estimate: flight | uncertain | ground
    verdict_override TEXT CHECK(verdict_override IN ('flight','ground')),  -- set by hand in Edit mode; NULL: the parser's
    goal_override TEXT,                -- flight goal typed on the flight page; NULL: the logged goal (aircraft.goal)
    assessment_json TEXT,              -- score, reasons and metrics behind the verdict
    project_id INTEGER,                -- projects.id; auto from aircraft / uploader / GCS / PIC, then editable
    project_source TEXT,               -- timeline | timeline_undated (only project, no date) | manual; NULL: legacy
    pic_user_id INTEGER,               -- override PIC/PAC/GCS with a linked user; NULL keeps the name from the log
    pac_user_id INTEGER,
    gcs_user_id INTEGER,
    comment TEXT,                      -- notes added in the logbook / flight page
    operator_id INTEGER,               -- operators.id set on this flight; NULL = from project, place or own operator
    category TEXT,                     -- operation category set on this flight; NULL = from project, place or date
    authorisation_id INTEGER,          -- authorisations.id set on this flight (categories.py)
    path_idx INTEGER,                  -- index of this flight's path in logs.paths_file
    preflight_by INTEGER,              -- users.id who confirmed the pre-flight inspection by hand; NULL with preflight_at:
                                       -- done by the PIC (flights from before it was recorded); kept across a re-parse
    preflight_at TEXT,                 -- when confirmed; NULL = not confirmed (a checklist in the log needs none)
    preflight_special TEXT,            -- special conditions noted with the confirmation (the log's own: checklist "special")
    tags TEXT,                         -- JSON list of tags.id (tags.py); kept across a re-parse
    track_origin_place_id INTEGER REFERENCES places(id) ON DELETE SET NULL,  -- location set by hand (Edit flight): replaces
                                       -- the GPS one in the logbook, and a track without GPS is drawn from it; NULL: from
                                       -- GPS, else the project's default location; kept across a re-parse
    configuration_id INTEGER REFERENCES drone_configurations(id) ON DELETE SET NULL,  -- set by hand; kept across a re-parse
    configuration_parts TEXT           -- JSON as drone_configurations.parts: other values on this flight alone; [] without
                                       -- configuration_id: set by hand to none (NULL: not set by hand)
);
CREATE TABLE IF NOT EXISTS setting_changes (
    id INTEGER PRIMARY KEY,
    aircraft_id INTEGER NOT NULL REFERENCES aircraft(id) ON DELETE CASCADE,
    time_s REAL, utc TEXT, previous_report_s REAL,
    idx INTEGER, var TEXT, from_value REAL, to_value REAL, in_flight INTEGER
);
CREATE TABLE IF NOT EXISTS password_setup_tokens (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,   -- sha256 of the one-time link token; the token itself is not stored
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
);
CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL,
    operator_id INTEGER,                -- operators.id its flights are flown under, unless set on the flight
    category TEXT,                      -- default operation category of its flights (categories.py)
    authorisation_id INTEGER,
    track_origin_place_id INTEGER REFERENCES places(id) ON DELETE SET NULL,  -- default location of its flights without GPS
    description TEXT,                   -- what the project is (short; also for projects without flights)
    archived_at TEXT                    -- set: archived (left out of project pickers; keeps its flights and logs)
);
CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,                 -- view | add | full | manager (full, plus members and aircraft requests)
    PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS flight_plots (  -- flight_plots.py: charts a project or aircraft adds to the flight page
    id INTEGER PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,  -- both set: this aircraft in this project
    drone_id INTEGER REFERENCES drones(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    series TEXT NOT NULL,               -- JSON list of series keys, as in links to a view
    is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),  -- opens with every flight
    members_only INTEGER NOT NULL DEFAULT 0 CHECK(members_only IN (0,1)),  -- not used any more
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    CHECK(project_id IS NOT NULL OR drone_id IS NOT NULL),
    CHECK(project_id IS NOT NULL OR members_only=0)
);
CREATE TABLE IF NOT EXISTS flight_plot_sets (  -- flight_plots.py: all charts of the flight page together, as one view
    id INTEGER PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,  -- both set: this aircraft in this project
    drone_id INTEGER REFERENCES drones(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    charts TEXT NOT NULL,               -- JSON list of {name, series}; series as in flight_plots
    is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),  -- opens in place of the standard charts
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    CHECK(project_id IS NOT NULL OR drone_id IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS drone_requests (   -- aircraft asked for by a project member, waiting for approval;
    id INTEGER PRIMARY KEY,                   -- kept apart from drones so it reserves no name or serial
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    comments TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drone_request_recordings (  -- recordings to link to the requested aircraft once approved
    request_id INTEGER NOT NULL REFERENCES drone_requests(id) ON DELETE CASCADE,
    log_id INTEGER NOT NULL REFERENCES logs(id) ON DELETE CASCADE,
    ac_id INTEGER NOT NULL,
    learn_board INTEGER NOT NULL DEFAULT 1 CHECK(learn_board IN (0,1)),
    PRIMARY KEY(request_id, log_id, ac_id)
);
CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,     -- sha256 of the key; the key itself is shown once and never stored
    prefix TEXT NOT NULL,              -- first characters, to recognise the key in the list
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    read_only INTEGER NOT NULL DEFAULT 0 CHECK(read_only IN (0,1)),  -- GET/HEAD requests only
    expires_at TEXT,                   -- keys from a browser login (cli_logins) expire; NULL = until revoked
    scopes TEXT                        -- space-separated (scopes.py); NULL = a key from before scopes
);
CREATE TABLE IF NOT EXISTS cli_logins (  -- RFC 8628 device logins of scripts (Python package, MATLAB)
    id INTEGER PRIMARY KEY,
    device_hash TEXT NOT NULL UNIQUE,  -- sha256 of the device code the client polls with; never shown in a browser
    user_code TEXT NOT NULL UNIQUE,    -- short code the user compares in the terminal and the browser
    client TEXT NOT NULL,              -- program and computer, as the client describes itself
    address TEXT,                      -- IP address the login was started from, shown on the approval page
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    polled_at TEXT,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,  -- who approved or denied it
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','denied','used')),
    scope TEXT                         -- the module key scope the client asked for; NULL = scopes.LOGIN_SCOPES
);
CREATE TABLE IF NOT EXISTS profile_roles (   -- person profile (profiles.py): what someone is, e.g. PhD Student
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    can_supervise INTEGER NOT NULL DEFAULT 0 CHECK(can_supervise IN (0,1)),     -- offered as a supervisor
    needs_supervisor INTEGER NOT NULL DEFAULT 0 CHECK(needs_supervisor IN (0,1)),  -- must name a supervisor
    sort_order INTEGER NOT NULL DEFAULT 0,
    max_years INTEGER CHECK(max_years > 0),  -- expected end date at most this many years ahead (NULL: no limit)
    allow_indefinite INTEGER NOT NULL DEFAULT 1 CHECK(allow_indefinite IN (0,1))  -- may tick Indefinite
);
CREATE TABLE IF NOT EXISTS profile_departments (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    grp TEXT,                          -- the department a section belongs to
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    role_id INTEGER REFERENCES profile_roles(id) ON DELETE SET NULL,
    department_id INTEGER REFERENCES profile_departments(id) ON DELETE SET NULL,
    department_text TEXT,              -- typed by the person when the list has no match
    end_date TEXT,                     -- expected end, YYYY-MM-DD; NULL with indefinite=1
    indefinite INTEGER NOT NULL DEFAULT 0 CHECK(indefinite IN (0,1)),
    number TEXT,                       -- student or employee number (person and admins only)
    work TEXT,                         -- research / work: what the person works on (projects, research, what for)
    updated_at TEXT,                   -- when the person last saved it themselves
    to_confirm INTEGER NOT NULL DEFAULT 0 CHECK(to_confirm IN (0,1)),  -- filled in by an admin or import
    end_date_by_admin INTEGER NOT NULL DEFAULT 0 CHECK(end_date_by_admin IN (0,1))  -- end date set by an admin or
                                       -- import: may be outside the role's limits; the person is not asked about it
);
CREATE TABLE IF NOT EXISTS user_supervisors (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    supervisor_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    external_name TEXT,                -- a supervisor without an account
    CHECK((supervisor_id IS NULL) <> (external_name IS NULL))
);
CREATE INDEX IF NOT EXISTS ix_user_supervisors_user ON user_supervisors(user_id);
CREATE INDEX IF NOT EXISTS ix_user_supervisors_supervisor ON user_supervisors(supervisor_id);
CREATE TABLE IF NOT EXISTS user_aliases (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    alias TEXT NOT NULL UNIQUE COLLATE NOCASE   -- name as it appears in the [PFC] pic/pac/gcs messages
);
CREATE TABLE IF NOT EXISTS places (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    short_name TEXT,                    -- shown in tables instead of the name; NULL = the name
    indoor INTEGER NOT NULL DEFAULT 0,  -- 1 for indoor locations (hidden from the logbook by default)
    operator_id INTEGER,                -- operators.id of a site that runs its own operation (e.g. a test centre)
    category TEXT,                      -- default operation category here, e.g. SPECIFIC (categories.py)
    authorisation_id INTEGER,
    country TEXT,                       -- ISO 3166-1 alpha-2 code, e.g. NL (countries.py); NULL = not set
    bookable INTEGER NOT NULL DEFAULT 0 CHECK(bookable IN (0,1)),  -- can be planned in Outdoor operations
    max_height_m INTEGER,               -- Outdoor operations: the highest a flight here may go (m)
    flight_area TEXT,                   -- Outdoor operations: default flight area, JSON [[lat,lon],...]
    booking_mode TEXT NOT NULL DEFAULT 'none',  -- external booking of a slot: none, mail or a booking provider's mode
    booking_provider TEXT NOT NULL DEFAULT '',  -- who it is booked at, e.g. a test centre
    booking_lead_hours INTEGER,         -- book at least this many hours before the slot
    booking_mail_to TEXT NOT NULL DEFAULT '',   -- by mail: the mailbox that books it
    booking_mail_text TEXT NOT NULL DEFAULT '', -- by mail: the request's text, with tags
    shape TEXT NOT NULL,                -- JSON: {"type":"polygon","points":[[lat,lon],...]} or {"type":"circle","center":[lat,lon],"radius_m":r}
    model_file TEXT,                    -- its 3D model (fleet/places.py): models/<sha256>.<ext> under LOG_DIR, as aircraft
    model_file_name TEXT,
    model_place TEXT                    -- JSON: where the model is drawn (places.MODEL_PLACE)
);
CREATE TABLE IF NOT EXISTS ingest (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,                 -- pair | zip
    name TEXT NOT NULL,                 -- original .data path or zip name
    stage_dir TEXT NOT NULL,            -- directory under <log dir>/.incoming
    data_name TEXT NOT NULL,            -- filename in stage_dir (.data or .zip)
    log_name TEXT,                      -- companion .log filename; null for a zip
    size_bytes INTEGER,
    status TEXT NOT NULL,               -- accepted | hashing | duplicate | rejected | error | stored
    error TEXT,
    log_id INTEGER,                     -- logs.id once stored
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    uploaded_at TEXT NOT NULL,
    tags TEXT                           -- JSON list of tags.id given with the upload (tags.py)
);
CREATE INDEX IF NOT EXISTS ix_ingest_status ON ingest(status);
CREATE INDEX IF NOT EXISTS ix_aircraft_log ON aircraft(log_id);
CREATE INDEX IF NOT EXISTS ix_flights_ac ON flights(aircraft_id);
CREATE INDEX IF NOT EXISTS ix_changes_ac ON setting_changes(aircraft_id);
CREATE INDEX IF NOT EXISTS ix_changes_var ON setting_changes(var);
CREATE TABLE IF NOT EXISTS qualification_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    requires_evidence INTEGER NOT NULL CHECK(requires_evidence IN (0,1)),
    requires_expiry INTEGER NOT NULL DEFAULT 0 CHECK(requires_expiry IN (0,1)),
    requires_start INTEGER NOT NULL DEFAULT 0 CHECK(requires_start IN (0,1)),
    internal INTEGER NOT NULL DEFAULT 0 CHECK(internal IN (0,1)),
    requires_number INTEGER NOT NULL DEFAULT 0 CHECK(requires_number IN (0,1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    description TEXT NOT NULL DEFAULT '',  -- short text shown where people add or see this type
    grp TEXT NOT NULL DEFAULT ''  -- group heading in type lists (empty: Other); groups follow their first type's order
);
CREATE TABLE IF NOT EXISTS qualification_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type_id INTEGER NOT NULL REFERENCES qualification_types(id),
    valid_until TEXT,
    valid_from TEXT,
    number TEXT,                       -- licence or certificate number, e.g. NLD-RP-xxxxxxxxxxxx
    status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','superseded','withdrawn','revoked')),
    submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    submitted_at TEXT NOT NULL,
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TEXT,
    evidence_path TEXT,
    filename TEXT,
    note TEXT,                         -- short text evidence, e.g. a training pass summary
    mime TEXT,
    compressed INTEGER NOT NULL DEFAULT 0,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    evidence_deleted_at TEXT,
    qr_json TEXT,                      -- QR codes read from the evidence (licence_qr.py); NULL = not read yet
    review_note TEXT,                  -- the administrator's reason when rejecting
    revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- status revoked: who took the approval back,
    revoked_at TEXT,                   -- when,
    revoke_reason TEXT                 -- and why; reviewed_by/reviewed_at keep the approval itself
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_qualification_pending ON qualification_submissions(user_id,type_id) WHERE status='pending';
CREATE UNIQUE INDEX IF NOT EXISTS ix_qualification_approved ON qualification_submissions(user_id,type_id) WHERE status='approved';
CREATE TABLE IF NOT EXISTS logbook_version (  -- raised by triggers on writes the logbook may show (cache key)
    id INTEGER PRIMARY KEY CHECK(id=1),
    n INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS qualification_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    details_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_qualification_audit_subject ON qualification_audit(subject_id,id);
CREATE TABLE IF NOT EXISTS mail_outbox (   -- email notifications waiting to be sent (mail.py)
    id INTEGER PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,  -- NULL: to_addr (the shared admin mailbox)
    to_addr TEXT,
    cc_addr TEXT,                      -- training access requests: the person when the training copies them
    reply_to TEXT,                     -- training access requests: the person
    kind TEXT NOT NULL,                -- a mail.KINDS key, or access / booking (requests to to_addr, mail.EXTERNAL)
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    digest INTEGER NOT NULL DEFAULT 0 CHECK(digest IN (0,1)),  -- 1: goes in the daily summary
    created_at TEXT NOT NULL,
    sent_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT
);
CREATE INDEX IF NOT EXISTS ix_mail_outbox_unsent ON mail_outbox(sent_at, digest);
CREATE TABLE IF NOT EXISTS mail_prefs (    -- per person and kind: immediate | daily | off (default in mail.KINDS)
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('immediate','daily','off')),
    PRIMARY KEY (user_id, kind)
);
CREATE TABLE IF NOT EXISTS tags (  -- tags.py: tags of logbook entries, one list for all projects
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1)),  -- 1: left out until Flight filters asks for it
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS technical_log (  -- fleet/technical_log.py: what was done to or found on an aircraft
    id INTEGER PRIMARY KEY,
    drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
    date TEXT NOT NULL,                -- YYYY-MM-DD
    text TEXT NOT NULL,
    flight_id INTEGER REFERENCES flights(id) ON DELETE SET NULL,  -- kept across re-parse (technical_log.restore)
    is_issue INTEGER NOT NULL DEFAULT 0 CHECK(is_issue IN (0,1)),  -- open until an entry resolves it
    grounds INTEGER NOT NULL DEFAULT 0 CHECK(grounds IN (0,1)),    -- grounded until resolved
    resolves_id INTEGER UNIQUE REFERENCES technical_log(id) ON DELETE SET NULL,  -- the issue this entry resolves
    status_from TEXT, status_to TEXT,  -- the aircraft's status changed with this entry
    automatic INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN (0,1)),  -- made by a status change
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by_name TEXT NOT NULL,     -- kept when the account is deleted
    created_at TEXT NOT NULL,
    edited_by_name TEXT, edited_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_technical_log_drone ON technical_log(drone_id, date);
CREATE INDEX IF NOT EXISTS ix_technical_log_flight ON technical_log(flight_id);
CREATE TABLE IF NOT EXISTS technical_log_files (
    id INTEGER PRIMARY KEY,
    entry_id INTEGER NOT NULL REFERENCES technical_log(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,         -- under LOG_DIR/aircraft-files
    compressed INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    uploaded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_technical_log_files_entry ON technical_log_files(entry_id);
CREATE TABLE IF NOT EXISTS drone_parts (  -- fleet/configuration.py: the hardware of an aircraft over time
    id INTEGER PRIMARY KEY,
    drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
    part TEXT NOT NULL COLLATE NOCASE, -- e.g. Motors
    value TEXT NOT NULL,               -- what was fitted; empty: removed
    amount INTEGER NOT NULL DEFAULT 1, -- how many of it
    arrangement TEXT NOT NULL DEFAULT '',  -- how those are connected or placed, e.g. 12S2P
    fitted_on TEXT,                    -- YYYY-MM-DD (from its start) or a UTC time, YYYY-MM-DDTHH:MM:SSZ; NULL = from the start
    entry_id INTEGER REFERENCES technical_log(id) ON DELETE SET NULL,  -- its technical log entry
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_drone_parts_drone ON drone_parts(drone_id, part, fitted_on);
CREATE TABLE IF NOT EXISTS drone_part_order (  -- fleet/configuration.py: the parts put in an order by hand
    drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
    part TEXT NOT NULL COLLATE NOCASE,
    position INTEGER NOT NULL,
    PRIMARY KEY(drone_id, part)
);
CREATE TABLE IF NOT EXISTS drone_configurations (  -- fleet/named_configurations.py
    id INTEGER PRIMARY KEY,
    drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE, -- short, e.g. B; without : and |
    description TEXT NOT NULL,         -- e.g. Four batteries
    parts TEXT NOT NULL,               -- what differs between them: JSON list of {part, value, amount when not 1,
                                       -- arrangement when it has one}
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE(drone_id, name)
);
CREATE TABLE IF NOT EXISTS drone_documents (  -- fleet/aircraft_documents.py: manuals, insurance, registration
    id INTEGER PRIMARY KEY,
    drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    valid_until TEXT,                  -- YYYY-MM-DD
    filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,         -- under LOG_DIR/aircraft-files
    compressed INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    uploaded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_drone_documents_drone ON drone_documents(drone_id);
CREATE TABLE IF NOT EXISTS deleted_records (  -- retention.py: logs and paper records deleted within the retention period; aircraft deleted by an administrator
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('log','paper','aircraft','technical_log')),
    record_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,        -- the record as it was (log: its flights too), for an audit
    reason TEXT NOT NULL,
    deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    deleted_by_name TEXT NOT NULL,      -- kept when the account is merged or deleted
    deleted_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS deleted_records_kept_update BEFORE UPDATE OF kind, record_id, label, snapshot_json,
    reason, deleted_by_name, deleted_at ON deleted_records
BEGIN SELECT RAISE(ABORT, 'deleted records cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS deleted_records_kept_delete BEFORE DELETE ON deleted_records
BEGIN SELECT RAISE(ABORT, 'deleted records cannot be removed'); END;
CREATE TABLE IF NOT EXISTS admin_audit (  -- audit.py: changes made with administrator rights (Audit log)
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL,           -- kept when the account is merged or deleted
    as_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- whom the administrator was viewing as
    as_user_name TEXT,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    endpoint TEXT,
    area TEXT NOT NULL,
    target_kind TEXT,                   -- aircraft, project, person, location, operator, authorisation
    target_id INTEGER,
    target_label TEXT,
    fields_json TEXT,                   -- what was sent, without passwords, keys and tokens
    changes_json TEXT                   -- {field: [before, after]} of the target
);
CREATE INDEX IF NOT EXISTS ix_admin_audit_at ON admin_audit(at);
CREATE TRIGGER IF NOT EXISTS admin_audit_kept_update BEFORE UPDATE OF at, actor_name, as_user_name, method, path,
    endpoint, area, target_kind, target_id, target_label, fields_json, changes_json ON admin_audit
BEGIN SELECT RAISE(ABORT, 'the audit log cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS admin_audit_kept_delete BEFORE DELETE ON admin_audit
BEGIN SELECT RAISE(ABORT, 'the audit log cannot be emptied'); END;
CREATE TABLE IF NOT EXISTS data_migrations (  -- one-time data fixes already done (db.init), by name
    name TEXT PRIMARY KEY,
    done_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS module_migrations (  -- schema steps of modules already done (modules/__init__.py)
    module TEXT NOT NULL,
    step TEXT NOT NULL,
    done_at TEXT NOT NULL,
    PRIMARY KEY (module, step)
);
CREATE TABLE IF NOT EXISTS module_scopes (  -- admin scopes of modules (LOGDB_SCOPES) granted to people; Module admins
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    granted_at TEXT NOT NULL,
    granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    PRIMARY KEY (user_id, scope)
);
CREATE TABLE IF NOT EXISTS mail_sent_keys (  -- once-only mails already queued, e.g. "12:expiry:q34:2026-12-01:30"
    key TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS welcome_message (  -- welcome.py: shown once to everyone after the profile, written by admins
    id INTEGER PRIMARY KEY CHECK(id=1),
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',     -- empty: no welcome message
    version INTEGER NOT NULL DEFAULT 0, -- raised to show it again to everyone who saw it
    updated_at TEXT,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS notices (  -- welcome.py: admins' notices at the top of the Home page
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,  -- raised when the title or text changes: shown again to who dismissed it
    audience TEXT NOT NULL DEFAULT 'all' CHECK(audience IN ('all','roles')),  -- roles: notice_roles
    until TEXT,                          -- YYYY-MM-DD, shown up to and including that day; NULL: until deleted
    closable INTEGER NOT NULL DEFAULT 1 CHECK(closable IN (0,1)),  -- 0: no Dismiss
    created_at TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS notice_roles (  -- the profile roles a notice with audience 'roles' is for
    notice_id INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    role_id INTEGER NOT NULL REFERENCES profile_roles(id) ON DELETE CASCADE,
    PRIMARY KEY (notice_id, role_id)
);
CREATE TABLE IF NOT EXISTS notice_dismissals (  -- the version of a notice each person dismissed
    notice_id INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    dismissed_at TEXT NOT NULL,
    PRIMARY KEY (notice_id, user_id)
);
CREATE TABLE IF NOT EXISTS module_message_dismissals (  -- the version of a module's Home message each person closed
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    dismissed_at TEXT NOT NULL,
    PRIMARY KEY (user_id, message_id)
);
CREATE TABLE IF NOT EXISTS welcome_seen (  -- the version of the welcome message each person has seen
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    seen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS document_settings (  -- Documents page (documents.py): the text at the top
    id INTEGER PRIMARY KEY CHECK(id=1),
    intro TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS document_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    group_id INTEGER REFERENCES document_groups(id),  -- NULL: shown above the groups
    type_id INTEGER REFERENCES qualification_types(id) ON DELETE SET NULL,  -- no longer read or written: see document_qualification_types
    admin_only INTEGER NOT NULL DEFAULT 0 CHECK(admin_only IN (0,1)),        -- only administrators see it
    roles_limited INTEGER NOT NULL DEFAULT 0 CHECK(roles_limited IN (0,1)),  -- only the roles in document_profile_roles
    sort_order INTEGER NOT NULL DEFAULT 0,
    filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,         -- file name in <LOG_DIR>/documents
    compressed INTEGER NOT NULL DEFAULT 0 CHECK(compressed IN (0,1)),
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    uploaded_at TEXT NOT NULL,
    valid_from TEXT,                   -- YYYY-MM-DD; NULL: no start; before it only administrators see it
    valid_until TEXT                   -- YYYY-MM-DD; NULL: no end; after it only administrators see it
);
CREATE TABLE IF NOT EXISTS document_qualification_types (  -- a person needs one of these current qualifications
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    type_id INTEGER NOT NULL REFERENCES qualification_types(id) ON DELETE CASCADE,
    PRIMARY KEY (document_id, type_id)
);
CREATE TABLE IF NOT EXISTS document_profile_roles (  -- profile roles that may see a document (with roles_limited=1)
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    role_id INTEGER NOT NULL REFERENCES profile_roles(id) ON DELETE CASCADE,
    PRIMARY KEY (document_id, role_id)
);
CREATE TABLE IF NOT EXISTS safety_settings (  -- Safety page (safety.py): the text above Report incident
    id INTEGER PRIMARY KEY CHECK(id=1),
    reporting_text TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS safety_emergency (  -- the emergency flowchart (an HTML file uploaded by an administrator):
    id INTEGER PRIMARY KEY AUTOINCREMENT,         -- one row per upload; the newest is shown unless removed_at is set
    stored TEXT NOT NULL,                         -- file name in <LOG_DIR>/safety/emergency
    name TEXT NOT NULL,                           -- the uploaded file name
    size_bytes INTEGER NOT NULL,
    uploaded_at TEXT NOT NULL,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    removed_at TEXT
);
CREATE TABLE IF NOT EXISTS safety_reports (  -- danger, incident and accident reports; never deleted
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('danger','incident','accident')),
    pic TEXT NOT NULL DEFAULT '',
    rpas TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL,
    occurred_at TEXT NOT NULL,         -- YYYY-MM-DDTHH:MM local time, or YYYY-MM-DD
    conditions TEXT NOT NULL DEFAULT '',
    flight_phase TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    leave_name_out INTEGER NOT NULL DEFAULT 0 CHECK(leave_name_out IN (0,1)),  -- name left out of the notice mail
    reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reporter_name TEXT NOT NULL DEFAULT '',  -- the reporter's name at filing time (kept when the account goes)
    sketch_name TEXT NOT NULL DEFAULT '',
    sketch_mime TEXT NOT NULL DEFAULT '',
    sketch_path TEXT NOT NULL DEFAULT '', -- file name in <LOG_DIR>/safety
    sketch_compressed INTEGER NOT NULL DEFAULT 0 CHECK(sketch_compressed IN (0,1)),
    sketch_bytes INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trainings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    type_id INTEGER REFERENCES qualification_types(id) ON DELETE SET NULL,
    pass_score INTEGER,
    valid_days INTEGER,
    ask_briefed_by INTEGER NOT NULL DEFAULT 0 CHECK(ask_briefed_by IN (0,1)),
    needs_approval INTEGER NOT NULL DEFAULT 0 CHECK(needs_approval IN (0,1)),
    shuffle_questions INTEGER NOT NULL DEFAULT 0 CHECK(shuffle_questions IN (0,1)),  -- a new order per attempt
    question_count INTEGER,            -- questions drawn per attempt; NULL = all
    reading TEXT NOT NULL DEFAULT '',  -- reading material shown before the test (plain text)
    reading_path TEXT,                 -- optional reading PDF in the training image folder
    reading_name TEXT,                 -- that PDF's file name as imported
    access_mail_to TEXT NOT NULL DEFAULT '',     -- after a pass: request room access etc. by mail ('' = off)
    access_mail_text TEXT NOT NULL DEFAULT '',   -- that mail; {name} {email} {training} {date} are filled in
    access_question TEXT NOT NULL DEFAULT '',    -- optional Yes/No question; only "No" sends the mail
    access_mail_cc INTEGER NOT NULL DEFAULT 0 CHECK(access_mail_cc IN (0,1)),  -- copy to the person
    access_mail_cc_to TEXT NOT NULL DEFAULT '',  -- copy to these addresses as well (e.g. a secretary)
    -- after a pass, people may ask for access until a later expected end date: off | direct | approval | retake
    access_extension TEXT NOT NULL DEFAULT 'off' CHECK(access_extension IN ('off','direct','approval','retake')),
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS training_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('single','multi','ranking')),
    points INTEGER NOT NULL DEFAULT 1 CHECK(points >= 1),
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS training_choices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL REFERENCES training_questions(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    correct INTEGER NOT NULL DEFAULT 0 CHECK(correct IN (0,1)),
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS training_progress (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
    attempts INTEGER NOT NULL DEFAULT 0,
    passed_at TEXT,
    answers_json TEXT,
    submission_id INTEGER REFERENCES qualification_submissions(id) ON DELETE SET NULL,
    briefed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    draw_json TEXT,                    -- the current attempt: question ids in order and each one's answer order
    read_at TEXT,                      -- when the person confirmed reading the material (counts until the next pass)
    access_answer TEXT,                -- answer to the access question at the pass: yes | no
    PRIMARY KEY (user_id, training_id)
);
-- Access extension requests of a training (trainings.access_extension): a new expected end date for a current pass
CREATE TABLE IF NOT EXISTS training_extensions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK(mode IN ('direct','approval','retake')),  -- the training's setting when asked
    end_date TEXT NOT NULL,            -- the new expected end date asked for
    previous_end TEXT,                 -- the profile's expected end date when asked
    note TEXT NOT NULL DEFAULT '',     -- optional note of the person, in the mail
    -- retake: waits for a new pass; pending: waits for an administrator; sent: mail queued, end date saved
    status TEXT NOT NULL CHECK(status IN ('retake','pending','sent','rejected','withdrawn')),
    created_at TEXT NOT NULL,
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at TEXT,
    review_note TEXT                   -- the reason of a rejection
);
CREATE INDEX IF NOT EXISTS ix_training_extensions ON training_extensions(user_id, training_id, status);
-- Pictures of a training, in the training image folder: a question's (shown with it, in sort_order) or, without a
-- question, the reading material's (the markup line ![caption](name) shows the picture of that name)
CREATE TABLE IF NOT EXISTS training_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
    question_id INTEGER REFERENCES training_questions(id) ON DELETE CASCADE,
    name TEXT NOT NULL,                -- file name (as in the import ZIP or the upload)
    path TEXT NOT NULL,                -- stored file name in the training image folder
    mime TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_training_images ON training_images(training_id, question_id, sort_order, id);
CREATE TABLE IF NOT EXISTS training_briefers (
    training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (training_id, user_id)
);
CREATE TABLE IF NOT EXISTS uas_zones (  -- uas_zones.py: drone (UAS) zones imported by an administrator from an
    id INTEGER PRIMARY KEY AUTOINCREMENT,  -- ED-269/ED-318 JSON file; one row per import, the newest is used unless removed
    title TEXT NOT NULL,                   -- the file's own title (its version)
    name TEXT NOT NULL,                    -- the uploaded file name
    zones TEXT NOT NULL,                   -- JSON list of zones as uas_zones.parse makes them
    zone_count INTEGER NOT NULL,
    uploaded_at TEXT NOT NULL,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    removed_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_training_questions ON training_questions(training_id, sort_order, id);
CREATE INDEX IF NOT EXISTS ix_training_choices ON training_choices(question_id, sort_order, id);
"""

_local = threading.local()
# What this thread is doing, for the write lock's warnings: "GET /api/logbook", "parsing log 12" (set by the app).
activity = threading.local()
log = logging.getLogger("logdb")


class WriteLock:
    """Only one worker stores a parse result at a time; others wait here instead of failing with "database is locked".
    A thread that waits at least slow_s / 2 for it, or holds it at least slow_s, is logged as a warning with what held
    it, so a stalled save can be traced in journalctl. slow_s 0: no warnings (set from LOGDB_SLOW_REQUEST_MS)."""

    def __init__(self):
        self._lock = threading.Lock()
        self.holder, self.since, self.slow_s = None, 0.0, 2.0

    def __enter__(self):
        start = time.monotonic()
        if not self._lock.acquire(blocking=False):
            holder, since = self.holder, self.since
            self._lock.acquire()
            waited = time.monotonic() - start
            if self.slow_s and waited >= self.slow_s / 2:
                log.warning("%s waited %.1f s for the database write lock, held by %s for %.1f s before",
                            _doing(), waited, holder or "?", start - since if since else 0)
        self.holder, self.since = _doing(), time.monotonic()
        return self

    def __exit__(self, *exc):
        held, holder = time.monotonic() - self.since, self.holder
        self.holder = None
        self._lock.release()
        if self.slow_s and held >= self.slow_s:
            log.warning("%s held the database write lock for %.1f s", holder, held)
        return False


def _doing():
    return getattr(activity, "what", None) or threading.current_thread().name


write_lock = WriteLock()
BUSY_TIMEOUT_MS = 300_000  # 5 minutes


def is_locked(exc):
    if not isinstance(exc, sqlite3.OperationalError):
        return False
    msg = str(exc).lower()
    return "locked" in msg or "busy" in msg


def retry_locked(fn, con=None, attempts=8, wait=0.5):
    """Run fn(), waiting and retrying if SQLite is busy (parallel parse jobs or a long write)."""
    delay = wait
    for i in range(attempts):
        try:
            return fn()
        except sqlite3.OperationalError as e:
            if con is not None:
                try:
                    con.rollback()
                except sqlite3.Error:
                    pass
            if not is_locked(e) or i == attempts - 1:
                raise
            time.sleep(delay)
            delay = min(delay * 2, 16)


def utc_now():
    """The current time as the database stores it: UTC, whole seconds, ISO 8601 with Z."""
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def connect(path):
    """One connection per thread."""
    con = getattr(_local, "con", None)
    if con is None or getattr(_local, "path", None) != path:
        con = sqlite3.connect(path, timeout=BUSY_TIMEOUT_MS / 1000)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("PRAGMA busy_timeout=%d" % BUSY_TIMEOUT_MS)
        con.execute("PRAGMA foreign_keys=ON")
        _local.con, _local.path = con, path
    return con


def drop_profile_github(con):
    """The old GitHub name of profiles (user_profiles.github) moved to the github module, which copies the names into
    github_links (its migration 2-profile-names). The column goes once nothing would be lost: no names in it, or every
    name already copied. Otherwise it stays (e.g. the github module not run yet) and the next start tries again."""
    names = con.execute("SELECT user_id FROM user_profiles WHERE TRIM(COALESCE(github, '')) != ''").fetchall()
    if names:
        if not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='github_links'").fetchone():
            return
        if con.execute("SELECT 1 FROM user_profiles p WHERE TRIM(COALESCE(p.github, '')) != '' AND NOT EXISTS"
                       " (SELECT 1 FROM github_links l WHERE l.user_id=p.user_id)").fetchone():
            return
    if sqlite3.sqlite_version_info >= (3, 35, 0):
        con.execute("ALTER TABLE user_profiles DROP COLUMN github")
    else:  # SQLite before 3.35 cannot drop a column: emptied instead
        con.execute("UPDATE user_profiles SET github=NULL WHERE github IS NOT NULL")


def move_question_images(con):
    """A question had one picture (training_questions.image_path, image_mime); now any number in training_images. The
    pictures move there and the old columns go (emptied instead on SQLite before 3.35, which cannot drop a column)."""
    qcols = {r["name"] for r in con.execute("PRAGMA table_info(training_questions)")}
    if "image_path" not in qcols:
        return
    con.execute("INSERT INTO training_images(training_id, question_id, name, path, mime)"
                " SELECT training_id, id, image_path, image_path, COALESCE(image_mime, 'image/png')"
                " FROM training_questions WHERE image_path IS NOT NULL")
    if sqlite3.sqlite_version_info >= (3, 35, 0):
        con.execute("ALTER TABLE training_questions DROP COLUMN image_path")
        con.execute("ALTER TABLE training_questions DROP COLUMN image_mime")
    else:
        con.execute("UPDATE training_questions SET image_path=NULL, image_mime=NULL WHERE image_path IS NOT NULL")


def user_by_name(con, name):
    """The id of the one active, non-external account whose display name or username is this name (ignoring case),
    else None (no account, or more than one)."""
    name = (name or "").strip()
    if not name:
        return None
    ids = {r[0] for r in con.execute(
        "SELECT id FROM users WHERE is_active=1 AND is_external=0"
        " AND (display_name=? COLLATE NOCASE OR username=? COLLATE NOCASE)", (name, name))}
    return ids.pop() if len(ids) == 1 else None


# A log without a project takes the project of its flights when they are all in one project (flights without a
# project do not count), as the automatic assignment does (app.assign_log_flights). Append " AND id=?" for one log.
LOG_PROJECT_FROM_FLIGHTS = (
    "UPDATE logs SET project_id=(SELECT MIN(f.project_id) FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
    " WHERE a.log_id=logs.id) WHERE project_id IS NULL"
    " AND (SELECT COUNT(DISTINCT f.project_id) FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
    " WHERE a.log_id=logs.id)=1")


def run_once(con, name, sql, params=()):
    """Run a data fix once per database: an administrator may undo its result afterwards (e.g. clear a log's
    project), and a later start must not redo it."""
    if con.execute("SELECT 1 FROM data_migrations WHERE name=?", (name,)).fetchone():
        return 0
    changed = con.execute(sql, params).rowcount
    con.execute("INSERT INTO data_migrations(name, done_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))", (name,))
    return changed


def widen_check(con, table, old, new):
    """Let a CHECK constraint allow more values (old -> new, its exact text in the table's definition), without
    rebuilding the table: SQLite's documented way for schema changes that cannot make stored rows invalid
    (https://sqlite.org/lang_altertable.html#otheralter). Nothing happens when the definition no longer has old.
    Commits."""
    row = con.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
    if row is None or old not in row[0]:
        return
    con.commit()
    version = con.execute("PRAGMA schema_version").fetchone()[0]
    con.execute("BEGIN IMMEDIATE")
    try:
        con.execute("PRAGMA writable_schema=ON")
        con.execute("UPDATE sqlite_master SET sql=? WHERE type='table' AND name=?", (row[0].replace(old, new), table))
        con.execute(f"PRAGMA schema_version={version + 1}")
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.execute("PRAGMA writable_schema=OFF")
    if con.execute("PRAGMA quick_check").fetchone()[0] != "ok":
        raise RuntimeError(f"The database is not consistent after widening a check of {table}.")


def init(path):
    con = connect(path)
    new_profile_lists = con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='profile_roles'").fetchone() is None
    new_document_types = con.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='document_qualification_types'").fetchone() is None
    con.executescript(SCHEMA)
    if new_profile_lists:  # default lists once, when the tables are created; admins edit them afterwards
        from accounts import profiles
        profiles.seed(con)
    rcols = {r["name"] for r in con.execute("PRAGMA table_info(profile_roles)")}
    if "max_years" not in rcols:
        con.execute("ALTER TABLE profile_roles ADD COLUMN max_years INTEGER CHECK(max_years > 0)")
    if "allow_indefinite" not in rcols:  # end date limits per role: the default limits once, for the default roles
        from accounts import profiles
        con.execute("ALTER TABLE profile_roles ADD COLUMN allow_indefinite"
                    " INTEGER NOT NULL DEFAULT 1 CHECK(allow_indefinite IN (0,1))")
        profiles.default_limits(con)
    if "end_date_by_admin" not in {r["name"] for r in con.execute("PRAGMA table_info(user_profiles)")}:
        con.execute("ALTER TABLE user_profiles ADD COLUMN end_date_by_admin"
                    " INTEGER NOT NULL DEFAULT 0 CHECK(end_date_by_admin IN (0,1))")
    if "work" not in {r["name"] for r in con.execute("PRAGMA table_info(user_profiles)")}:
        con.execute("ALTER TABLE user_profiles ADD COLUMN work TEXT")  # research / work: required, asked at the next sign-in
    if "requires_start" not in {r["name"] for r in con.execute("PRAGMA table_info(qualification_types)")}:
        con.execute("ALTER TABLE qualification_types ADD COLUMN requires_start"
                    " INTEGER NOT NULL DEFAULT 0 CHECK(requires_start IN (0,1))")
    if "valid_from" not in {r["name"] for r in con.execute("PRAGMA table_info(qualification_submissions)")}:
        con.execute("ALTER TABLE qualification_submissions ADD COLUMN valid_from TEXT")
    if "requires_expiry" not in {r["name"] for r in con.execute("PRAGMA table_info(qualification_types)")}:
        con.execute("ALTER TABLE qualification_types ADD COLUMN requires_expiry"
                    " INTEGER NOT NULL DEFAULT 0 CHECK(requires_expiry IN (0,1))")
    type_cols = {r["name"] for r in con.execute("PRAGMA table_info(qualification_types)")}
    if "internal" not in type_cols:
        con.execute("ALTER TABLE qualification_types ADD COLUMN internal"
                    " INTEGER NOT NULL DEFAULT 0 CHECK(internal IN (0,1))")
    if "category" not in {r["name"] for r in con.execute("PRAGMA table_info(attachments)")}:
        con.execute("ALTER TABLE attachments ADD COLUMN category TEXT")
    link_cols = {r["name"] for r in con.execute("PRAGMA table_info(attachment_links)")}
    if "superseded_by" not in link_cols:
        con.execute("ALTER TABLE attachment_links ADD COLUMN superseded_by INTEGER"
                    " REFERENCES attachments(id) ON DELETE SET NULL")
    if "superseded_at" not in link_cols:
        con.execute("ALTER TABLE attachment_links ADD COLUMN superseded_at TEXT")
    if "requires_number" not in type_cols:
        con.execute("ALTER TABLE qualification_types ADD COLUMN requires_number"
                    " INTEGER NOT NULL DEFAULT 0 CHECK(requires_number IN (0,1))")
    if "qr_json" not in {r["name"] for r in con.execute("PRAGMA table_info(qualification_submissions)")}:
        # QR codes read from the evidence (licence_qr.py): {"codes": [...], "checked_at": ...}; NULL = not read yet
        con.execute("ALTER TABLE qualification_submissions ADD COLUMN qr_json TEXT")
    if "description" not in {r["name"] for r in con.execute("PRAGMA table_info(qualification_types)")}:
        con.execute("ALTER TABLE qualification_types ADD COLUMN description TEXT NOT NULL DEFAULT ''")
    if "grp" not in {r["name"] for r in con.execute("PRAGMA table_info(qualification_types)")}:
        con.execute("ALTER TABLE qualification_types ADD COLUMN grp TEXT NOT NULL DEFAULT ''")
    if "number" not in {r["name"] for r in con.execute("PRAGMA table_info(qualification_submissions)")}:
        con.execute("ALTER TABLE qualification_submissions ADD COLUMN number TEXT")
    if "read_only" not in {r["name"] for r in con.execute("PRAGMA table_info(api_keys)")}:
        con.execute("ALTER TABLE api_keys ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0 CHECK(read_only IN (0,1))")
    if "expires_at" not in {r["name"] for r in con.execute("PRAGMA table_info(api_keys)")}:
        con.execute("ALTER TABLE api_keys ADD COLUMN expires_at TEXT")
    if "scopes" not in {r["name"] for r in con.execute("PRAGMA table_info(api_keys)")}:
        con.execute("ALTER TABLE api_keys ADD COLUMN scopes TEXT")  # NULL: keys from before scopes keep working
    # keys from a browser login (the only keys with expires_at) get the scopes such a login gives now (issue 235)
    con.execute("UPDATE api_keys SET scopes='read logs:upload logs:edit' WHERE scopes IS NULL AND expires_at IS NOT NULL")
    document_cols = {r["name"] for r in con.execute("PRAGMA table_info(documents)")}
    for col in ("valid_from", "valid_until"):
        if col not in document_cols:
            con.execute(f"ALTER TABLE documents ADD COLUMN {col} TEXT")
    if new_document_types:
        # one qualification per document (documents.type_id) became a list: copy it once, when the table is created.
        # The old column is left as it was (never read again), so going back to an older release keeps the limits.
        con.execute("INSERT OR IGNORE INTO document_qualification_types(document_id, type_id)"
                    " SELECT id, type_id FROM documents"
                    " WHERE type_id IS NOT NULL AND type_id IN (SELECT id FROM qualification_types)")
    if "address" not in {r["name"] for r in con.execute("PRAGMA table_info(cli_logins)")}:
        con.execute("ALTER TABLE cli_logins ADD COLUMN address TEXT")
    if "scope" not in {r["name"] for r in con.execute("PRAGMA table_info(cli_logins)")}:
        con.execute("ALTER TABLE cli_logins ADD COLUMN scope TEXT")
    if "sort_order" not in type_cols:
        con.execute("ALTER TABLE qualification_types ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0")
        for i, row in enumerate(con.execute("SELECT id FROM qualification_types ORDER BY name"), 1):
            con.execute("UPDATE qualification_types SET sort_order=? WHERE id=?", (i, row["id"]))
    if "is_external" not in {r["name"] for r in con.execute("PRAGMA table_info(users)")}:
        con.execute("ALTER TABLE users ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0 CHECK(is_external IN (0,1))")
    cols = {r["name"] for r in con.execute("PRAGMA table_info(logs)")}
    if "timing" not in cols:
        con.execute("ALTER TABLE logs ADD COLUMN timing TEXT")
    if "date_estimated" not in cols:
        con.execute("ALTER TABLE logs ADD COLUMN date_estimated INTEGER NOT NULL DEFAULT 0 CHECK(date_estimated IN (0,1))")
    acols = {r["name"] for r in con.execute("PRAGMA table_info(aircraft)")}
    if "simulation" not in acols:
        con.execute("ALTER TABLE aircraft ADD COLUMN simulation TEXT")
    if "mcu_uid" not in acols:  # board IDs of logs already parsed with parser 1.9.0
        con.execute("ALTER TABLE aircraft ADD COLUMN mcu_uid TEXT")
        for row in con.execute("SELECT a.id, a.ac_id, l.timing FROM aircraft a JOIN logs l ON l.id=a.log_id"
                               " WHERE l.timing LIKE '%\"mcu_uid\": \"%'").fetchall():
            uid = board_id(json.loads(row["timing"]), row["ac_id"])
            if uid:
                con.execute("UPDATE aircraft SET mcu_uid=? WHERE id=?", (uid, row["id"]))
    con.execute("CREATE INDEX IF NOT EXISTS ix_aircraft_board ON aircraft(mcu_uid) WHERE mcu_uid IS NOT NULL")
    if "uploaded_by" not in cols:  # database created before accounts existed
        con.execute("ALTER TABLE logs ADD COLUMN uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL")
    fcols = {r[1] for r in con.execute("PRAGMA table_info(flights)")}
    if "has_gps_position" not in fcols:
        con.execute("ALTER TABLE flights ADD COLUMN has_gps_position INTEGER CHECK(has_gps_position IN (0,1))")
    if "track_quality" not in fcols:
        con.execute("ALTER TABLE flights ADD COLUMN track_quality TEXT")
    if "link_json" not in fcols:
        con.execute("ALTER TABLE flights ADD COLUMN link_json TEXT")
    if "project_source" not in fcols:
        con.execute("ALTER TABLE flights ADD COLUMN project_source TEXT")
    for table in ("flights", "flight_records"):
        if "hidden" not in {r[1] for r in con.execute(f"PRAGMA table_info({table})")}:
            con.execute(f"ALTER TABLE {table} ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0")
    for col in ("verdict", "assessment_json"):
        if col not in fcols:
            con.execute(f"ALTER TABLE flights ADD COLUMN {col} TEXT")
    if "project_id" not in fcols:
        con.execute("ALTER TABLE flights ADD COLUMN project_id INTEGER")
        con.execute(
            "UPDATE flights SET project_id = ("
            " SELECT l.project_id FROM aircraft a JOIN logs l ON l.id = a.log_id"
            " WHERE a.id = flights.aircraft_id) WHERE project_id IS NULL")
    ucols = {r[1] for r in con.execute("PRAGMA table_info(users)")}
    if "default_project_id" not in ucols:
        con.execute("ALTER TABLE users ADD COLUMN default_project_id INTEGER")
    if "learn_board" not in {r[1] for r in con.execute("PRAGMA table_info(log_aircraft_links)")}:
        con.execute("ALTER TABLE log_aircraft_links ADD COLUMN learn_board INTEGER NOT NULL DEFAULT 1"
                    " CHECK(learn_board IN (0,1))")
    if "home_place_id" not in ucols:  # the place of the Home page's weather; NULL: the most-flown outdoor place
        con.execute("ALTER TABLE users ADD COLUMN home_place_id INTEGER REFERENCES places(id) ON DELETE SET NULL")
    if "home_cards" not in ucols:  # the cards on the Home page, chosen with Customize; NULL: the default
        con.execute("ALTER TABLE users ADD COLUMN home_cards TEXT")
    if "password_until" not in ucols:  # end date of the local password sign-in, set per person on People
        con.execute("ALTER TABLE users ADD COLUMN password_until TEXT")
    if "saml_attributes" not in ucols:  # what TU Delft sent at the last sign-in; filled at the next one
        con.execute("ALTER TABLE users ADD COLUMN saml_attributes TEXT")
        con.execute("ALTER TABLE users ADD COLUMN saml_attributes_at TEXT")
    if "last_used" not in ucols:  # last use of the website; starts at the last sign-in
        con.execute("ALTER TABLE users ADD COLUMN last_used TEXT")
        con.execute("UPDATE users SET last_used=last_login")
    if "session_key" not in ucols:  # filled at the next sign-in; sessions from before it end (accounts.session_user)
        con.execute("ALTER TABLE users ADD COLUMN session_key TEXT")
    fcols = {r[1] for r in con.execute("PRAGMA table_info(flights)")}
    for col in ("pic_user_id", "pac_user_id", "gcs_user_id"):
        if col not in fcols:
            con.execute(f"ALTER TABLE flights ADD COLUMN {col} INTEGER")
    if "comment" not in {r[1] for r in con.execute("PRAGMA table_info(flights)")}:
        con.execute("ALTER TABLE flights ADD COLUMN comment TEXT")
    if "verdict_override" not in {r[1] for r in con.execute("PRAGMA table_info(flights)")}:
        con.execute("ALTER TABLE flights ADD COLUMN verdict_override TEXT CHECK(verdict_override IN ('flight','ground'))")
    if "goal_override" not in {r[1] for r in con.execute("PRAGMA table_info(flights)")}:
        con.execute("ALTER TABLE flights ADD COLUMN goal_override TEXT")
    fcols = {r[1] for r in con.execute("PRAGMA table_info(flights)")}
    if "distance_m" not in fcols:
        con.execute("ALTER TABLE flights ADD COLUMN distance_m REAL")
    if "from_takeoff_m" not in fcols:
        con.execute("ALTER TABLE flights ADD COLUMN from_takeoff_m REAL")
    if "max_from_takeoff_m" not in fcols:
        con.execute("ALTER TABLE flights ADD COLUMN max_from_takeoff_m REAL")
    if "total_flight_distance_m" not in {r[1] for r in con.execute("PRAGMA table_info(aircraft)")}:
        con.execute("ALTER TABLE aircraft ADD COLUMN total_flight_distance_m REAL")
    con.execute("CREATE INDEX IF NOT EXISTS ix_flights_project ON flights(project_id)")
    if "indoor" not in {r[1] for r in con.execute("PRAGMA table_info(places)")}:
        con.execute("ALTER TABLE places ADD COLUMN indoor INTEGER NOT NULL DEFAULT 0")
    if "country" not in {r[1] for r in con.execute("PRAGMA table_info(places)")}:
        con.execute("ALTER TABLE places ADD COLUMN country TEXT")
    # Operator countries were free text: keep them as an ISO code (countries.py) when they name one, else clear them
    for r in con.execute("SELECT id, country FROM operators WHERE country IS NOT NULL").fetchall():
        if r[1] in countries.COUNTRIES:
            continue
        try:
            code = countries.parse(r[1])
        except ValueError:
            code = None
        con.execute("UPDATE operators SET country=? WHERE id=?", (code, r[0]))
    if "log_type" not in cols:
        con.execute("ALTER TABLE logs ADD COLUMN log_type TEXT")
    if "project_id" not in cols:
        con.execute("ALTER TABLE logs ADD COLUMN project_id INTEGER")
    if "date_override" not in cols:
        con.execute("ALTER TABLE logs ADD COLUMN date_override TEXT")
    if "date_override_by" not in cols:
        con.execute("ALTER TABLE logs ADD COLUMN date_override_by INTEGER REFERENCES users(id) ON DELETE SET NULL")
        con.execute("ALTER TABLE logs ADD COLUMN date_override_note TEXT")
    if "upload_tags" not in cols:  # tags given with uploads; its flights get them when parsed (tags.py)
        con.execute("ALTER TABLE logs ADD COLUMN upload_tags TEXT")
    if "tags" not in {r[1] for r in con.execute("PRAGMA table_info(ingest)")}:
        con.execute("ALTER TABLE ingest ADD COLUMN tags TEXT")
    if "paths_file" not in cols:
        con.execute("ALTER TABLE logs ADD COLUMN paths_file TEXT")
    if "parse_starts" not in cols:
        con.execute("ALTER TABLE logs ADD COLUMN parse_starts INTEGER NOT NULL DEFAULT 0")
    if "path_idx" not in {r[1] for r in con.execute("PRAGMA table_info(flights)")}:
        con.execute("ALTER TABLE flights ADD COLUMN path_idx INTEGER")
    fcols = {r[1] for r in con.execute("PRAGMA table_info(flights)")}
    for col, kind in (("preflight_by", "INTEGER"), ("preflight_at", "TEXT"), ("preflight_special", "TEXT"), ("tags", "TEXT")):
        if col not in fcols:
            con.execute(f"ALTER TABLE flights ADD COLUMN {col} {kind}")
    for table in ("flights", "projects"):  # map origin of a track without GPS (local position only, e.g. mocap)
        if "track_origin_place_id" not in {r[1] for r in con.execute(f"PRAGMA table_info({table})")}:
            con.execute(f"ALTER TABLE {table} ADD COLUMN track_origin_place_id INTEGER"
                        " REFERENCES places(id) ON DELETE SET NULL")
    if "configuration_id" not in fcols:
        con.execute("ALTER TABLE flights ADD COLUMN configuration_id INTEGER"
                    " REFERENCES drone_configurations(id) ON DELETE SET NULL")
        con.execute("ALTER TABLE flights ADD COLUMN configuration_parts TEXT")
    part_columns = {r[1] for r in con.execute("PRAGMA table_info(drone_parts)")}
    if "amount" not in part_columns:
        con.execute("ALTER TABLE drone_parts ADD COLUMN amount INTEGER NOT NULL DEFAULT 1")
    if "arrangement" not in part_columns:
        con.execute("ALTER TABLE drone_parts ADD COLUMN arrangement TEXT NOT NULL DEFAULT ''")
    pcols = {r[1] for r in con.execute("PRAGMA table_info(projects)")}
    for col in ("description", "archived_at"):
        if col not in pcols:
            con.execute(f"ALTER TABLE projects ADD COLUMN {col} TEXT")
    rcols = {r[1] for r in con.execute("PRAGMA table_info(flight_records)")}
    if "preflight" not in rcols:
        con.execute("ALTER TABLE flight_records ADD COLUMN preflight INTEGER CHECK(preflight IS NULL OR preflight=1)")
    if "preflight_special" not in rcols:
        con.execute("ALTER TABLE flight_records ADD COLUMN preflight_special TEXT")
    if "tags" not in rcols:
        con.execute("ALTER TABLE flight_records ADD COLUMN tags TEXT")
    acols = {r[1] for r in con.execute("PRAGMA table_info(aircraft)")}
    if "drone_id" not in acols:
        con.execute("ALTER TABLE aircraft ADD COLUMN drone_id INTEGER")
    con.execute("CREATE INDEX IF NOT EXISTS ix_aircraft_drone ON aircraft(drone_id)")
    dcols = {r[1] for r in con.execute("PRAGMA table_info(drones)")}
    if "unique_id" not in dcols:
        con.execute("ALTER TABLE drones ADD COLUMN unique_id TEXT")
        for d in con.execute("SELECT id FROM drones"):
            con.execute("UPDATE drones SET unique_id=? WHERE id=?", (str(d["id"]), d["id"]))
    for col in ("current_user", "status", "bought_on", "inventory_project", "comments"):
        if col not in dcols:
            con.execute(f"ALTER TABLE drones ADD COLUMN {col} TEXT")
    if "manager_id" not in dcols:
        con.execute("ALTER TABLE drones ADD COLUMN manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL")
    for col in ("model_3d", "model_file", "model_file_name", "model_axes", "model_parts"):
        if col not in dcols:
            con.execute(f"ALTER TABLE drones ADD COLUMN {col} TEXT")
    if "manager" in dcols:
        # the manager was free text; it becomes a link to an account. Text naming exactly one account is linked, other
        # text is dropped (no manager). Then the text column goes; SQLite before 3.35 cannot drop it, so it is emptied.
        for d in con.execute("SELECT id, manager FROM drones WHERE manager_id IS NULL AND manager IS NOT NULL").fetchall():
            con.execute("UPDATE drones SET manager_id=? WHERE id=?", (user_by_name(con, d["manager"]), d["id"]))
        if sqlite3.sqlite_version_info >= (3, 35, 0):
            con.execute("ALTER TABLE drones DROP COLUMN manager")
        else:
            con.execute("UPDATE drones SET manager=NULL WHERE manager IS NOT NULL")
    con.execute("CREATE UNIQUE INDEX IF NOT EXISTS ix_drones_unique_id ON drones(unique_id COLLATE NOCASE)")
    con.execute(
        "CREATE TABLE IF NOT EXISTS drone_projects ("
        " id INTEGER PRIMARY KEY,"
        " drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,"
        " project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,"
        " start_date TEXT,"
        " end_date TEXT)")
    if any(r[1] == "start_date" and r[3] for r in con.execute("PRAGMA table_info(drone_projects)")):
        # the first period may start "from the beginning" (NULL): rebuild without NOT NULL, keeping the rows
        con.execute("DROP INDEX IF EXISTS ix_drone_projects_drone")
        con.execute("ALTER TABLE drone_projects RENAME TO drone_projects_old")
        con.execute(
            "CREATE TABLE drone_projects ("
            " id INTEGER PRIMARY KEY,"
            " drone_id INTEGER NOT NULL REFERENCES drones(id) ON DELETE CASCADE,"
            " project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,"
            " start_date TEXT,"
            " end_date TEXT)")
        con.execute("INSERT INTO drone_projects (id, drone_id, project_id, start_date, end_date)"
                    " SELECT id, drone_id, project_id, start_date, end_date FROM drone_projects_old o"
                    " WHERE EXISTS (SELECT 1 FROM drones d WHERE d.id=o.drone_id)"
                    " AND EXISTS (SELECT 1 FROM projects p WHERE p.id=o.project_id)")
        con.execute("DROP TABLE drone_projects_old")
    con.execute("CREATE INDEX IF NOT EXISTS ix_drone_projects_drone ON drone_projects(drone_id, start_date)")
    for table in ("flights", "flight_records", "projects", "places", "users"):
        if "operator_id" not in {r[1] for r in con.execute(f"PRAGMA table_info({table})")}:
            con.execute(f"ALTER TABLE {table} ADD COLUMN operator_id INTEGER"
                        + (" REFERENCES operators(id)" if table == "flight_records" else ""))
    for table in ("flights", "flight_records", "projects", "places"):
        columns = {r[1] for r in con.execute(f"PRAGMA table_info({table})")}
        if "category" not in columns:
            con.execute(f"ALTER TABLE {table} ADD COLUMN category TEXT")
        if "authorisation_id" not in columns:
            con.execute(f"ALTER TABLE {table} ADD COLUMN authorisation_id INTEGER"
                        + (" REFERENCES authorisations(id)" if table == "flight_records" else ""))
    if "exemption" not in {r[1] for r in con.execute("PRAGMA table_info(authorisations)")}:
        con.execute("ALTER TABLE authorisations ADD COLUMN exemption INTEGER NOT NULL DEFAULT 0")
    tcols = {r["name"] for r in con.execute("PRAGMA table_info(trainings)")}
    if tcols and "ask_briefed_by" not in tcols:
        con.execute("ALTER TABLE trainings ADD COLUMN ask_briefed_by INTEGER NOT NULL DEFAULT 0"
                    " CHECK(ask_briefed_by IN (0,1))")
    if tcols and "needs_approval" not in tcols:
        con.execute("ALTER TABLE trainings ADD COLUMN needs_approval INTEGER NOT NULL DEFAULT 0"
                    " CHECK(needs_approval IN (0,1))")
    if tcols and "shuffle_questions" not in tcols:
        con.execute("ALTER TABLE trainings ADD COLUMN shuffle_questions INTEGER NOT NULL DEFAULT 0"
                    " CHECK(shuffle_questions IN (0,1))")
    if tcols and "question_count" not in tcols:
        con.execute("ALTER TABLE trainings ADD COLUMN question_count INTEGER")
    move_question_images(con)
    pcols = {r["name"] for r in con.execute("PRAGMA table_info(training_progress)")}
    if pcols and "briefed_by" not in pcols:
        con.execute("ALTER TABLE training_progress ADD COLUMN briefed_by INTEGER REFERENCES users(id) ON DELETE SET NULL")
    acols = {r["name"] for r in con.execute("PRAGMA table_info(aircraft)")}
    if acols and "info_messages_gz" not in acols:
        con.execute("ALTER TABLE aircraft ADD COLUMN info_messages_gz BLOB")
    for column in ("airframe_name", "flight_plan_name", "airframe_hash", "flight_plan_hash"):
        if acols and column not in acols:
            con.execute(f"ALTER TABLE aircraft ADD COLUMN {column} TEXT")
    if pcols and "draw_json" not in pcols:
        con.execute("ALTER TABLE training_progress ADD COLUMN draw_json TEXT")
    if pcols and "read_at" not in pcols:
        con.execute("ALTER TABLE training_progress ADD COLUMN read_at TEXT")
    if pcols and "access_answer" not in pcols:
        con.execute("ALTER TABLE training_progress ADD COLUMN access_answer TEXT")
    mcols = {r["name"] for r in con.execute("PRAGMA table_info(mail_outbox)")}
    for column in ("cc_addr", "reply_to"):
        if mcols and column not in mcols:
            con.execute(f"ALTER TABLE mail_outbox ADD COLUMN {column} TEXT")
    for column, ddl in (("reading", "TEXT NOT NULL DEFAULT ''"), ("reading_path", "TEXT"), ("reading_name", "TEXT"),
                        ("access_mail_to", "TEXT NOT NULL DEFAULT ''"), ("access_mail_text", "TEXT NOT NULL DEFAULT ''"),
                        ("access_question", "TEXT NOT NULL DEFAULT ''"),
                        ("access_mail_cc", "INTEGER NOT NULL DEFAULT 0 CHECK(access_mail_cc IN (0,1))"),
                        ("access_mail_cc_to", "TEXT NOT NULL DEFAULT ''"),
                        ("access_extension", "TEXT NOT NULL DEFAULT 'off'"
                                             " CHECK(access_extension IN ('off','direct','approval','retake'))")):
        if tcols and column not in tcols:
            con.execute(f"ALTER TABLE trainings ADD COLUMN {column} {ddl}")
    qcols = {r["name"] for r in con.execute("PRAGMA table_info(qualification_submissions)")}
    if qcols and "note" not in qcols:
        con.execute("ALTER TABLE qualification_submissions ADD COLUMN note TEXT")
    if qcols and "review_note" not in qcols:
        con.execute("ALTER TABLE qualification_submissions ADD COLUMN review_note TEXT")
    for column, ddl in (("revoked_by", "INTEGER REFERENCES users(id) ON DELETE SET NULL"), ("revoked_at", "TEXT"),
                        ("revoke_reason", "TEXT")):
        if qcols and column not in qcols:
            con.execute(f"ALTER TABLE qualification_submissions ADD COLUMN {column} {ddl}")
    # Approvals can be revoked: older databases do not allow that status
    widen_check(con, "qualification_submissions",
                "CHECK(status IN ('pending','approved','rejected','superseded','withdrawn'))",
                "CHECK(status IN ('pending','approved','rejected','superseded','withdrawn','revoked'))")
    if "bookable" not in {r[1] for r in con.execute("PRAGMA table_info(places)")}:
        con.execute("ALTER TABLE places ADD COLUMN bookable INTEGER NOT NULL DEFAULT 0 CHECK(bookable IN (0,1))")
    for column, ddl in (("max_height_m", "INTEGER"), ("flight_area", "TEXT")):
        if column not in {r[1] for r in con.execute("PRAGMA table_info(places)")}:
            con.execute(f"ALTER TABLE places ADD COLUMN {column} {ddl}")
    # short_name: for tables; model_*: a 3D model of the location (fleet/places.py)
    for column in ("short_name", "model_file", "model_file_name", "model_place"):
        if column not in {r[1] for r in con.execute("PRAGMA table_info(places)")}:
            con.execute(f"ALTER TABLE places ADD COLUMN {column} TEXT")
    pcols = {r[1] for r in con.execute("PRAGMA table_info(places)")}
    for column, ddl in (("booking_mode", "TEXT NOT NULL DEFAULT 'none'"),
                        ("booking_provider", "TEXT NOT NULL DEFAULT ''"), ("booking_lead_hours", "INTEGER"),
                        ("booking_mail_to", "TEXT NOT NULL DEFAULT ''"), ("booking_mail_text", "TEXT NOT NULL DEFAULT ''")):
        if column not in pcols:
            con.execute(f"ALTER TABLE places ADD COLUMN {column} {ddl}")
    # Deleted aircraft are recorded too (admin_delete_drone): older databases only allow logs and paper records
    widen_check(con, "deleted_records", "CHECK(kind IN ('log','paper'))", "CHECK(kind IN ('log','paper','aircraft'))")
    widen_check(con, "deleted_records", "CHECK(kind IN ('log','paper','aircraft'))",
                "CHECK(kind IN ('log','paper','aircraft','technical_log'))")
    upcols = {r["name"] for r in con.execute("PRAGMA table_info(user_profiles)")}
    if upcols and "to_confirm" not in upcols:
        con.execute("ALTER TABLE user_profiles ADD COLUMN to_confirm INTEGER NOT NULL DEFAULT 0 CHECK(to_confirm IN (0,1))")
    if "github" in upcols:
        drop_profile_github(con)
    # flights put in a project by hand used to leave their log without one (only the uploader saw the log); now the
    # log follows (app.apply_flight_project); this fixes the logs from before that
    run_once(con, "log_project_from_flights", LOG_PROJECT_FROM_FLIGHTS)
    # the pre-flight inspection is recorded since #315; every flight and paper record from before was done by its PIC
    run_once(con, "preflight_done_before_recording",
             "UPDATE flights SET preflight_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE preflight_at IS NULL")
    run_once(con, "preflight_paper_done_before_recording", "UPDATE flight_records SET preflight=1 WHERE preflight IS NULL")
    # lookups per person and per submission (People, the approval queue): without them each one scans the table
    con.execute("CREATE INDEX IF NOT EXISTS ix_qualification_submissions_user ON qualification_submissions(user_id)")
    con.execute("CREATE INDEX IF NOT EXISTS ix_training_progress_submission ON training_progress(submission_id)")
    con.execute("CREATE INDEX IF NOT EXISTS ix_user_aliases_user ON user_aliases(user_id)")
    logbook_version_triggers(con)
    con.commit()


# Tables (and columns) the logbook read model never reads. Writes to them, such as an API key's last use, a sign-in
# or upload bookkeeping, leave the logbook version alone, so they do not empty the logbook cache. Any other table
# counts, including tables added later, so a missing entry here only costs a cache refresh, never stale data. Modules
# add their own (core.logbook_unrelated).
LOGBOOK_UNRELATED = {
    "api_keys", "cli_logins", "module_scopes", "drone_requests", "drone_request_recordings", "password_setup_tokens", "ingest", "bulk_reservations", "weather_cache",
    "firmware_cache", "qualification_audit", "admin_audit", "trainings", "training_questions", "training_choices", "training_images",
    "training_progress", "training_briefers", "training_extensions",
    "welcome_message", "welcome_seen", "notices", "notice_roles", "notice_dismissals", "module_message_dismissals", "document_settings", "document_groups", "documents", "document_profile_roles", "document_qualification_types",
    "safety_settings", "safety_reports", "safety_emergency",
    "mail_outbox", "mail_prefs", "mail_sent_keys",
    "profile_roles", "profile_departments", "user_profiles", "user_supervisors", "logbook_version",
    # files and bookkeeping: shown on their own pages, not in the logbook read model
    "attachments", "attachment_links", "attachment_media", "camera_origin", "setting_changes", "flight_plots", "flight_plot_sets",
    "deleted_records", "uas_zones", "drone_boards", "data_migrations", "module_migrations",
    "technical_log", "technical_log_files", "drone_parts", "drone_part_order", "drone_configurations", "drone_documents",
}
# Columns the logbook never reads in tables it does read: a sign-in (SSO data, password) would otherwise empty the
# logbook cache each time. Modules add theirs (core.logbook_unrelated).
LOGBOOK_UNRELATED_COLUMNS = {
    "users": {"last_login", "last_used", "home_cards", "saml_attributes", "saml_attributes_at", "password_hash",
              "password_until", "session_key"},
    "logs": {"timing"},  # clock evidence and firmware commits; "Find firmware commits" writes it log after log
    "aircraft": {"airframe_name", "flight_plan_name", "airframe_hash", "flight_plan_hash"},
    "flights": {"configuration_id", "configuration_parts"},
}



def logbook_unrelated(tables, columns):
    """Add a module's own (core.logbook_unrelated): tables, and {table: columns} of tables the logbook does read."""
    LOGBOOK_UNRELATED.update(tables)
    for table, names in columns.items():
        LOGBOOK_UNRELATED_COLUMNS.setdefault(table, set()).update(names)


def logbook_version_triggers(con):
    """(Re)create the triggers that raise logbook_version.n on every write to a table the logbook may read; run at
    every start, so new tables and columns are covered."""
    con.execute("INSERT OR IGNORE INTO logbook_version (id, n) VALUES (1, 0)")
    for (name,) in con.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'logbook_v_%'").fetchall():
        con.execute(f'DROP TRIGGER "{name}"')
    bump = "BEGIN UPDATE logbook_version SET n=n+1 WHERE id=1; END"
    tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
    for table in tables:
        if table in LOGBOOK_UNRELATED:
            continue
        con.execute(f'CREATE TRIGGER "logbook_v_{table}_i" AFTER INSERT ON "{table}" {bump}')
        con.execute(f'CREATE TRIGGER "logbook_v_{table}_d" AFTER DELETE ON "{table}" {bump}')
        skip = LOGBOOK_UNRELATED_COLUMNS.get(table, set())
        cols = [r[1] for r in con.execute(f'PRAGMA table_info("{table}")') if r[1] not in skip]
        changed = " OR ".join('NEW."%s" IS NOT OLD."%s"' % (c, c) for c in cols)
        when = " WHEN " + changed if skip and cols else ""
        con.execute(f'CREATE TRIGGER "logbook_v_{table}_u" AFTER UPDATE ON "{table}"{when} {bump}')


def logbook_version(con):
    """Raised by every committed write the logbook may show (see logbook_version_triggers)."""
    row = con.execute("SELECT n FROM logbook_version WHERE id=1").fetchone()
    return row[0] if row else None


def pack(obj):
    return gzip.compress(json.dumps(obj, separators=(",", ":")).encode(), 5)


def unpack(blob):
    return json.loads(gzip.decompress(blob)) if blob else None


def info_messages(row):
    """An aircraft row's text messages: compressed (info_messages_gz) or, in rows not yet converted, plain JSON."""
    keys = row.keys()
    if "info_messages_gz" in keys and row["info_messages_gz"]:
        return unpack(row["info_messages_gz"])
    return json.loads(row["info_messages"]) if "info_messages" in keys and row["info_messages"] else []


def decompress_info_messages(path):
    """Undo compress_info_messages: plain JSON back in info_messages (for going back to a Web UI before 4.11.2).
    Run with the service stopped: `python3 -c "import db; print(db.decompress_info_messages('<WEB_DATA>/logs.db'))"`."""
    con = sqlite3.connect(path, timeout=BUSY_TIMEOUT_MS / 1000)
    try:
        rows = con.execute("SELECT id, info_messages_gz FROM aircraft WHERE info_messages_gz IS NOT NULL").fetchall()
        con.executemany("UPDATE aircraft SET info_messages=?, info_messages_gz=NULL WHERE id=?",
                        [(json.dumps(unpack(blob)), rid) for rid, blob in rows])
        con.commit()
        return len(rows)
    finally:
        con.close()


def compress_info_messages(path, batch=50, pause=0.05):
    """Move older rows' plain-JSON messages into info_messages_gz, a batch at a time (run in the background
    after an update; readers use info_messages(), which takes either form). Returns the rows converted."""
    con = sqlite3.connect(path, timeout=BUSY_TIMEOUT_MS / 1000)
    con.execute("PRAGMA busy_timeout=%d" % BUSY_TIMEOUT_MS)
    done = 0
    try:
        while True:
            rows = con.execute("SELECT id, info_messages FROM aircraft WHERE info_messages IS NOT NULL"
                               " AND info_messages_gz IS NULL LIMIT ?", (batch,)).fetchall()
            if not rows:
                break
            packed = [(pack(json.loads(text)), rid) for rid, text in rows]
            with write_lock:
                con.executemany("UPDATE aircraft SET info_messages_gz=?, info_messages=NULL WHERE id=?", packed)
                con.commit()
            done += len(rows)
            time.sleep(pause)
    finally:
        con.close()
    return done


HASH_LENGTH = 16
# [^<>] and the (?<!...) of ATTRIBUTE keep the search linear, also in XML that is not complete.
CONFIG_NAME = {tag: re.compile(rf"<{tag}\b[^<>]*?\bname\s*=\s*[\"']([^\"']*)", re.IGNORECASE)
               for tag in ("airframe", "flight_plan")}


def config_names(config):
    """(airframe name, flight plan name) in the XML of an aircraft's config; '' for one that is not there."""
    xml = (config or {}).get("xml") or {}
    found = [CONFIG_NAME[tag].search(xml.get(tag) or "") for tag in ("airframe", "flight_plan")]
    return tuple(html.unescape(match.group(1)).strip()[:200] if match else "" for match in found)


ATTRIBUTE = re.compile(r"""(?<![\w:.-])([\w:.-]+)(\s*=\s*(?:"[^"]*"|'[^']*'))""")


def lower_attribute_names(xml):
    """The XML with its attribute names in lower case (NAME="P" as name="P"): Paparazzi reads both the same."""
    return ATTRIBUTE.sub(lambda match: match.group(1).lower() + match.group(2), xml)


HASH_RULES = "2-"  # starts every hash; raise it when contents_hash changes, so that fill_config_names reads them again


def contents_hash(xml):
    """Tells one version of an airframe or flight plan from another: layout, comments, and the order and upper or lower
    case of attribute names do not count. '' without contents."""
    if not xml:
        return ""
    xml = lower_attribute_names(xml)
    try:
        contents = ElementTree.canonicalize(xml, strip_text=True)
    except (ElementTree.ParseError, ValueError):  # not valid XML: as text
        contents = " ".join(xml.split())
    return HASH_RULES + hashlib.sha256(contents.encode()).hexdigest()[:HASH_LENGTH]


def config_software(config):
    """(airframe name, flight plan name, airframe hash, flight plan hash) of an aircraft's config."""
    xml = (config or {}).get("xml") or {}
    return (*config_names(config), contents_hash(xml.get("airframe")), contents_hash(xml.get("flight_plan")))


def fill_config_names(path, batch=50, pause=0.05):
    """Read the names and hashes of the airframe and flight plan of logs parsed before they were stored, or hashed by
    older rules, a batch at a time (run in the background after an update). Returns the rows filled."""
    outdated = " OR ".join(f"({column} != '' AND {column} NOT LIKE '{HASH_RULES}%')"
                           for column in ("airframe_hash", "flight_plan_hash"))
    con = sqlite3.connect(path, timeout=BUSY_TIMEOUT_MS / 1000)
    con.execute("PRAGMA busy_timeout=%d" % BUSY_TIMEOUT_MS)
    done = 0
    try:
        while rows := con.execute("SELECT id, config_gz FROM aircraft WHERE airframe_hash IS NULL"
                                  f" OR {outdated} LIMIT ?", (batch,)).fetchall():
            software = [(*config_software(unpack(blob)), rid) for rid, blob in rows]
            with write_lock:
                con.executemany("UPDATE aircraft SET airframe_name=?, flight_plan_name=?, airframe_hash=?,"
                                " flight_plan_hash=? WHERE id=?", software)
                con.commit()
            done += len(rows)
            time.sleep(pause)
    finally:
        con.close()
    return done


def _loc(d):
    p = (d or {}).get("location") or {}
    return p.get("lat"), p.get("lon"), p.get("alt_m")


def flight_paths(doc):
    """All flight paths of a parse result, in the order store_parsed numbers them (path_idx)."""
    return [f.get("path") or [] for ac in doc.get("aircraft", []) for f in ac.get("flights", [])]


def valid_gps_location(lat, lon):
    return (isinstance(lat, (int, float)) and isinstance(lon, (int, float))
            and math.isfinite(lat) and math.isfinite(lon)
            and -90 <= lat <= 90 and -180 <= lon <= 180 and not gps_quality.near_null_island(lat, lon))


def path_has_gps_position(path):
    return any(valid_gps_location((p.get("position") or {}).get("lat"),
                                  (p.get("position") or {}).get("lon")) for p in path)


def track_quality(path, takeoff_time_s, duration_s):
    """Summarize valid, increasing position timestamps within the flight, without keeping the path."""
    if not all(isinstance(v, (int, float)) and math.isfinite(v)
               for v in (takeoff_time_s, duration_s)) or duration_s <= 0:
        return None
    times = []
    for p in path:
        pos = p.get("position") or {}
        t = p.get("time_s")
        if (not valid_gps_location(pos.get("lat"), pos.get("lon"))
                or not isinstance(t, (int, float)) or not math.isfinite(t)):
            continue
        offset = t - takeoff_time_s
        if 0 <= offset <= duration_s and (not times or offset > times[-1]):
            times.append(offset)
    quality = {"count": len(times)}
    if len(times) >= 2:
        gaps = [b - a for a, b in zip(times, times[1:])]
        quality.update(first_s=times[0], last_s=times[-1],
                       median_gap_s=statistics.median(gaps), max_gap_s=max(gaps))
    return quality


def board_id(timing, ac_id):
    """The autopilot board ID an aircraft reported in AUTOPILOT_VERSION, None when absent or not unique."""
    uids = {f.get("mcu_uid") for f in (timing or {}).get("firmware") or [] if f.get("ac_id") == ac_id}
    uids.discard(None)
    return uids.pop() if len(uids) == 1 else None


FLIGHT_ID_KEEP_S = 60  # a re-parsed flight keeps its number when its takeoff moved at most this much


def store_parsed(con, log_id, doc, paths_file):
    """Replace the parsed content of a log by the output of the C++ parser (caller commits).

    The paths themselves are in paths_file (written by the caller from flight_paths(doc)). A flight keeps its number
    (flights.id, used in links and scripts) when the new parse has the same aircraft and flight index with a takeoff
    within FLIGHT_ID_KEEP_S of the old one; otherwise it gets a new number above every number this log had, so a
    dropped number never comes back as another flight."""
    old_ids = {(r["ac_id"], r["idx"]): (r["id"], r["takeoff_time_s"]) for r in con.execute(
        "SELECT f.id, f.idx, f.takeoff_time_s, a.ac_id FROM flights f JOIN aircraft a ON a.id=f.aircraft_id"
        " WHERE a.log_id=?", (log_id,))}
    floor = max((i for i, _ in old_ids.values()), default=0)
    con.execute("DELETE FROM aircraft WHERE log_id=?", (log_id,))
    lg = doc.get("log", {})
    pr = doc.get("parser", {})
    con.execute(
        "UPDATE logs SET start_utc=?, first_data_utc=?, end_utc=?, duration_s=?, log_type=?,"
        " parser_name=?, parser_version=?, parser_path_rate_hz=?, paths_file=?, timing=?, date_estimated=? WHERE id=?",
        (lg.get("start_utc"), lg.get("first_data_utc"), lg.get("end_utc"), lg.get("duration_s"), lg.get("type"),
         pr.get("name"), pr.get("version"), pr.get("path_rate_hz"), paths_file,
         json.dumps(lg["timing"]) if lg.get("timing") else None,
         int(bool((lg.get("timing") or {}).get("estimated"))), log_id),
    )
    path_idx = 0
    for ac in doc.get("aircraft", []):
        m = ac.get("mission") or {}
        span = ac.get("data_span") or {}
        summ = ac.get("summary") or {}
        config = {"flight_plan": ac.get("flight_plan"), "settings": ac.get("settings"), "xml": ac.get("xml"),
                  "invalid_setting_reports": (ac.get("settings_changes") or {}).get("invalid_reports", []),
                  "waypoint_moves": ac.get("waypoint_moves") or [], "nav_origins": ac.get("nav_origins") or []}
        cur = con.execute(
            "INSERT INTO aircraft (log_id, ac_id, name, pic, pac, gcs, goal, autopilot_versions, first_utc, last_utc,"
            " num_flights, total_flight_time_s, total_flight_distance_m, preflight_checks, info_messages_gz, config_gz, simulation,"
            " mcu_uid, airframe_name, flight_plan_name, airframe_hash, flight_plan_hash)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (log_id, ac.get("ac_id"), ac.get("name"), m.get("pic"), m.get("pac"), m.get("gcs"), m.get("goal"),
             json.dumps(ac.get("autopilot_versions", [])), span.get("first_utc"), span.get("last_utc"),
             summ.get("num_flights"), summ.get("total_flight_time_s"), summ.get("total_flight_distance_m"),
             json.dumps(ac.get("preflight_checks", [])), pack(ac.get("info_messages", [])), pack(config),
             json.dumps(ac["simulation"]) if ac.get("simulation") is not None else None,
             ac.get("mcu_uid") or board_id(lg.get("timing"), ac.get("ac_id")), *config_software(config)),  # mav_parse gives it directly
        )
        ac_pk = cur.lastrowid
        for f in ac.get("flights", []):
            to, ld = f.get("takeoff") or {}, f.get("landing") or {}
            tlat, tlon, talt = _loc(to)
            llat, llon, lalt = _loc(ld)
            path = f.get("path") or []
            old_id, old_takeoff = old_ids.pop((ac.get("ac_id"), f.get("flight")), (None, None))
            if old_id is not None and None not in (old_takeoff, to.get("time_s")) \
                    and abs(old_takeoff - to["time_s"]) > FLIGHT_ID_KEEP_S:
                old_id = None
            if old_id is None and floor:
                old_id = floor = max(floor, con.execute("SELECT COALESCE(MAX(id), 0) FROM flights").fetchone()[0]) + 1
            con.execute(
                "INSERT INTO flights (id, aircraft_id, idx, duration_s, distance_m, from_takeoff_m, max_from_takeoff_m, landed,"
                " takeoff_time_s, takeoff_utc, takeoff_lat, takeoff_lon, takeoff_alt_m, takeoff_voltage_v,"
                " landing_time_s, landing_utc, landing_lat, landing_lon, landing_alt_m, landing_voltage_v,"
                " takeoff_json, landing_json, num_points, verdict, assessment_json, path_idx, has_gps_position, track_quality,"
                " link_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (old_id, ac_pk, f.get("flight"), f.get("duration_s"), f.get("distance_m"), f.get("from_takeoff_m"),
                 f.get("max_from_takeoff_m"), int(bool(f.get("landed"))),
                 to.get("time_s"), to.get("utc"), tlat, tlon, talt, to.get("voltage_v"),
                 ld.get("time_s"), ld.get("utc"), llat, llon, lalt, ld.get("voltage_v"),
                 json.dumps(to), json.dumps(ld), len(path),
                 (f.get("assessment") or {}).get("verdict"), json.dumps(f.get("assessment")), path_idx,
                 int(valid_gps_location(tlat, tlon) or valid_gps_location(llat, llon)
                     or path_has_gps_position(path)),
                 json.dumps(track_quality(path, to.get("time_s"), f.get("duration_s"))),
                 json.dumps(f["link"]) if f.get("link") else None),
            )
            path_idx += 1
        changes = (ac.get("settings_changes") or {}).get("timeline") or []
        con.executemany(
            "INSERT INTO setting_changes (aircraft_id, time_s, utc, previous_report_s, idx, var, from_value, to_value,"
            " in_flight) VALUES (?,?,?,?,?,?,?,?,?)",
            [(ac_pk, c.get("time_s"), c.get("utc"), c.get("previous_report_s"), c.get("index"), c.get("var"),
              c.get("from"), c.get("to"), int(bool(c.get("in_flight")))) for c in changes],
        )
