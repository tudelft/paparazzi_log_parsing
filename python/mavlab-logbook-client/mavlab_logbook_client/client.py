"""HTTP client for the flight log database: browser login, the logbook, cached downloads by flight number and
uploads."""
import hashlib
import http.client
import json
import math
import os
import socket
import ssl
import sys
import tempfile
import time
import uuid
import warnings
import webbrowser
import zlib
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlsplit

from . import settings

CHUNK = 1 << 20
TRANSIENT = {408, 429, 500, 502, 503, 504}
SCOPES = ("selected", "all", "log", "flight")
COMMENTS_AGE = 60  # s that a download reuses the logbook for the flight comments


class Error(RuntimeError):
    """Any failure reported by this package."""


class HTTPError(Error):
    def __init__(self, status, message, retry_after=None, code=None):
        super().__init__(f"HTTP {status}: {message}")
        self.status, self.retry_after, self.code = status, retry_after, code


class AuthError(Error):
    """Not signed in, an invalid or expired key, or a login that was denied or timed out."""


class ProcessingFailed(Error):
    """The server could not store or parse an uploaded log."""


def _retry_delay(header, fallback):
    if header:
        try:
            seconds = float(header)
        except ValueError:
            try:
                seconds = (parsedate_to_datetime(header) - datetime.now(timezone.utc)).total_seconds()
            except (ValueError, TypeError, OverflowError):
                return fallback
        if math.isfinite(seconds):
            return max(0, seconds)
    return fallback


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while block := f.read(CHUNK):
            h.update(block)
    return h.hexdigest()


def _flight_ids(flights, kind="flight"):
    if isinstance(flights, (int, str)):
        flights = [flights]
    ids = []
    for f in flights:
        if isinstance(f, bool) or not (isinstance(f, int) or (isinstance(f, str) and f.strip().isdigit())):
            where = "the number in /flight/<number>" if kind == "flight" else "No. on the Logs page"
            raise ValueError(f"a {kind} number is a positive integer ({where}): {f!r}")
        ids.append(int(f))
    return ids


def _write_atomic(target, write):
    """Call write(handle) on a temporary file next to target, then move it into place."""
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=target.parent, prefix="." + target.name[:40] + "-", suffix=".part")
    try:
        with os.fdopen(fd, "wb") as handle:
            write(handle)
        os.replace(temp, target)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise


def _remove_others(old, keep):
    """Delete older exports of the same flight or log."""
    for path in old:
        if path != keep:
            path.unlink(missing_ok=True)


