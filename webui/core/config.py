"""Server settings.

Every setting is named LOGDB_<NAME>. It is read from the environment first, then from the config file:
$LOGDB_CONFIG, else /etc/flight-logs/logdb.env, else logdb.env next to this file (KEY=value lines, # comments).

    python3 config.py check      # show the effective settings and check them
    python3 config.py example    # print a commented config file with all settings
"""
import os
import sys
from pathlib import Path

if __name__ == "__main__":  # run as a script: the folders import each other from webui/
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

HERE = Path(__file__).resolve().parent.parent  # webui/
CONFIG_PATHS = [Path("/etc/flight-logs/logdb.env"), HERE / "logdb.env"]

# name: (default, description); a default of None means "not set" (the description says what happens then)
SETTINGS = {
    "Server": {
        "PUBLIC_URL": (None, "Address users open, e.g. https://logs.example.org. Used for the SAML URLs; "
                             "when empty they follow the request"),
        "BIND": ("127.0.0.1:8000", "Address:port gunicorn (and `python3 app.py`) listens on"),
        "THREADS": ("8", "Gunicorn threads (there is always exactly one gunicorn process)"),
        "SLOW_REQUEST_MS": ("2000", "Log a warning (journalctl) for a request slower than this, and for a write that "
                                    "waits more than half of it for the database write lock or holds it longer than "
                                    "this; 0 turns these warnings off"),
        "PROXIES": ("0", "Number of reverse proxies (nginx/Caddy) in front of the app. Set to 1 behind a proxy so "
                         "client addresses and https are seen correctly; keep 0 when clients connect directly"),
        "CORS_ORIGINS": (None, "Web pages on other origins that may call /api with an API key, e.g. "
                               "https://app.indiflight.org (comma-separated; * allows any page). Default: none"),
        "HIDE_UNLINKED_AIRCRAFT": ("0", "Exclude flights without a linked fleet aircraft from statistics, logbook "
                                      "person details and locations; admins still link them under Unlinked names on Aircraft"),
        "TRAINING": ("0", "1 shows Training: in-app questionnaires that can grant a qualification on a pass"),
        "OPERATIONS": ("0", "1 adds Outdoor operations to the Agenda (needs LOGDB_MODULES=agenda): plan and book outdoor "
                            "flights at bookable locations, shared by teams"),
        "NOTAM_URL": (None, "Page Plan flight links to for checking NOTAMs and drone zones (default: no link)"),
        "TIME_ZONE": ("Europe/Amsterdam", "Time zone of the Agenda's local times (slots, Plan flight, the forecast, "
                                          "booking mails) and of the local times next to the UTC times of flights"),
        "DOCUMENTS": ("0", "1 shows Documents: shared documents that administrators upload, and each "
                           "person's own current qualifications"),
        "SAFETY": ("0", "1 shows Safety (/safety): danger, incident and accident reports. "
                        "The Operations Manual links /safety: keep it on in production"),
        "VIEW_AS": ("0", "1 lets administrators view and use the site as another user, from that person's page "
                         "(passwords, API keys and script sign-ins stay blocked; start and stop are logged)"),
        "PERSON_PROFILE": ("0", "1 asks everyone who signs in for their role, department, supervisors, expected end "
                                "date and student/employee number (again once the end date has passed)"),
        "MODULES": (None, "Modules to load, comma-separated: agenda (a week agenda of bookable items that "
                          "administrators set up, shown as Agenda) or modules of your own, e.g. a private "
                          "mavlab_finance (default: none). A module that cannot load stops the start"),
        "MODULES_PATH": (None, "Folders with module packages that are not installed with pip, comma-separated, "
                               "e.g. a checkout of a private repository (default: none)"),
    },
    "Appearance": {
        "SITE_NAME": ("Lab portal", "Name in tab titles, on the sign-in page, in the footer, in email texts and subjects "
                                    "and in the header when no logo is set"),
        "SITE_LOGO": (None, "Logo in the header and on the sign-in page: NAME of static/logos/NAME.svg (NAME-white.svg "
                            "is used on dark backgrounds when present). When unset the header shows LOGDB_SITE_NAME"),
        "FOOTER_TEXT": (None, "Text at the bottom of every page, before the Web UI version (default: LOGDB_SITE_NAME)"),
        "FOOTER_LOGOS": (None, "Logos above the footer text, comma-separated NAME or NAME=https://link, "
                               "e.g. tudelft=https://www.tudelft.nl (default: none)"),
    },
    "Storage and parsing": {
        "WEB_DATA": (str(HERE / "data"), "Local directory with the database, session key and SAML keys. Keep it on "
                                         "a local disk: SQLite must not run on a network share"),
        "LOG_DIR": (None, "Directory for compressed logs, flight paths and attachments; may be a network share "
                          "(default: WEB_DATA/logs)"),
        "BACKUP_DIR": (None, "Where `app.py backup` writes a consistent copy of the database and keys "
                             "(overwritten each time; may be a network share)"),
        "BACKUP_EXTERNAL_PERMISSIONS": ("0", "Allow backups when the destination cannot enforce chmod 600. "
                                       "Enable only when share/host ACLs restrict access to trusted operators"),
        "FASTREADER": (str(HERE.parent / "cpp" / "build" / "paparazzi_log_parsing"), "Parser binary"),
        "BLACKBOX_DECODE": (str(HERE.parent / "cpp" / "build" / "blackbox_decode"),
                            "Betaflight/INDIFlight Blackbox decoder binary"),
        "FIRMWARE_GITHUB_ENABLED": ("1", "Resolve firmware commit dates via GitHub automatically during parsing "
                                       "(sends revision hashes, never log contents). 0 disables lookups and week estimates"),
        "FIRMWARE_GITHUB_REPOS": ("", "Additional public/private GitHub owner/repository names, comma-separated; "
                                    "direct hash lookups also cover non-default branches"),
        "FIRMWARE_GITHUB_TOKEN": (None, "Server-side GitHub token with read access to configured private repositories; "
                                      "optional for public lookups, and for repositories a module has access to. Never put credentials in repository names"),
        "WORKERS": ("1", "Logs parsed in parallel; increase only with sufficient RAM and local temporary disk"),
        "INGEST_WORKERS": ("1", "Background threads that hash, deduplicate and unzip uploads"),
        "EXPORT_WORKERS": ("1", "MATLAB exports converted at the same time (each uses a few CPU cores and local "
                               "temporary disk about the size of the uncompressed log)"),
        "EXPORT_MAX_BYTES": ("53687091200", "Local disk kept for finished MATLAB exports (kept two weeks; the oldest "
                                         "are removed first above this size; default: 50 GiB)"),
        "SERIES_MAX_BYTES": ("5368709120", "Local disk (WEB_DATA/series) kept for messages read from logs for the charts "
                                       "(the ones opened longest ago are removed first; default: 5 GiB)"),
        "LOCAL_MIN_FREE_BYTES": ("2147483648", "Local disk headroom retained while staging/decompressing uploads "
                                "(default: 2 GiB; additional space is needed for parser output)"),
        "CACHE_GB": ("20", "Local disk space (GB, in WEB_DATA/cache) for copies of attachments of recent flights and "
                           "of files opened lately, when LOG_DIR is on another disk (a share); 0 turns that off. Flight "
                           "paths are always copied there (all of them; they are small)"),
        "CACHE_PREFILL_MAX_GB": ("1", "Larger attachments (long videos) are not copied to the local cache ahead of "
                                      "time, only once opened or uploaded, so a few of them cannot fill it"),
        "CACHE_DAYS": ("365", "Attachments of flights of this many days back are copied to the local cache ahead of "
                              "time, newest first, as far as LOGDB_CACHE_GB allows"),
        "WORLD_CACHE_MB": ("2000", "Local disk space (MB, in WEB_DATA/world_cache) for the map tiles, aerial photos and "
                                   "buildings of the 3D view, fetched once from their services; the copies used "
                                   "longest ago go first"),
        "WORLD_CACHE_DAYS": ("90", "Days a copy in the 3D view's cache is used before it is fetched again"),
        "OVERPASS_URL": ("https://overpass-api.de/api/interpreter", "Overpass API for OpenStreetMap buildings in the 3D "
                                                                    "view (outside the Netherlands, where the 3D BAG is used)"),
        "PARSE_TIMEOUT_S": ("900", "Longest time parsing one log may take (seconds); after it the log gets an error"),
        "PARSE_MEMORY_MB": ("3072", "Most memory the parser of one log may use (MB, Linux only); with more the log "
                                    "gets an error"),
        "PATH_RATE": ("5", "Flight path points stored per second (0 disables the map path)"),
        "ATTACHMENT_MAX_BYTES": ("10737418240", "Maximum original size per attachment in bytes (default: 10 GiB)"),
        "ATTACHMENT_CATEGORIES": ("Preparation & permits, Notes, Media, Data, Analysis, Archive", "Categories of attachments, comma-separated, "
                                  "in display order; files keep a category removed from this list"),
        "OFFICE": ("auto", "LibreOffice binary that converts .docx attachments to PDF for viewing in the browser: "
                           "'auto' uses soffice from PATH if installed, 'off' disables, or a full path"),
        "FFMPEG": ("auto", "ffmpeg binary that makes thumbnails of image and video attachments for the Home page: "
                           "'auto' uses ffmpeg from PATH if installed, 'off' disables, or a full path"),
        "BULK_MAX_PENDING": ("8", "Global job budget for cooperating bulk upload scripts"),
        "BULK_MAX_BYTES": ("17179869184", "Estimated pending byte budget for bulk uploads (16 GiB)"),
        "RETENTION_YEARS": ("3", "Years a log with a real flight and a paper record are kept after the flight: until "
                                 "then they cannot be deleted (hide them instead), except by an administrator with a "
                                 "reason that is kept. EU 2019/947 asks for at least 3; 0 turns the rule off"),
    },
    "Login": {
        "COOKIE_SECURE": ("0", "1 when the site is served over https (cookies are then only sent over https)"),
        "SESSION_HOURS": ("12", "A login ends after this many hours without use, and always after 30 days"),
        "SECRET_KEY": (None, "Session signing key (default: generated once in WEB_DATA/secret_key)"),
    },
    "Email": {
        "SMTP_HOST": (None, "Mail relay for notifications, e.g. the organisation's SMTP server; no email is sent "
                            "when unset"),
        "SMTP_PORT": ("25", "Mail relay port (465 uses TLS from the start)"),
        "SMTP_STARTTLS": ("0", "1 switches to TLS with STARTTLS before sending (needed when SMTP_USER is set on most "
                               "relays)"),
        "SMTP_USER": (None, "Mail relay user name, if the relay needs a login"),
        "SMTP_PASSWORD": (None, "Mail relay password"),
        "MAIL_FROM": ("", "Sender address of the notifications, e.g. a functional mailbox of the organisation"),
        "MAIL_FROM_NAME": (None, "Sender name shown with LOGDB_MAIL_FROM (default: LOGDB_SITE_NAME)"),
        "MAIL_FOOTER": (None, "Text at the bottom of every mail, above the link to the email settings; \\n starts a "
                              "new line (default: the sender name)"),
        "MAIL_ADMIN_TO": (None, "Shared mailbox for administrator notices (qualifications to approve, logs that failed "
                                "to parse); when unset each administrator gets them as chosen in My account"),
        "MAIL_DAILY_HOUR": ("7", "Local hour after which the daily summaries and expiry reminders are sent"),
    },
    "TU Delft SAML login": {
        "SAML_ENABLED": ("1", "0 hides the 'Sign in with TU Delft' button"),
        "SAML_METADATA_URL": ("https://login.tudelft.nl/sso/saml2/idp/metadata.php", "Identity provider metadata"),
        "SAML_ENTITY_ID": (None, "This service's SAML entity ID (default: <PUBLIC_URL>/saml/metadata)"),
        "SAML_PASSIVE": ("1", "1 signs people in without a click when they already have a TU Delft session "
                              "(silent check on the login page); 0 always shows the login page"),
    },
}
ALL = {name: v for group in SETTINGS.values() for name, v in group.items()}
CLIENT_ONLY = {"SERVER", "API_KEY", "CONFIG"}  # upload_logs.py and the config file path, not server settings


