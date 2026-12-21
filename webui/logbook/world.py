"""The 3D world around a flight: map and aerial photo tiles and buildings, fetched once and kept on local disk.

Flights are mostly flown at the same few places, so every tile and every block of buildings is fetched from its
service once and served from WEB_DATA/world_cache afterwards (refreshed after LOGDB_WORLD_CACHE_DAYS; a stale copy is
still served when the service cannot be reached). The cache is limited to LOGDB_WORLD_CACHE_MB: the copies used
longest ago go first. The browser only talks to this server, which also keeps the public tile servers within their
usage rules (one fetch per tile, a User-Agent that says who asks).

Sources: OpenStreetMap map tiles everywhere; in the Netherlands the PDOK aerial photo and the 3D BAG buildings
(measured heights); elsewhere, and where the 3D BAG has none, OpenStreetMap buildings from Overpass (height tag, else
levels x 3 m, else a guess).
"""
import json
import math
import os
import threading
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from flask import Response, abort, jsonify, request

import web
from core import config

routes = web.Routes()

USER_AGENT = "paparazzi-log-parsing flight logbook (3D view; github.com/tudelft/paparazzi_log_parsing)"
TILES = {  # source: (url, content type, highest zoom)
    "map": ("https://tile.openstreetmap.org/{z}/{x}/{y}.png", "image/png", 19),
    "aerial": ("https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/{z}/{x}/{y}.jpeg",
               "image/jpeg", 19),
}
NL = (50.7, 3.2, 53.7, 7.3)  # south, west, north, east: around the Netherlands (the aerial photo and the 3D BAG)
BUILDING_ZOOM = 15           # buildings are fetched and cached per map tile of this zoom (about 1 km)
BAG_URL = "https://data.3dbag.nl/api/BAG3D/wfs"
BAG_PAGE, BAG_PAGES = 3000, 5
GUESS_HEIGHT_M = 6.0
# at most this many requests to the services at once; buildings apart, so a slow Overpass never holds up the map
_fetching = {"tiles": threading.BoundedSemaphore(4), "buildings": threading.BoundedSemaphore(2)}
_sweep = {"at": 0.0, "lock": threading.Lock()}
_busy = {"lock": threading.Lock(), "paths": {}}  # one fetch per cached file at a time
FAILED_WAIT = 86400  # seconds before buildings that could not be fetched are asked again


BROWSER_CACHE = "private, max-age=31536000"  # browsers keep tiles and buildings a year (they hardly ever change)


def _answer(data, mimetype):
    """A response browsers keep (BROWSER_CACHE) and check again with its ETag (304 when unchanged)."""
    response = Response(data, mimetype=mimetype)
    response.headers["Cache-Control"] = BROWSER_CACHE
    response.add_etag()
    return response.make_conditional(request)


def cache_dir():
    return Path(web.DATA_DIR) / "world_cache"


def tile_bounds(z, x, y):
    """(south, west, north, east) of a web map tile."""
    n = 2 ** z
    lat = lambda t: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * t / n))))
    return lat(y + 1), x / n * 360 - 180, lat(y), (x + 1) / n * 360 - 180


def in_nl(south, west, north, east):
    return south < NL[2] and north > NL[0] and west < NL[3] and east > NL[1]


def _valid_tile(z, x, y, top):
    return 0 <= z <= top and 0 <= x < 2 ** z and 0 <= y < 2 ** z


def _get(url, timeout=20, accept=None, slots="tiles"):
    headers = {"User-Agent": USER_AGENT}
    if accept:
        headers["Accept"] = accept
    with _fetching[slots], urlopen(Request(url, headers=headers), timeout=timeout) as response:
        return response.read()


