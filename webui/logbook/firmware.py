"""Cached GitHub firmware evidence and explicitly uncertain GPS week estimates."""
import hashlib
import json
import logging
import math
import re
import threading
import time
from datetime import datetime, timezone
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from core import db


WEEK = 604800
GPS_EPOCH = 315964800
LEAPS = (362793600, 394329600, 425865600, 489024000, 567993600, 631152000,
         662688000, 709948800, 741484800, 773020800, 820454400, 867715200,
         915148800, 1136073600, 1230768000, 1341100800, 1435708800, 1483228800)
logger = logging.getLogger(__name__)
_lock = threading.Lock()
_search_paused_until = 0  # GitHub allows few searches a minute; a pause of the search leaves the direct lookups going
UPSTREAM = "paparazzi/paparazzi"
MAX_SEARCH_WAITS = 5  # in a row without an answer: then a round stops waiting for the search
PAUSING = ("github_access_or_rate_limit", "github_unavailable", "github_error")  # no lookups at all for a while


class LookupError(Exception):
    def __init__(self, resolution, message, retry_after=300):
        super().__init__(message)
        self.resolution = resolution
        self.retry_after = retry_after


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, _req, _fp, _code, _msg, _headers, _newurl):
        return None


def repositories(value):
    result = []
    for name in re.split(r"[\s,]+", value.strip()):
        if not name:
            continue
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+", name) or name.split("/")[1] in (".", ".."):
            raise ValueError("GitHub repositories must be owner/repository names, separated by commas or whitespace.")
        if name.lower() != UPSTREAM and name.lower() not in [r.lower() for r in result]:
            result.append(name)
    return result


def request_json(path, token):
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "PaparazziLogParsing-firmware",
               "X-GitHub-Api-Version": "2022-11-28"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        # Do not forward credentials through redirects or follow URLs supplied by API responses.
        with build_opener(NoRedirects()).open(Request("https://api.github.com" + path, headers=headers), timeout=5) as response:
            raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise LookupError("invalid_response", "GitHub returned an oversized response.")
        return json.loads(raw)
    except HTTPError as exc:
        if exc.code == 404 or (exc.code == 409 and "is empty" in github_message(exc)):  # a repository without commits
            return None
        if exc.code in (403, 429):
            reset = exc.headers.get("X-RateLimit-Reset", "")
            retry = exc.headers.get("Retry-After", "")
            if (exc.code == 403 and not retry and exc.headers.get("X-RateLimit-Remaining") != "0"
                    and "rate limit" not in github_message(exc).lower()):  # the secondary limit has no header
                raise LookupError("github_access_denied",
                                  "GitHub denied access to a repository; check the token's access and retry later.") from exc
            waits = [int(retry)] if retry.isdigit() else []
            if reset.isdigit() and exc.headers.get("X-RateLimit-Remaining") == "0":
                waits.append(int(reset) - int(time.time()) + 1)
            delay = max(60, *waits) if waits else 300  # the search limit is per minute
            raise LookupError("github_access_or_rate_limit",
                              "GitHub denied access or rate-limited firmware lookups; check token access and retry later.",
                              min(delay, 86400)) from exc
        if exc.code == 422:
            if is_unknown_commit(exc):
                return None
            raise LookupError("revision_ambiguous", "GitHub could not uniquely resolve the revision.") from exc
        raise LookupError("github_error", f"GitHub firmware lookup returned HTTP {exc.code}; retry later.") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise LookupError("github_unavailable", "Could not reach GitHub for firmware metadata; retry later.") from exc
    except (ValueError, UnicodeError) as exc:
        raise LookupError("invalid_response", "GitHub returned invalid firmware metadata.") from exc


def github_message(error):
    """What GitHub says in an error answer; it can be read once."""
    try:
        return str(json.loads(error.read(10_000))["message"])
    except (ValueError, KeyError, TypeError, AttributeError, OSError):
        return ""


def is_unknown_commit(error):
    """GitHub answers 422, not 404, for a hash that is not in a repository it may read."""
    return github_message(error).startswith("No commit found")


def commit_metadata(data, revision, repository):
    try:
        full = data["sha"]
        if not re.fullmatch(r"[0-9a-f]{40}", full) or not full.startswith(revision.lower()):
            raise ValueError("Hash mismatch")
        committed = epoch(data["commit"]["committer"]["date"])
        authored = epoch(data["commit"]["author"]["date"])
        return {"resolution": "resolved", "commit": full, "repository": repository,
                "committed_at": iso(committed), "authored_at": iso(authored)}
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError, OSError) as exc:
        raise LookupError("invalid_metadata", "GitHub returned incomplete or inconsistent commit metadata.") from exc