class Client:
    """Connection to one logbook server; usually made with mavlab_logbook_client.connect().

    server: URL or host name (required).
    key: API key, else LOGDB_API_KEY (unless LOGDB_SERVER names another server), else the key of the last
    browser login to the server, else a new browser login (login=False raises AuthError instead).
    Values taken from the environment are announced, and named in errors.
    """

    def __init__(self, server, key=None, *, login=True, insecure=False, timeout=600, retries=3, quiet=False):
        self.allow_login, self.quiet = login, quiet
        env_server = os.environ.get("LOGDB_SERVER")
        self.server = settings.normal_server(server)
        self.key, self.key_source = key, "argument" if key else None
        env_key = os.environ.get("LOGDB_API_KEY")
        if not self.key and env_key and (not env_server or settings.normal_server(env_server) == self.server):
            self.key, self.key_source = env_key, "LOGDB_API_KEY"
        if not self.key:
            stored = settings.entry(self.server)
            if stored and stored.get("key") and not settings.expired(stored):
                self.key, self.key_source = stored["key"], "browser login"
        if self.key_source == "LOGDB_API_KEY":
            self._say("Using LOGDB_API_KEY from the environment.")
        self.timeout, self.retries = timeout, retries
        self._rows = None  # the logbook last read, for the comments: (time, key, rows)
        self._used_cache = False  # the current download fell back to cached copies
        u = urlsplit(self.server)
        self.https = u.scheme == "https"
        self.host, self.port = u.hostname, u.port or (443 if self.https else 80)
        self.prefix = u.path.rstrip("/")
        self.ctx = ssl._create_unverified_context() if insecure else None

    def _origin(self):
        """Where the server and key came from, for error messages."""
        parts = [f"server {self.server}"]
        if self.key_source == "LOGDB_API_KEY":
            parts.append("API key from the environment variable LOGDB_API_KEY")
        elif self.key_source:
            parts.append(f"API key from the {self.key_source}")
        return "; ".join(parts)

    def _say(self, text):
        if not self.quiet:
            print(text, file=sys.stderr, flush=True)

    # --- HTTP ----------------------------------------------------------------------------------------------------
    def _conn(self, timeout=None):
        if self.https:
            return http.client.HTTPSConnection(self.host, self.port, timeout=timeout or self.timeout,
                                               context=self.ctx)
        return http.client.HTTPConnection(self.host, self.port, timeout=timeout or self.timeout)

    def _send(self, method, path, body=None, headers=None, auth=True, sink=None):
        """One request. Returns the decoded JSON, or with sink(response) the sink's result for a 2xx response."""
        h = dict(headers or {})
        if auth:
            h["Authorization"] = f"Bearer {self.key}"
        c = self._conn()
        try:
            c.request(method, self.prefix + path, body=body() if callable(body) else body, headers=h)
            r = c.getresponse()
            if sink is not None and r.status < 400:
                return sink(r)
            raw = r.read()
        finally:
            c.close()
        try:
            data = json.loads(raw)
        except ValueError:
            if r.status < 400:
                raise Error(f"expected JSON from {path}, received HTTP {r.status}") from None
            data = {"error": raw[:200].decode("utf-8", "replace")}
        if r.status >= 400:
            message = data.get("error_description") or data.get("error") if isinstance(data, dict) else data
            raise HTTPError(r.status, message, r.getheader("Retry-After"),
                            data.get("error") if isinstance(data, dict) else None)
        if not isinstance(data, dict):
            raise Error(f"invalid JSON response from {path}")
        return data

    def _request(self, method, path, body=None, headers=None, auth=True, sink=None, retries=None):
        retries = self.retries if retries is None else retries
        relogged = False
        attempt = 0
        while True:
            if auth and not self.key:
                self._need_login()
                relogged = True
            try:
                return self._send(method, path, body, headers, auth, sink)
            except (OSError, http.client.HTTPException, HTTPError) as exc:
                if isinstance(exc, HTTPError) and exc.status == 401 and auth:
                    if relogged or self.key_source in ("argument", "LOGDB_API_KEY") or not self.allow_login:
                        raise AuthError(f"the server refused the API key ({self._origin()}): {exc}") from exc
                    self.key = None  # an expired or revoked stored login: sign in again, once
                    continue
                if isinstance(exc, ssl.SSLCertVerificationError):
                    raise
                if isinstance(exc, HTTPError) and exc.status not in TRANSIENT:
                    raise
                if attempt >= retries:
                    raise
                delay = _retry_delay(exc.retry_after if isinstance(exc, HTTPError) else None, min(60, 2 ** attempt))
                attempt += 1
                self._say(f"Temporary request failure: {exc}; retrying in {delay:g} s.")
                time.sleep(delay)

    def _json(self, method, path, payload=None, **kw):
        body = None if payload is None else json.dumps(payload).encode()
        headers = {"Content-Type": "application/json"} if payload is not None else None
        return self._request(method, path, body, headers, **kw)

    # --- login ---------------------------------------------------------------------------------------------------
    def _need_login(self):
        if not self.allow_login:
            raise AuthError(f"no valid API key for {self.server}: pass key=… or allow the browser login")
        self._browser_login()

    def _browser_login(self, open_browser=True, client=None):
        """Sign in through the browser (RFC 8628 device flow) and store the key, valid for a week.

        Prints a link and a code; the browser opens the link, where you sign in, compare the code and allow it.
        Returns the user (dict with display_name, …)."""
        client = client or f"Python on {socket.gethostname()}"
        start = self._json("POST", "/api/cli-login", {"client": client}, auth=False)
        url = start["verification_uri_complete"]
        self._say(f"To sign in to {self.server}, open\n  {url}\nand check that it shows the code {start['user_code']}.")
        if open_browser:
            try:
                webbrowser.open(url)
            except Exception:  # no browser on this machine: the link above still works elsewhere
                pass
        interval = max(1, int(start.get("interval", 5)))
        deadline = time.monotonic() + int(start.get("expires_in", 600))
        while time.monotonic() < deadline:
            time.sleep(interval)
            try:
                token = self._json("POST", "/api/cli-login/token", {"device_code": start["device_code"]}, auth=False)
            except HTTPError as exc:
                if exc.code == "authorization_pending":
                    continue
                if exc.code == "slow_down":
                    interval += 5
                    continue
                raise AuthError(f"login failed: {exc}") from exc
            self.key, self.key_source = token["access_token"], "browser login"
            user = token.get("user") or {}
            settings.store(self.server, self.key, token.get("expires_at", ""), user.get("display_name", ""))
            self._say(f"Signed in as {user.get('display_name', '?')} until {token.get('expires_at', '?')}.")
            return user
        raise AuthError("login timed out: the code was not confirmed in the browser in time")

    def revoke_all(self):
        """Revoke your API keys from browser logins on the server (all computers, Python and MATLAB) and forget the
        stored one here. Keys made on the account page keep working; revoke those on the account page. Returns the
        number of keys revoked."""
        revoked = self._json("POST", "/api/keys/revoke-all", {})["revoked"]
        stored = settings.entry(self.server)
        if stored and stored.get("expires_at"):
            settings.forget(self.server)
        if self.key_source == "browser login":
            self.key, self.key_source = None, None
        self._say(f"Revoked {revoked} API key(s) on {self.server}.")
        return revoked

    def me(self):
        """The signed-in user (display_name, username, …)."""
        return self._request("GET", "/api/me")["user"]

    def _logbook_rows(self, retries=None):
        """The logbook as the server sends it: one dict per entry, with its comment and its recordings (sources)."""
        def sink(response):
            raw = response.read()
            if response.getheader("Content-Encoding", "").lower() == "gzip":
                raw = zlib.decompress(raw, 31)
            return json.loads(raw)
        rows = self._request("GET", "/api/logbook?compact=1", headers={"Accept-Encoding": "gzip"}, sink=sink,
                             retries=retries)
        if not isinstance(rows, list):
            raise Error("invalid JSON response from /api/logbook")
        rows = [r for r in rows if isinstance(r, dict)]
        self._rows = (time.monotonic(), self.key, rows)
        return rows

    def _say_comments(self, flights=(), logs=(), whole_logs=False):
        """Print the logbook comments of downloaded flights (also when their files were cached): what a comment says
        about a flight, e.g. other propellers, is not in its log. flights: flight numbers; logs: log numbers, for all
        their flights; whole_logs: also the other flights in the logs of `flights`. The download itself succeeded,
        so a logbook that cannot be read is only reported. A logbook read less than COMMENTS_AGE seconds ago is
        used again, so that a loop over flights does not download it each time."""
        if self.quiet:
            return
        if self._used_cache:  # do not wait for the same server once more
            self._say("Flight comments not shown: the server is unreachable or failing.")
            return
        flights, logs = set(flights), set(logs)

        def listed(rows, key="flight_id"):
            return {s.get(key) for r in rows for s in r.get("sources") or [r]}
        try:
            read_at, key, rows = self._rows or (0, None, None)
            if (rows is None or key != self.key or time.monotonic() - read_at > COMMENTS_AGE
                    or flights - listed(rows) or logs - listed(rows, "log_id")):  # one not in it may be new
                rows = self._logbook_rows(retries=0)
        except (OSError, http.client.HTTPException, ValueError, zlib.error, Error) as exc:
            self._say(f"Flight comments not shown, the logbook could not be read: {exc}")
            return
        # an entry can combine several recordings of a flight (SD card and GCS), each with its own flight number
        entries = [(r, [s for s in r.get("sources") or [r] if type(s.get("flight_id")) is int]) for r in rows]
        unlisted = flights - listed(rows)
        if whole_logs:
            logs |= {s.get("log_id") for _, sources in entries for s in sources if s["flight_id"] in flights}
        found = []
        for r, sources in entries:
            comment = (r.get("comment") or "").strip()
            numbers = sorted(s["flight_id"] for s in sources if s["flight_id"] in flights or s.get("log_id") in logs)
            if comment and numbers:
                found.append((numbers, comment))
        for numbers, comment in sorted(found):
            self._say(f"Flight {', '.join(map(str, numbers))}: comment: " + "\n  ".join(comment.splitlines()))
        for number in sorted(unlisted):
            self._say(f"Flight {number}: not listed in the logbook (it may be hidden), so its comment is not shown"
                      + (", nor may those of the other flights in its log." if whole_logs else "."))

    def logbook(self, all=False, tags=None):
        """The logbook flights you may see, newest first, to pick numbers for fetch(); as MATLAB's pprz_logbook.

        Returns one dict per flight: flight (number for fetch), date (takeoff, UTC datetime; None when unknown),
        date_ok (False when the log's clock was not set and no date was entered), aircraft, duration_min, pic,
        project, goal, comment, verdict, simulation (True for a simulated flight), log and tags (list of names). Only
        flights the parser judged real, unless all=True (also "uncertain" and "ground"). tags (a name or a list) keeps
        only flights with any of them; a flight with a tag that is hidden by default is only listed when that tag is
        asked for. Paper records are left out (they have no telemetry).
        pandas.DataFrame(rows) makes a table of it."""
        wanted = {t.casefold() for t in ([tags] if isinstance(tags, str) else tags or [])}
        out = []
        for r in self._logbook_rows():
            if type(r.get("flight_id")) is not int:
                continue  # paper records have no flight number
            if not all and r.get("verdict") in ("uncertain", "ground"):
                continue
            own = [t for t in r.get("tags") or [] if isinstance(t, str)]
            if {t.casefold() for t in r.get("tags_hidden") or [] if isinstance(t, str)} - wanted:
                continue  # a tag hidden by default that was not asked for
            if wanted and not wanted & {t.casefold() for t in own}:
                continue
            utc = r.get("takeoff_utc") or ""
            date_ok = r.get("date_ok") is True
            try:  # ISO 8601, e.g. 2026-11-05T09:59:46.627Z: seconds are enough here
                date = datetime.strptime(utc[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
            except ValueError:
                date = None
            if not date_ok:  # the clock of the log was not set (e.g. 1970): not a date
                date = None
            duration = r.get("duration_s")
            person = r.get("pic_user")
            out.append({
                "flight": r["flight_id"], "date": date, "date_ok": date_ok, "aircraft": r.get("aircraft") or "",
                "duration_min": duration / 60 if isinstance(duration, (int, float)) else None,
                "pic": (person.get("display_name") if isinstance(person, dict) else None) or r.get("pic") or "",
                "project": r.get("project_name") or "", "goal": r.get("goal") or "",
                "comment": r.get("comment") or "", "verdict": r.get("verdict") or "",
                "simulation": bool((r.get("simulation") or {}).get("detected")), "log": r.get("log_id"), "tags": own,
            })
        return out

    # --- downloads -----------------------------------------------------------------------------------------------
    def _download(self, path, target, sha256=None):
        """Stream path into target (decompressing a gzip transfer), checking the SHA-256 when given."""
        def write(handle):
            def sink(response):
                gz = response.getheader("Content-Encoding", "").lower() == "gzip"
                inflate = zlib.decompressobj(31) if gz else None
                digest = hashlib.sha256()
                while block := response.read(CHUNK):
                    if inflate:
                        block = inflate.decompress(block)
                    digest.update(block)
                    handle.write(block)
                if inflate:
                    tail = inflate.flush()
                    digest.update(tail)
                    handle.write(tail)
                return digest.hexdigest()
            handle.seek(0)
            handle.truncate()
            got = self._request("GET", path, headers={"Accept-Encoding": "gzip"}, sink=sink)
            if sha256 and got != sha256:
                raise Error(f"{target.name}: downloaded file does not match the server's SHA-256")
        _write_atomic(target, write)

    def _index(self, flight_id):
        return settings.cache_dir() / "flights" / settings.server_tag(self.server) / f"{flight_id}.json"

    @staticmethod
    def _server_down(exc):
        """The cached copies stand in when the server cannot be reached or fails (HTTP 5xx), not for other errors."""
        return not isinstance(exc, HTTPError) or exc.status >= 500

    def fetch(self, flights=None, scope="selected", force=False, log=None):
        """Download the MATLAB exports (.mat) of flights by number (the number in /flight/<number>), as MATLAB's
        pprz_fetch, and return their paths. fetch(log=4824) (or a list) downloads whole logs by their log number
        (No. on the Logs page) instead, also logs without flights: one file per log, as scope="log".

        scope: "selected" (default) the given flights of each log (10 s before takeoff to 10 s after landing),
        "all" every flight of those logs, "log" the whole log of each (also the time between flights), each one
        file per log in the order the numbers first name it; "flight" one file per number. The files are MATLAB
        v7.3 (HDF5, e.g. for h5py; see matlab/README.md) and exist for Paparazzi logs only: use fetch_raw() for
        the original logs of any format. Exports are cached (see cache_dir(), shared with MATLAB) and reused while
        they would be identical; force=True downloads again. Without a connection, or when the server fails
        (HTTP 5xx), the cached copies are returned with a warning. The logbook comments of the flights in the files
        are printed."""
        if scope not in SCOPES:
            raise ValueError(f"scope must be one of {', '.join(SCOPES)}: {scope!r}")
        folder = settings.cache_dir() / "mat" / settings.server_tag(self.server)
        if (flights is None) == (log is None):
            raise ValueError("give flight numbers or log=<log number>, not both")
        self._used_cache = False
        if log is not None:
            logs = list(dict.fromkeys(_flight_ids(log, "log")))
            paths = [self._mat_log(i, folder, force) for i in logs]
            self._say_comments(logs=logs)
            return paths
        ids = list(dict.fromkeys(_flight_ids(flights)))
        if scope != "flight":
            paths = self._mat_logs(ids, scope, folder, force)
        else:
            paths = []
            for i in ids:
                paths.append(self._mat_flight(i, folder, force))
        self._say_comments(ids, whole_logs=scope in ("all", "log"))
        return paths

    def _mat_log(self, log_id, folder, force):
        """The whole log by its log number: the same cache file as fetch(flights, scope="log")."""
        old = sorted(folder.glob(f"log_{log_id}_log_*.mat"), key=lambda p: p.stat().st_mtime)
        path = f"/api/logs/{log_id}/matlab"
        try:
            job = self._json("POST", path, {"scope": "log", "check": True})
        except (OSError, http.client.HTTPException, HTTPError) as exc:
            if not self._server_down(exc) or not old:
                raise
            self._used_cache = True
            warnings.warn(f"Log {log_id}: server unreachable or failing, using the cached copy ({exc})", stacklevel=3)
            return old[-1]
        target = folder / f"log_{log_id}_log_{job['id'][:16]}.mat"
        if target.is_file() and not force:
            return target
        if job["status"] != "ready":
            job = self._json("POST", path, {"scope": "log", "check": False})
        self._export(job, target, f"Log {log_id}")
        _remove_others(old, target)
        return target

    def _mat_flight(self, flight_id, folder, force):
        old = sorted(folder.glob(f"flight_{flight_id}_*.mat"), key=lambda p: p.stat().st_mtime)
        path = f"/api/flights/{flight_id}/matlab"
        try:
            job = self._json("POST", path, {"check": True})
        except (OSError, http.client.HTTPException, HTTPError) as exc:
            if not self._server_down(exc) or not old:
                raise
            self._used_cache = True
            warnings.warn(f"Flight {flight_id}: server unreachable or failing, using the cached copy ({exc})",
                          stacklevel=3)
            return old[-1]
        target = folder / f"flight_{flight_id}_{job['id'][:16]}.mat"
        if target.is_file() and not force:
            return target
        if job["status"] != "ready":
            job = self._json("POST", path, {"check": False})
        self._export(job, target, f"Flight {flight_id}")
        _remove_others(old, target)
        return target

    def _mat_logs(self, ids, scope, folder, force):
        """One export per log: the server groups the numbers by log."""
        try:
            reply = self._json("POST", "/api/flights/matlab", {"flight_ids": ids, "scope": scope, "check": True})
        except (OSError, http.client.HTTPException, HTTPError) as exc:
            if not self._server_down(exc):
                raise
            return self._mat_offline(ids, scope, folder, exc)
        files = []
        for e in reply["exports"]:
            self._remember(folder, e["flight_ids"], e["log_id"])
            prefix = f"log_{e['log_id']}_{scope}_"
            target = folder / f"{prefix}{e['id'][:16]}.mat"
            files.append(target)
            if target.is_file() and not force:
                continue
            label = f"Log {e['log_id']} (flight {' '.join(map(str, e['flight_ids']))})"
            if e["status"] != "ready":
                e = self._json("POST", "/api/flights/matlab", {"flight_ids": e["flight_ids"], "scope": scope,
                                                               "check": False})["exports"][0]
            self._export(e, target, label)
            if scope != "selected":  # "all" and "log" are the same whichever numbers ask for them
                _remove_others(folder.glob(prefix + "*.mat"), target)
        return files

    def _export(self, job, target, label):
        """Wait until the server has built the export, then download it."""
        last = None
        while job["status"] != "ready":
            if job["status"] in ("failed", "missing"):
                raise Error(f"{label}: the export failed: {job.get('error')}")
            pct = round(100 * float(job.get("progress") or 0))
            if pct != last:
                self._say(f"{label}: preparing the export on the server, {pct}%")
                last = pct
            time.sleep(1)
            job = self._request("GET", f"/api/matlab-exports/{job['id']}")
        self._say(f"{label}: downloading {job.get('filename')}")
        self._download(job["download"], target)

    @staticmethod
    def _known(folder):
        """flight number -> log of earlier downloads (flight_logs.txt in the cache, as MATLAB), for offline use."""
        try:
            lines = (folder / "flight_logs.txt").read_text(encoding="ascii").split("\n")
        except OSError:
            return {}
        return {int(f): int(log) for f, log in (line.split() for line in lines if line.strip())}

    def _remember(self, folder, flight_ids, log_id):
        index = self._known(folder)
        index.update({int(f): int(log_id) for f in flight_ids})
        text = "".join(f"{f} {log}\n" for f, log in index.items())
        _write_atomic(folder / "flight_logs.txt", lambda h: h.write(text.encode()))

    def _mat_offline(self, ids, scope, folder, exc):
        """Without a connection: the newest cached export of each log the numbers belong to."""
        index = self._known(folder)
        if any(i not in index for i in ids):
            raise exc
        files = []
        for log in dict.fromkeys(index[i] for i in ids):
            old = sorted(folder.glob(f"log_{log}_{scope}_*.mat"), key=lambda p: p.stat().st_mtime)
            if not old:
                raise exc
            self._used_cache = True
            warnings.warn(f"Log {log}: server unreachable or failing, using the cached copy ({exc})", stacklevel=4)
            files.append(old[-1])
        return files

    def fetch_raw(self, flights, force=False):
        """Download the original logs of flights by number, untouched, and return one path per log, in the order
        the numbers first name it.

        A path is that of the log's data file (.data, .BFL, .ulg, .bin, …), with a Paparazzi .log next to it.
        Files are cached (see cache_dir()) by their SHA-256 and never go stale; force=True downloads again.
        Without a connection, or when the server fails (HTTP 5xx), the cached copies are returned with a
        warning. The logbook comments of the given flights are printed."""
        paths = []
        self._used_cache = False
        ids = list(dict.fromkeys(_flight_ids(flights)))
        for i in ids:
            paths.append(self._raw(i, force))
        self._say_comments(ids)
        return list(dict.fromkeys(paths))

    def _raw(self, flight_id, force):
        index = self._index(flight_id)
        try:
            info = self._request("GET", f"/api/flights/{flight_id}/files")
        except (OSError, http.client.HTTPException, HTTPError) as exc:
            if not self._server_down(exc):
                raise
            try:
                info = json.loads(index.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                raise exc from None
            folder = settings.cache_dir() / "logs" / info["sha256"]
            if all((folder / f["name"]).is_file() for f in info["files"]):
                self._used_cache = True
                warnings.warn(f"Flight {flight_id}: server unreachable or failing, using the cached copy ({exc})",
                              stacklevel=3)
                return folder / info["files"][0]["name"]
            raise
        folder = settings.cache_dir() / "logs" / info["sha256"]
        for f in info["files"]:
            target = folder / Path(f["name"]).name
            if force or not target.is_file():
                self._say(f"Flight {flight_id}: downloading {target.name}")
                self._download(f["url"], target, info["sha256"] if f["kind"] == "data" else None)
        _write_atomic(index, lambda h: h.write(json.dumps(info).encode()))
        return folder / Path(info["files"][0]["name"]).name

    # --- uploads -------------------------------------------------------------------------------------------------
    def _check(self, digests):
        return self._json("POST", "/api/logs/check", {"sha256": digests})["known"]

    def _post_files(self, files, tags=()):
        """files: list of (stored name, path), streamed as multipart/form-data, with the tags for its flights."""
        boundary = uuid.uuid4().hex
        parts = []
        for name, _ in files:
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="names"\r\n\r\n{name}\r\n'.encode())
        for tag in tags:
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="tags"\r\n\r\n{tag}\r\n'.encode())
        for name, path in files:
            filename = os.path.basename(path).replace('"', "_")
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="{filename}"'
                         "\r\nContent-Type: application/octet-stream\r\n\r\n".encode())
            parts.append(path)
            parts.append(b"\r\n")
        parts.append(f"--{boundary}--\r\n".encode())
        length = sum(len(p) if isinstance(p, bytes) else os.path.getsize(p) for p in parts)

        def body():
            for p in parts:
                if isinstance(p, bytes):
                    yield p
                else:
                    with open(p, "rb") as f:
                        while block := f.read(CHUNK):
                            yield block

        headers = {"Content-Type": f"multipart/form-data; boundary={boundary}", "Content-Length": str(length)}
        return self._request("POST", "/api/upload", body, headers)

    def _wait(self, ingest_id, poll, max_wait):
        started = time.monotonic()
        last = None
        while True:
            result = self._request("GET", f"/api/ingest/{ingest_id}")
            state, log_state = result.get("status"), result.get("log_status")
            if state in ("error", "rejected"):
                raise ProcessingFailed(result.get("error") or f"upload {state}")
            if state in ("stored", "duplicate"):
                if not result.get("log_id"):
                    raise ProcessingFailed(result.get("error") or "the upload has no stored log")
                if log_state == "done":
                    return result
                if log_state == "error":
                    raise ProcessingFailed("parsing failed: " + (result.get("log_error") or "unknown error"))
                if log_state is None:
                    raise ProcessingFailed("the stored log was deleted before it was parsed")
            if time.monotonic() - started >= max_wait:
                raise Error("timed out waiting for processing; the server may still be working")
            if (state, log_state) != last:
                self._say(f"Upload {ingest_id}: {state}" + (f", parser {log_state}" if log_state else ""))
                last = (state, log_state)
            time.sleep(poll)

    def upload(self, paths, name=None, wait=False, skip_existing=True, poll=5, max_wait=3600, tags=None):
        """Upload log files and return one receipt (dict) per log, in order.

        A Paparazzi .data (or its .log) is sent together with the file of the same name next to it; other formats
        (.BFL, .ulg, .bin, .tlog, …) on their own. name is the stored name of a single file (default: its file
        name); a folder in it, such as "Hex 1/LOG00030.BFL", can link the log to that fleet aircraft. A log that
        you already uploaded is skipped (status "skipped") unless skip_existing=False. With wait=True the call
        returns once the server has parsed each log (status "done", with log_id and flight_ids for fetch())
        and raises ProcessingFailed if storing or parsing failed. tags (a name or a list) are given to the flights
        of the uploaded logs; a new name makes a new tag. A skipped log does not get them."""
        tags = [tags] if isinstance(tags, str) else list(tags or [])
        if any(not isinstance(t, str) or not t.strip() or "," in t or len(t.strip()) > 40 for t in tags):
            raise ValueError("a tag has 1 to 40 characters and no commas")
        tags = [t.strip() for t in tags]
        if isinstance(paths, (str, os.PathLike)):
            paths = [paths]
        paths = [Path(p) for p in paths]
        if name is not None and len(paths) != 1:
            raise ValueError("name can only be given for a single file")
        groups, seen = [], set()
        for path in paths:
            if not path.is_file():
                raise FileNotFoundError(path)
            stored = (name or path.name).replace(os.sep, "/")
            files, paired = [(stored, path)], False
            ext = path.suffix.lower()
            if ext in (".data", ".log"):
                other = ".log" if ext == ".data" else ".data"
                companion = next((c for c in (path.with_suffix(other), path.with_suffix(other.upper())) if c.is_file()),
                                 None)
                if companion:
                    pair = {ext: path, other: companion}
                    stem = stored.rsplit(".", 1)[0]
                    files, paired = [(stem + ".data", pair[".data"]), (stem + ".log", pair[".log"])], True
                elif ext == ".data":
                    raise FileNotFoundError(f"no matching .log next to {path}")
                # else: a .log on its own (an ArduPilot text log)
            key = os.path.realpath(files[0][1])
            if key not in seen:
                seen.add(key)
                groups.append((files, paired))
        receipts = []
        for files, paired in groups:
            label = files[0][0]
            if skip_existing:
                digest = sha256_file(files[0][1])
                known = self._check([digest]).get(digest)
                if known and known.get("mine", True) and (known.get("has_log") or not paired):
                    self._say(f"{label}: already on the server")
                    receipts.append({"name": label, "status": "skipped", "reason": "already uploaded"})
                    continue
            self._say(f"{label}: uploading")
            results = self._post_files(files, tags).get("results")
            if not isinstance(results, list) or len(results) != 1 or not isinstance(results[0], dict):
                raise Error("the server returned an invalid upload receipt")
            receipt = results[0]
            if receipt.get("status") != "accepted" or type(receipt.get("ingest_id")) is not int:
                raise Error(f"{label}: " + (receipt.get("reason") or f"upload not accepted: {receipt}"))
            if wait:
                result = self._wait(receipt["ingest_id"], poll, max_wait)
                receipt.update(status="done", log_id=result["log_id"], flight_ids=result.get("flight_ids", []))
            receipts.append(receipt)
        return receipts