def cached(path, fetch):
    """The bytes kept at path, fetched again (by fetch()) when missing or older than LOGDB_WORLD_CACHE_DAYS; a stale
    copy when the service fails. None when there is neither."""
    days = config.env_float("WORLD_CACHE_DAYS", 90.0)
    try:
        st = path.stat()
    except OSError:
        st = None
    if st and time.time() - st.st_mtime < days * 86400:
        data = _read(path, st)
        if data is not None:
            return data
    with _busy["lock"]:
        lock, users = _busy["paths"].get(path, (threading.Lock(), 0))
        _busy["paths"][path] = (lock, users + 1)
    try:
        with lock:  # a second request for the same file waits for the first one and reuses its result
            return _fetch(path, fetch, days)
    finally:
        with _busy["lock"]:
            lock, users = _busy["paths"][path]
            if users > 1:
                _busy["paths"][path] = (lock, users - 1)
            else:
                del _busy["paths"][path]


def _read(path, st):
    try:
        data = path.read_bytes()
        if time.time() - st.st_atime > 86400:  # the last use, for the size limit (at most once a day)
            os.utime(path, (time.time(), st.st_mtime))
        return data
    except OSError:
        return None


def _fetch(path, fetch, days):
    try:
        st = path.stat()
    except OSError:
        st = None
    if st and time.time() - st.st_mtime < days * 86400:  # fetched meanwhile by another request
        data = _read(path, st)
        if data is not None:
            return data
    try:
        data = fetch()
    except (HTTPError, URLError, OSError, ValueError):
        data = None
    if data is None:
        try:
            return path.read_bytes() if st else None
        except OSError:
            return None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(path.name + f".{os.getpid()}.{threading.get_ident()}.part")
        part.write_bytes(data)
        os.replace(part, path)
        sweep_later()
    except OSError:
        pass  # served without keeping it (disk full or not writable)
    return data


def sweep_later():
    """At most once an hour: remove the copies used longest ago while the cache is over LOGDB_WORLD_CACHE_MB."""
    with _sweep["lock"]:
        if time.time() - _sweep["at"] < 3600:
            return
        _sweep["at"] = time.time()
    threading.Thread(target=sweep, daemon=True).start()


def sweep(limit_bytes=None):
    limit = limit_bytes if limit_bytes is not None else config.env_float("WORLD_CACHE_MB", 2000.0) * 1e6
    files = []
    for root, _dirs, names in os.walk(cache_dir()):
        for name in names:
            path = Path(root) / name
            try:
                st = path.stat()
            except OSError:
                continue
            files.append((st.st_atime, st.st_size, path))
    total = sum(size for _at, size, _p in files)
    for _at, size, path in sorted(files, key=lambda f: f[0]):
        if total <= limit * .9:
            break
        try:
            path.unlink()
            total -= size
        except OSError:
            pass
    return total


def _height(tags):
    """A building's height from its OpenStreetMap tags: height, else levels x 3 m (+1 m roof), else a guess."""
    for key in ("height", "building:height"):
        try:
            value = float(str(tags.get(key, "")).replace("m", "").strip())
            if 0 < value < 1000:
                return value
        except ValueError:
            pass
    try:
        levels = float(tags.get("building:levels", ""))
        if 0 < levels < 300:
            return levels * 3 + 1
    except ValueError:
        pass
    return GUESS_HEIGHT_M


def _ring(points):
    """[[lat, lon], ...] rounded to about 10 cm, or None when it is no area."""
    ring = [[round(lat, 6), round(lon, 6)] for lat, lon in points]
    return ring if len(ring) >= 4 else None