def commit_in(repository, revision, token):
    try:
        data = request_json(f"/repos/{repository}/commits/{revision}", token)
    except LookupError as exc:
        if exc.resolution != "github_access_denied":
            raise
        raise LookupError(exc.resolution, f"GitHub denied access to {repository}; check the token's access.") from exc
    return commit_metadata(data, revision, repository) if data is not None else None


def search_public(revision, token):
    """The commit in a public fork of Paparazzi, found by GitHub's commit search (default branches only)."""
    global _search_paused_until
    if time.time() < _search_paused_until:
        raise LookupError("search_rate_limited", "GitHub commit search is rate-limited; retry later.",
                          _search_paused_until - time.time())
    query = urlencode({"q": f"hash:{revision} is:public", "per_page": 100})
    try:
        search = request_json("/search/commits?" + query, token)
    except LookupError as exc:
        if exc.resolution == "github_access_denied":
            raise LookupError(exc.resolution, "GitHub denied the commit search; check the token's access.") from exc
        if exc.resolution != "github_access_or_rate_limit":
            raise
        _search_paused_until = time.time() + exc.retry_after
        raise LookupError("search_rate_limited", "GitHub commit search is rate-limited; retry later.",
                          exc.retry_after) from exc
    if (not isinstance(search, dict) or not isinstance(search.get("items"), list)
            or type(search.get("total_count")) is not int or type(search.get("incomplete_results")) is not bool):
        raise LookupError("invalid_response", "GitHub returned an invalid commit search response.")
    items = search["items"]
    if search.get("incomplete_results") or search.get("total_count", 0) > len(items):
        raise LookupError("search_incomplete", "GitHub commit search was incomplete; retry firmware resolution later.")
    if any(not isinstance(item, dict) or not isinstance(item.get("sha"), str) for item in items):
        raise LookupError("invalid_response", "GitHub search returned invalid commit entries.")
    hashes = {item["sha"] for item in items}
    if any(not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{40}", value)
           or not value.startswith(revision.lower()) for value in hashes):
        raise LookupError("invalid_response", "GitHub search returned an inconsistent commit hash.")
    if len(hashes) > 1:
        raise LookupError("revision_ambiguous", "The abbreviated firmware hash matches multiple full commits.")
    for item in items:
        repo_data = item.get("repository")
        name = repo_data.get("full_name", "") if isinstance(repo_data, dict) else ""
        try:
            names = repositories(name)
        except (ValueError, AttributeError) as exc:
            raise LookupError("invalid_response", "GitHub search returned an invalid repository name.") from exc
        if len(names) != 1:
            raise LookupError("invalid_response", "GitHub search returned an invalid repository name.")
        name = names[0]
        # Global search can contain unrelated repositories; accept only the Paparazzi fork network.
        try:
            repo = request_json(f"/repos/{name}", token)
        except LookupError as exc:
            if exc.resolution != "github_access_denied":
                raise
            continue  # e.g. a fork that GitHub blocked: the commit can be in another one
        source = repo.get("source") if isinstance(repo, dict) else None
        if isinstance(source, dict) and source.get("full_name") == UPSTREAM:
            result = commit_in(name, revision, token)
            if result:
                return result
    return None


def lookup(revision, extra, token, repository_tokens=None):
    """Look in Paparazzi, the configured repositories and then public forks. One that fails does not stop the others;
    its error is only raised when the commit is found nowhere. repository_tokens(names) gives {name: token} for the
    configured repositories that need another token than the general one."""
    failures = []

    def attempt(find, *args):
        try:
            return find(*args)
        except LookupError as exc:
            if exc.resolution == "github_unavailable":  # the others would only time out as well
                raise
            if exc.resolution in PAUSING and args[0] != UPSTREAM:  # only this place fails: no pause for the others
                exc.resolution = "repository_unavailable"
            failures.append(exc)
            return None

    result = attempt(commit_in, UPSTREAM, revision, token)
    if result:
        return result
    tokens = repository_tokens(extra) if repository_tokens and extra else {}
    for name in extra:
        result = attempt(commit_in, name, revision, tokens.get(name) or token)
        if result:
            return result
    result = attempt(search_public, revision, token)
    if result:
        return result
    if failures:
        limited = [exc for exc in failures if exc.resolution == "search_rate_limited"]
        # A round waits for the search limit, so that counts before a configured repository that failed
        raise limited[0] if limited and failures[0].resolution not in PAUSING else failures[0]
    return {"resolution": "revision_unresolved",
            "lookup_warning": "Firmware revision was not found. Private repositories may be inaccessible; check configured repositories/token and retry."}