def _config_path():
    if os.environ.get("LOGDB_CONFIG"):
        return Path(os.environ["LOGDB_CONFIG"])
    return next((p for p in CONFIG_PATHS if p.is_file()), None)


def _read_file(path):
    values = {}
    if path is None:
        return values
    try:
        lines = path.read_text().splitlines()
    except OSError as e:
        sys.exit(f"cannot read config file {path}: {e}")
    for n, line in enumerate(lines, 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if not sep or not key.startswith("LOGDB_"):
            sys.exit(f"{path}:{n}: expected LOGDB_<NAME>=value")
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        values[key[6:]] = value
    return values


CONFIG_FILE = _config_path()
FILE_VALUES = _read_file(CONFIG_FILE)


def source(name):
    if "LOGDB_" + name in os.environ:
        return "environment"
    if name in FILE_VALUES:
        return str(CONFIG_FILE)
    return "default"


def env(name, default=None):
    """The setting as a string; empty values count as unset."""
    if name not in ALL:
        raise KeyError(f"unknown setting LOGDB_{name}")
    value = os.environ.get("LOGDB_" + name)
    if value is None:
        value = FILE_VALUES.get(name)
    if value is None or value == "":
        value = ALL[name][0] if default is None else default
    return value


def env_int(name, default=None):
    try:
        return int(env(name, default))
    except (TypeError, ValueError):
        sys.exit(f"LOGDB_{name} must be a whole number, not {env(name, default)!r}")


def env_float(name, default=None):
    try:
        return float(env(name, default))
    except (TypeError, ValueError):
        sys.exit(f"LOGDB_{name} must be a number, not {env(name, default)!r}")


def env_bool(name):
    return str(env(name)).strip().lower() in ("1", "true", "yes", "on")


def parse_categories(value):
    """LOGDB_ATTACHMENT_CATEGORIES: comma-separated names in display order (case-insensitively unique)."""
    names = [n.strip() for n in str(value or "").split(",") if n.strip()]
    if not names:
        raise ValueError("name at least one category")
    folded = [n.casefold() for n in names]
    if len(set(folded)) != len(folded):
        raise ValueError("a category is listed twice")
    if any(len(n) > 40 for n in names):
        raise ValueError("category names are at most 40 characters")
    return names


def env_path(name):
    """A path setting; relative paths are relative to this directory."""
    return (HERE / os.path.expanduser(env(name))).resolve()


def log_dir():
    return env_path("LOG_DIR") if env("LOG_DIR") else env_path("WEB_DATA") / "logs"


def _writable(path):
    probe = path if path.exists() else next((p for p in path.parents if p.exists()), None)
    return probe is not None and os.access(probe, os.W_OK)


def bind_address():
    host, _, port = env("BIND").rpartition(":")
    if not host or not port.isdigit():
        sys.exit(f"LOGDB_BIND must look like 127.0.0.1:8000, not {env('BIND')!r}")
    return host.strip("[]"), int(port)


# Values for a typical server behind nginx/Caddy with https; everything else stays at its default
SERVER_EXAMPLE = {"PUBLIC_URL": "https://logs.example.org", "PROXIES": "1", "COOKIE_SECURE": "1",
                  "WEB_DATA": "/var/lib/flight-logs", "LOG_DIR": "/mnt/flight-logs/logs",
                  "BACKUP_DIR": "/mnt/flight-logs/backup"}
PORTABLE_DEFAULTS = {"WEB_DATA": "data", "FASTREADER": "../cpp/build/paparazzi_log_parsing",
                    "BLACKBOX_DECODE": "../cpp/build/blackbox_decode"}  # relative to webui/
COMMENTED_EXAMPLE = {"FIRMWARE_GITHUB_REPOS": "your-team/paparazzi,your-user/paparazzi"}  # format hints, still off


def example():
    out = ["# Flight log database settings: copy to /etc/flight-logs/logdb.env and edit.",
           "# Commented-out settings use the default shown. Check with: python3 app.py check-config", ""]
    for group, items in SETTINGS.items():
        out.append(f"# --- {group} ---")
        for name, (default, desc) in items.items():
            out.append(f"# {desc}")
            if name in SERVER_EXAMPLE:
                out.append(f"LOGDB_{name}={SERVER_EXAMPLE[name]}")
            else:
                value = COMMENTED_EXAMPLE.get(name, PORTABLE_DEFAULTS.get(name, default or ""))
                out.append(f"#LOGDB_{name}={value}")
        out.append("")
    return "\n".join(out).rstrip("\n")


# Settings that no longer exist, with what replaced them: a leftover one stops the start (python3 app.py) and
# `config.py check` reports it, so a server never loses a feature without notice.
RETIRED = {"BOOKINGS": ("agenda", "LOGDB_BOOKINGS was replaced by the agenda module: set LOGDB_MODULES=agenda "
                                  "and remove LOGDB_BOOKINGS")}


SECRET_WORDS = ("SECRET", "TOKEN", "PASSWORD", "KEY")  # module settings with these in their name are never printed


def module_prefixes():
    """LOGDB_<MODULE>_... prefixes of the loaded modules (LOGDB_MODULES): settings a module reads itself
    (modules.Core.setting), e.g. LOGDB_GITHUB_APP_ID for the module github."""
    import modules
    return tuple(name.rsplit(".", 1)[-1].upper() + "_" for name in modules.configured(env("MODULES")))


def module_setting(module, name):
    """A module's own setting LOGDB_<MODULE>_<NAME> (environment first, then the config file); None when unset or
    empty."""
    key = f"{module.upper()}_{name.upper()}"
    value = os.environ.get("LOGDB_" + key, FILE_VALUES.get(key))
    return value.strip() if value and value.strip() else None


def retired():
    """(errors, warnings) for retired settings still set: an error while the feature they turned on is not loaded
    the new way, else a warning to remove them."""
    import modules
    loaded = modules.configured(env("MODULES"))
    errors, warnings = [], []
    for name, (module, message) in RETIRED.items():
        value = os.environ.get("LOGDB_" + name, FILE_VALUES.get(name))
        if value is None or value.strip() == "":
            continue
        on = value.strip().lower() in ("1", "true", "yes", "on")
        (errors if on and module not in loaded else warnings).append(message)
    return errors, warnings


def check():
    """Print the effective settings and problems. Returns the number of errors."""
    import shutil
    import subprocess

    print(f"Config file: {CONFIG_FILE or 'none (looked for $LOGDB_CONFIG, ' + ', '.join(map(str, CONFIG_PATHS)) + ')'}")
    for group, items in SETTINGS.items():
        print(f"\n{group}")
        for name in items:
            value = str(env_path(name)) if name in PORTABLE_DEFAULTS else env(name)
            shown = "(hidden)" if name in ("SECRET_KEY", "FIRMWARE_GITHUB_TOKEN", "SMTP_PASSWORD") and value else (
                value if value is not None else "(not set)")
            print(f"  LOGDB_{name:<18} {shown:<52} {source(name)}")

    errors, warnings = [], []
    from logbook import firmware
    try:
        firmware.repositories(env("FIRMWARE_GITHUB_REPOS"))
    except ValueError as exc:
        errors.append(f"LOGDB_FIRMWARE_GITHUB_REPOS: {exc}")
    if env_float("CACHE_GB") < 0 or env_int("CACHE_DAYS") < 0 or env_float("CACHE_PREFILL_MAX_GB") < 0:
        errors.append("LOGDB_CACHE_GB, LOGDB_CACHE_DAYS and LOGDB_CACHE_PREFILL_MAX_GB must not be negative")
    if env_int("ATTACHMENT_MAX_BYTES") <= 0:
        errors.append("LOGDB_ATTACHMENT_MAX_BYTES must be positive")
    try:
        parse_categories(env("ATTACHMENT_CATEGORIES"))
    except ValueError as exc:
        errors.append(f"LOGDB_ATTACHMENT_CATEGORIES: {exc}")
    for setting in ("BULK_MAX_PENDING", "BULK_MAX_BYTES", "LOCAL_MIN_FREE_BYTES", "PARSE_TIMEOUT_S",
                    "PARSE_MEMORY_MB"):
        if env_int(setting) <= 0:
            errors.append(f"LOGDB_{setting} must be positive")
    known = set(ALL) | CLIENT_ONLY | set(RETIRED)
    prefixes = module_prefixes()
    own = sorted({k for k in list(FILE_VALUES) + [e[6:] for e in os.environ if e.startswith("LOGDB_")]
                  if k not in known and k.startswith(prefixes)})
    if own:  # settings of the loaded modules: not checked here (the module does), secrets never printed
        print("\nModule settings")
        for key in own:
            value = module_setting(key.split("_", 1)[0], key.split("_", 1)[1])
            shown = "(hidden)" if value and any(w in key for w in SECRET_WORDS) else (value or "(not set)")
            print(f"  LOGDB_{key:<18} {shown:<52} {source(key)}")
    known |= set(own)
    old_errors, old_warnings = retired()
    errors.extend(old_errors)
    warnings.extend(old_warnings)
    for key in FILE_VALUES:
        if key not in known:
            errors.append(f"unknown setting LOGDB_{key} in {CONFIG_FILE} (typo?)")
    for key in os.environ:
        if key.startswith("LOGDB_") and key[6:] not in known:
            warnings.append(f"unknown environment variable {key}")
    for name in ("THREADS", "SLOW_REQUEST_MS", "PROXIES", "INGEST_WORKERS", "EXPORT_WORKERS", "SESSION_HOURS") + (("WORKERS",) if env("WORKERS") else ()):
        v = env(name)
        if not v.isdigit():
            errors.append(f"LOGDB_{name} must be a whole number, not {v!r}")
    try:
        float(env("PATH_RATE"))
    except ValueError:
        errors.append(f"LOGDB_PATH_RATE must be a number, not {env('PATH_RATE')!r}")
    from core import branding
    errors.extend(branding.problems())
    import modules
    errors.extend(modules.problems(env("MODULES"), env("MODULES_PATH")))
    host, _, port = env("BIND").rpartition(":")
    if not host or not port.isdigit():
        errors.append(f"LOGDB_BIND must look like 127.0.0.1:8000, not {env('BIND')!r}")

    parser = str(env_path("FASTREADER"))
    if not (os.path.isfile(parser) and os.access(parser, os.X_OK)):
        errors.append(f"parser not found or not executable: {parser} (build it in ../cpp)")
    else:
        try:
            version = subprocess.run([parser, "--version"], capture_output=True, text=True, timeout=10).stdout.strip()
            print(f"\nParser: {version or 'no version output'}")
        except (OSError, subprocess.SubprocessError) as e:
            errors.append(f"parser does not run: {e}")
    decoder = str(env_path("BLACKBOX_DECODE"))
    if not (os.path.isfile(decoder) and os.access(decoder, os.X_OK)):
        warnings.append(f"Blackbox decoder not found or not executable: {decoder} (build it in ../cpp)")

    data = env_path("WEB_DATA")
    if not _writable(data):
        errors.append(f"LOGDB_WEB_DATA {data} is not writable by this user")
    elif data.exists():
        free = shutil.disk_usage(data).free / 1e9
        print(f"Data directory: {data} ({free:.0f} GB free)")
        if free < 2:
            warnings.append(f"only {free:.1f} GB free in {data}")
    logs = log_dir()
    if not _writable(logs):
        errors.append(f"log directory {logs} is not writable by this user (mounted?)")
    elif logs.exists():
        free = shutil.disk_usage(logs).free / 1e9
        print(f"Log directory: {logs} ({free:.0f} GB free)")
        if free < 5:
            warnings.append(f"only {free:.1f} GB free in {logs}")
    if env("BACKUP_DIR"):
        if not _writable(env_path("BACKUP_DIR")):
            errors.append(f"LOGDB_BACKUP_DIR {env_path('BACKUP_DIR')} is not writable by this user (mounted?)")
        if env_bool("BACKUP_EXTERNAL_PERMISSIONS"):
            warnings.append("Backup permissions are externally managed: restrict database/key access with share/host ACLs")
    else:
        warnings.append("LOGDB_BACKUP_DIR is not set: the database is not backed up by `app.py backup`")

    if env("SMTP_HOST"):
        if "@" not in env("MAIL_FROM"):
            errors.append("LOGDB_MAIL_FROM must be the sender address when LOGDB_SMTP_HOST is set")
        for name in ("SMTP_PORT", "MAIL_DAILY_HOUR"):
            if not env(name).isdigit():
                errors.append(f"LOGDB_{name} must be a whole number, not {env(name)!r}")
        if not env("PUBLIC_URL"):
            warnings.append("LOGDB_PUBLIC_URL is not set: emails cannot contain links to pages")
    url = env("PUBLIC_URL") or ""
    secure = env_bool("COOKIE_SECURE")
    if url and not url.startswith(("http://", "https://")):
        errors.append("LOGDB_PUBLIC_URL must start with http:// or https://")
    if url.startswith("https://") and not secure:
        warnings.append("LOGDB_PUBLIC_URL is https but LOGDB_COOKIE_SECURE=0; set it to 1")
    if url.startswith("http://") and secure:
        errors.append("LOGDB_COOKIE_SECURE=1 but LOGDB_PUBLIC_URL is http: logins would not work")
    behind_proxy = env("PROXIES").isdigit() and int(env("PROXIES")) > 0
    if behind_proxy and not host.startswith(("127.", "localhost", "[::1]")):
        warnings.append("LOGDB_PROXIES > 0 while gunicorn listens on a public address: clients could fake their "
                        "address; bind to 127.0.0.1 or set LOGDB_PROXIES=0")
    if not behind_proxy and host.startswith(("127.", "localhost", "[::1]")) and url:
        warnings.append("gunicorn listens on localhost only; if a proxy is in front, set LOGDB_PROXIES=1")
    for switch, path in (("DOCUMENTS", "/documents"), ("TRAINING", "/training"), ("SAFETY", "/safety")):
        if not env_bool(switch):  # see AGENTS.md: the Operations Manual links these pages
            warnings.append(f"LOGDB_{switch} is off: {path}, linked from the Operations Manual, returns 404; "
                            "set it to 1 in production")
    if env_bool("SAFETY"):  # the Safety page has no list of reports: the mail is the only way a report is seen
        if not env("SMTP_HOST"):
            warnings.append("LOGDB_SAFETY is on but LOGDB_SMTP_HOST is not set: safety reports are stored but nobody "
                            "is told about them; set up email (LOGDB_SMTP_HOST, LOGDB_MAIL_FROM)")
        elif not env("MAIL_ADMIN_TO"):
            warnings.append("LOGDB_SAFETY is on without LOGDB_MAIL_ADMIN_TO: safety reports only reach administrators "
                            "who have an email address and have not turned Safety reports off; set LOGDB_MAIL_ADMIN_TO "
                            "to the safety officer's mailbox so every report reaches someone")
    if env_bool("SAML_ENABLED") and not url:
        warnings.append("TU Delft login is enabled: set LOGDB_PUBLIC_URL so the SAML metadata has the right URLs")

    print()
    for w in warnings:
        print(f"warning: {w}")
    for e in errors:
        print(f"ERROR: {e}")
    if not warnings and not errors:
        print("Settings look fine.")
    return len(errors)


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "check"
    if cmd == "example":
        print(example())
    elif cmd == "check":
        sys.exit(1 if check() else 0)
    else:
        sys.exit(__doc__)