def bag_buildings(south, west, north, east):
    """3D BAG buildings (LoD 1.2) touching the box: measured height above the ground (70th percentile of the roof)."""
    out = []
    for page in range(BAG_PAGES):
        params = {"service": "WFS", "version": "2.0.0", "request": "GetFeature", "typeNames": "BAG3D:lod12",
                  "outputFormat": "application/json", "srsName": "EPSG:4326", "count": BAG_PAGE,
                  "startIndex": page * BAG_PAGE, "propertyName": "geom,identificatie,b3_h_70p,b3_h_maaiveld",
                  "bbox": f"{south},{west},{north},{east},urn:ogc:def:crs:EPSG::4326"}
        features = json.loads(_get(BAG_URL + "?" + urlencode(params), timeout=40, slots="buildings")).get("features") or []
        for f in features:
            p, geometry = f.get("properties") or {}, f.get("geometry") or {}
            try:
                height = float(p["b3_h_70p"]) - float(p.get("b3_h_maaiveld") or 0)
            except (KeyError, TypeError, ValueError):
                continue
            polygons = [geometry.get("coordinates")] if geometry.get("type") == "Polygon" else \
                geometry.get("coordinates") if geometry.get("type") == "MultiPolygon" else []
            for k, polygon in enumerate(polygons or []):
                ring = polygon and _ring([(c[1], c[0]) for c in polygon[0]])
                if ring and 0 < height < 1000:
                    out.append({"id": f"b{p.get('identificatie') or f.get('id')}.{k}", "h": round(height, 1),
                                "ring": ring})
        if len(features) < BAG_PAGE:
            break
    return out


def osm_buildings(south, west, north, east):
    """OpenStreetMap buildings (ways) touching the box, from Overpass."""
    query = f"[out:json][timeout:20];way[building]({south},{west},{north},{east});out geom;"
    url = config.env("OVERPASS_URL", "https://overpass-api.de/api/interpreter") + "?" + urlencode({"data": query})
    data = json.loads(_get(url, timeout=25, accept="application/json", slots="buildings"))
    out = []
    for w in data.get("elements") or []:
        tags = w.get("tags") or {}
        ring = _ring([(p["lat"], p["lon"]) for p in w.get("geometry") or [] if "lat" in p and "lon" in p])
        if ring and tags.get("building") not in ("no", "roof"):
            out.append({"id": f"w{w.get('id')}", "h": _height(tags), "ring": ring})
    return out


def buildings(x, y):
    """The buildings of one tile at BUILDING_ZOOM: {"source": "3dbag" | "osm", "buildings": [...]}."""
    box = tile_bounds(BUILDING_ZOOM, x, y)
    if in_nl(*box):
        try:
            found = bag_buildings(*box)
            if found:
                return {"source": "3dbag", "buildings": found}
        except (HTTPError, URLError, OSError, ValueError):
            pass  # OpenStreetMap instead
    return {"source": "osm", "buildings": osm_buildings(*box)}


@routes.get("/api/world/tile/<source>/<int:z>/<int:x>/<int:y>")
def world_tile(source, z, x, y):
    web.session_required()
    if source not in TILES or not _valid_tile(z, x, y, TILES[source][2]):
        abort(404)
    url, kind, _top = TILES[source]
    if source == "aerial" and not in_nl(*tile_bounds(z, x, y)):
        abort(404)
    data = cached(cache_dir() / source / str(z) / str(x) / f"{y}.{kind.split('/')[1]}",
                  lambda: _get(url.format(z=z, x=x, y=y)))
    if data is None:
        abort(502)
    return _answer(data, kind)


@routes.get("/api/world/buildings/<int:x>/<int:y>")
def world_buildings(x, y):
    web.session_required()
    if not _valid_tile(BUILDING_ZOOM, x, y, BUILDING_ZOOM):
        abort(404)
    path = cache_dir() / "buildings" / str(BUILDING_ZOOM) / str(x) / f"{y}.json"
    failed = path.with_name(path.name + ".failed")

    def fetch():
        try:  # failed recently (also while this request waited for another one): not asked again yet
            if time.time() - failed.stat().st_mtime < FAILED_WAIT:
                return None
        except OSError:
            pass
        try:
            return json.dumps(buildings(x, y), separators=(",", ":")).encode()
        except (HTTPError, URLError, OSError, ValueError):
            try:
                failed.parent.mkdir(parents=True, exist_ok=True)
                failed.touch()
            except OSError:
                pass
            return None

    data = cached(path, fetch)
    if data is None:  # no buildings this time: asked again after FAILED_WAIT, not by every view
        response = jsonify(source=None, buildings=[], error="The buildings could not be fetched; try again later.")
        response.headers["Cache-Control"] = "no-store"
        return response
    return _answer(data, "application/json")