def iso(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def epoch(value):
    instant = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if instant.tzinfo is None:
        raise ValueError("Firmware timestamps must have a timezone")
    return instant.timestamp()


def forget_misses(con):
    """Try every unresolved revision again, except while GitHub asks to wait."""
    with db.write_lock:
        con.execute("DELETE FROM firmware_cache WHERE expires_at IS NOT NULL AND cache_key NOT LIKE '%/backoff'")
        con.commit()


def resolve(con, revision, extra_repositories="", token=None, enabled=True, repository_tokens=None):
    """Persist immutable successes and short-lived failures without storing credentials. A success stays valid when
    the repositories or token change; a failure does not."""
    if not revision or not re.fullmatch(r"[0-9a-fA-F]{7,40}", revision):
        return {"resolution": "revision_missing"}
    if not enabled:
        return {"resolution": "lookup_disabled"}
    try:
        extra = repositories(extra_repositories)
    except ValueError as exc:
        logger.warning("Firmware lookup configuration: %s", exc)
        return {"resolution": "configuration_error", "lookup_warning": str(exc)}
    scope = hashlib.sha256(json.dumps([extra, token or ""]).encode()).hexdigest()
    key = scope + "/" + revision.lower()
    found = "commit/" + revision.lower()
    backoff = scope + "/backoff"

    def cached(cache_key):
        row = con.execute("SELECT payload,expires_at FROM firmware_cache WHERE cache_key=?", (cache_key,)).fetchone()
        return json.loads(row[0]) if row and (row[1] is None or row[1] > time.time()) else None

    def save(cache_key, result, expires):
        def write():
            with db.write_lock:
                con.execute("INSERT OR REPLACE INTO firmware_cache(cache_key,payload,expires_at) VALUES (?,?,?)",
                            (cache_key, json.dumps(result), expires))
                con.commit()
        db.retry_locked(write, con)

    with _lock:
        result = cached(found) or cached(key) or cached(backoff)
        if result is not None:
            return result
        ttl = 3600
        try:
            result = lookup(revision.lower(), extra, token, repository_tokens)
        except LookupError as exc:
            logger.warning("Firmware revision %s: %s", revision, exc)
            result = {"resolution": exc.resolution, "lookup_warning": str(exc)}
            ttl = exc.retry_after
            if exc.resolution in PAUSING:
                save(backoff, result, time.time() + ttl)
        if result["resolution"] == "revision_unresolved":
            logger.warning("Firmware revision %s: %s", revision, result["lookup_warning"])
        if result["resolution"] == "resolved":
            save(found, result, None)
        else:
            save(key, result, time.time() + ttl)
        return result


def gps_to_utc(gps):
    offset = 0
    for leap in LEAPS:
        if gps >= leap + offset + 1:
            offset += 1
    return gps - offset


def set_absolute_times(obj, start):
    if isinstance(obj, dict):
        if "utc" in obj and obj.get("time_s") is not None:
            obj["utc"] = iso(start + obj["time_s"])
        for value in obj.values():
            set_absolute_times(value, start)
    elif isinstance(obj, list):
        for value in obj:
            set_absolute_times(value, start)


def note_commit_dates(timing, start):
    """Mark a recorded date before the firmware's latest commit; gives that commit's time, None without one."""
    commits = [epoch(v["committed_at"]) for v in timing["firmware"] if v.get("resolution") == "resolved"]
    reasons = timing.setdefault("reasons", [])
    if not commits:
        return None
    latest = max(commits)
    if start and epoch(start) < latest - 86400:
        if "recorded_date_predates_firmware" not in reasons:
            reasons.append("recorded_date_predates_firmware")
        timing["firmware_warning"] = "Recorded date predates the firmware commit; commit dates are supporting evidence only."
        if timing.get("status") != "unknown":
            timing["status"] = "conflicting"
    return latest


def unresolved(timing):
    """The versions with a hash whose commit was not found (or not looked up)."""
    return [v for v in (timing or {}).get("firmware") or [] if v.get("revision") and v.get("resolution") != "resolved"]


class SearchWaiter:
    """Looks up commits and waits while GitHub limits the search, instead of skipping the search. waiting(True) is
    called before a wait and waiting(False) after it."""

    def __init__(self, waiting):
        self.waiting = waiting
        self.waits = 0  # in a row, without an answer

    def resolve(self, con, revision, **lookup_options):
        result = resolve(con, revision, **lookup_options)
        while result["resolution"] == "search_rate_limited" and self.waits < MAX_SEARCH_WAITS:
            self.waits += 1
            self.waiting(True)
            time.sleep(max(0, _search_paused_until - time.time()) + 1)  # the stored miss expires with the pause
            self.waiting(False)
            result = resolve(con, revision, **lookup_options)
        if result["resolution"] != "search_rate_limited":
            self.waits = 0
        return result


def retry_stored(con, log_ids, progress=lambda *counts: None, waiting=lambda is_waiting: None, **lookup_options):
    """Look up the unresolved commits of parsed logs again, without parsing them. Dates are not estimated here: that
    needs a re-parse. progress(done, found, unanswered) is called before each log and at the end; unanswered are logs
    GitHub gave no complete answer for. For waiting, see SearchWaiter. Returns how many logs got a commit."""
    waiter = SearchWaiter(waiting)
    updated = unanswered = 0
    for done, log_id in enumerate(log_ids):
        progress(done, updated, unanswered)
        row = con.execute("SELECT timing, start_utc FROM logs WHERE id=? AND status='done'", (log_id,)).fetchone()
        timing = json.loads(row["timing"]) if row and row["timing"] else None
        versions = unresolved(timing)
        if not versions:
            continue
        for version in versions:
            result = waiter.resolve(con, version["revision"], **lookup_options)
            version.pop("lookup_warning", None)
            version.update(result)
        note_commit_dates(timing, row["start_utc"])

        def write(text=json.dumps(timing), before=row["timing"], log_id=log_id):
            with db.write_lock:  # not over a parse that finished meanwhile
                con.execute("UPDATE logs SET timing=? WHERE id=? AND status='done' AND timing=?", (text, log_id, before))
                con.commit()

        db.retry_locked(write, con)
        updated += any(version["resolution"] == "resolved" for version in versions)
        unanswered += (all(version["resolution"] != "resolved" for version in versions)
                       and any(version["resolution"] != "revision_unresolved" for version in versions))
    progress(len(log_ids), updated, unanswered)
    return updated


def enrich(doc, con, extra_repositories="", token=None, enabled=True, repository_tokens=None):
    """Enrich parser diagnostics before paths and database rows are persisted."""
    log = doc.get("log", {})
    timing = log.get("timing")
    if not timing or "firmware" not in timing:
        return
    versions = timing["firmware"]
    for version in versions:
        version.update(resolve(con, version.get("revision"), extra_repositories, token, enabled, repository_tokens))
    start = log.get("start_utc")
    latest = note_commit_dates(timing, start)
    if latest is None or timing.get("status") != "unknown":
        return
    reasons = timing["reasons"]
    evidence = timing.get("gps_evidence", [])
    usable = [e for e in evidence if e.get("week_zero_samples", 0) >= 3
              and e.get("week_zero_span_s", 0) >= 30
              and e.get("week_zero_offset_spread_s", math.inf) <= 5
              and e.get("weeks") == [{"value": 0, "samples": e.get("samples")}]]
    unresolved_aircraft = {v["ac_id"] for v in versions if v["resolution"] != "resolved"}
    resolved_aircraft = {v["ac_id"] for v in versions if v["resolution"] == "resolved"} - unresolved_aircraft
    if not usable or len(usable) != len(evidence) or any(e["ac_id"] not in resolved_aircraft for e in usable):
        reasons.append("firmware_week_estimate_insufficient_evidence")
        return
    offsets = [e["week_zero_start_tow_s"] for e in usable]
    aligned = [offsets[0] + ((v - offsets[0] + WEEK / 2) % WEEK - WEEK / 2) for v in offsets]
    if max(aligned) - min(aligned) > 5:
        reasons.append("firmware_week_estimate_aircraft_conflict")
        return
    tow = sum(aligned) / len(aligned)
    commit_gps = latest + sum(latest >= leap for leap in LEAPS)
    gps_start = GPS_EPOCH + math.floor((commit_gps - GPS_EPOCH - tow) / WEEK) * WEEK + tow
    candidate = gps_to_utc(gps_start)
    if candidate < latest:
        candidate = gps_to_utc(gps_start + WEEK)
    if candidate < 946684800 or candidate > datetime.now(timezone.utc).timestamp() + 86400:
        reasons.append("firmware_week_estimate_date_implausible")
        return
    timing["parsed_source"] = timing["source"]
    timing["source"] = "firmware_gps_estimated"
    timing["status"] = "estimated"
    timing["estimated"] = True
    timing["estimate"] = {
        "basis": "first_gps_week_compatible_start_on_or_after_latest_firmware_commit",
        "firmware_committed_at": iso(latest), "week_uncertain": True,
        "alternative_interval_days": 7,
        "warning": "Estimated week: assumes flight within seven days after the firmware commit. Later weeks are possible; dirty firmware may contain unrecorded changes.",
    }
    timing["effective_start_utc"] = iso(candidate)
    timing["correction_s"] = candidate - epoch(start) if start else None
    reasons.append("firmware_gps_week_estimated")
    log["start_utc"] = iso(candidate)
    for key, relative in (("first_data_utc", "first_data_time_s"), ("end_utc", "end_time_s")):
        log[key] = iso(candidate + log[relative])
    for aircraft in doc.get("aircraft", []):
        span = aircraft.get("data_span", {})
        for key, relative in (("first_utc", "first_time_s"), ("last_utc", "last_time_s")):
            if relative in span:
                span[key] = iso(candidate + span[relative])
        set_absolute_times(aircraft, candidate)
