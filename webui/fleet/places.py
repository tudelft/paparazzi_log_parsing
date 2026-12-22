"""Locations: named places (shapes drawn on a map) for takeoff and landing, the Locations page and the CSV import.

app.py adds the routes (web.Routes).
"""
import csv
from datetime import datetime
import json
import math
import os
import re

from flask import Response, abort, g, jsonify, request, send_from_directory


from catalogs import categories
from core import countries
from core import storage
from core import db
from fleet import fleet, ground_risk
from logbook import historical, home
from catalogs import operators
import web
from core.config import env_bool

routes = web.Routes()


# ---------------------------------------------------------------------------------------------------------------------
# Named places (shapes drawn on a map) for takeoff/landing locations
# ---------------------------------------------------------------------------------------------------------------------
def _valid_shape(sh):
    try:
        if sh["type"] == "circle":
            lat, lon = map(float, sh["center"])
            return {"type": "circle", "center": [lat, lon], "radius_m": float(sh["radius_m"])} if float(sh["radius_m"]) > 0 else None
        if sh["type"] == "polygon":
            pts = [[float(p[0]), float(p[1])] for p in sh["points"]]
            return {"type": "polygon", "points": pts} if len(pts) >= 3 else None
    except (KeyError, TypeError, ValueError, IndexError):
        pass
    return None


SHORT_NAME_MAX = 20


def parse_short_name(con, value, place_id=None):
    """The short name shown in tables, or None when empty; ValueError when too long or used by another location."""
    if value is not None and not isinstance(value, str):
        raise ValueError("the short name must be text")
    short = (value or "").strip()
    if not short:
        return None
    if len(short) > SHORT_NAME_MAX:
        raise ValueError(f"the short name has at most {SHORT_NAME_MAX} characters")
    for r in con.execute("SELECT id, name, short_name FROM places WHERE short_name IS NOT NULL"):
        if r["id"] != place_id and r["short_name"].casefold() == short.casefold():
            raise ValueError(f"{r['name']} already has the short name {r['short_name']}")
    return short


@routes.get("/api/places")
def list_places():
    """Named places with the (real) flights the current user can see in them, plus the takeoff/landing positions
    of those flights rounded to ~100 m as a hint where to draw. Admins get every place; others only the places
    that appear on a flight they can see."""
    con = web.conn()
    admin = bool(g.user["is_admin"])
    dates = {}
    for key in ("from", "to"):
        value = request.args.get(key, "")
        if value:
            try:
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                    raise ValueError
                datetime.strptime(value, "%Y-%m-%d")
            except ValueError:
                return jsonify(error=f"Invalid {key} date; use YYYY-MM-DD."), 400
        dates[key] = value
    if dates["from"] and dates["to"] and dates["from"] > dates["to"]:
        return jsonify(error="The end date must be on or after the start date."), 400
    stats, pts, visible_places = {}, {}, set()
    include_nonflights = request.args.get("nonflights") == "1"
    include_unknown_dates = request.args.get("unknown_dates") == "1"
    include_indoor = request.args.get("indoor") != "0"
    operator = request.args.get("operator", "all")  # all | own | other, as the flight filters
    if operator not in ("all", "own", "other"):
        return jsonify(error="operator must be all, own or other."), 400
    category = request.args.get("category", "all")  # all | a category | unknown | check, as the flight filters
    if category not in ("all", "unknown", "check", *categories.CATEGORIES):
        return jsonify(error="unknown category filter."), 400
    # tags as the flight filters: only with any of `tags`, none of `not_tags`; hidden ones only when asked for
    only = {t.casefold() for t in request.args.get("tags", "").split(",") if t}
    leave_out = {t.casefold() for t in request.args.get("not_tags", "").split(",") if t}
    for f in web.app_py.logbook_rows(hide_unlinked=env_bool("HIDE_UNLINKED_AIRCRAFT"), copy=False):
        place_ids = {f.get("takeoff_place_id"), f.get("landing_place_id")} - {None}
        visible_places.update(place_ids)
        entry_tags = {t.casefold() for t in f.get("tags") or []}
        if ((only and not only & entry_tags) or leave_out & entry_tags
                or {t.casefold() for t in f.get("tags_hidden") or []} - only):
            continue
        if not include_indoor and f.get("indoor"):
            continue
        if (operator == "own" and not f["operator_own"]) or (operator == "other" and f["operator_own"]):
            continue
        if category != "all" and not (f["category_check"] if category == "check"
                                      else not f["category"] if category == "unknown" else f["category"] == category):
            continue
        real = f.get("verdict") not in ("ground", "uncertain")
        day = ((f.get("takeoff_utc") or f.get("date_override") or "") if f.get("date_ok")
               else (f.get("date_override") or ""))[:10]
        if not include_nonflights and (not real or (f.get("simulation") or {}).get("detected")):
            continue
        if not day:
            if not include_unknown_dates:
                continue
        elif (dates["from"] and day < dates["from"]) or (dates["to"] and day > dates["to"]):
            continue
        for pid in place_ids:
            s = stats.setdefault(pid, {"flights": 0, "seconds": 0.0, "last": None})
            s["flights"] += f.get("flight_count", 1)
            s["seconds"] += f.get("duration_s") or 0
            s["last"] = max(s["last"] or "", f.get("takeoff_utc") or "") or None
        for end in ("takeoff", "landing"):
            lat, lon = f.get(end + "_lat"), f.get(end + "_lon")
            if lat is not None and lon is not None:
                k = (round(lat, 3), round(lon, 3))
                point = pts.setdefault(k, {"count": 0, "unnamed_count": 0})
                point["count"] += 1
                if f.get(end + "_place_id") is None:
                    point["unnamed_count"] += 1
    places = [dict(id=r["id"], name=r["name"], short_name=r["short_name"], indoor=bool(r["indoor"]), bookable=bool(r["bookable"]),
                   max_height_m=r["max_height_m"], flight_area=json.loads(r["flight_area"]) if r["flight_area"] else None,
                   flight_area_inside=ground_risk.assess(json.loads(r["flight_area"]) if r["flight_area"] else None,
                                                         r["max_height_m"], json.loads(r["shape"]))["inside"],
                   **web.MODULES.extend("place", con, r, admin),  # e.g. the agenda's booking settings
                   shape=json.loads(r["shape"]), model=model_payload(r) if admin else None,
                   country=r["country"], operator_id=r["operator_id"], category=r["category"], authorisation_id=r["authorisation_id"],
                   **stats.get(r["id"], {"flights": 0, "seconds": 0.0, "last": None}))
              for r in con.execute("SELECT * FROM places ORDER BY name") if admin or r["id"] in visible_places]
    return jsonify(places=places, points=[{"lat": k[0], "lon": k[1], **n} for k, n in pts.items()],
                   admin=admin, countries=countries.choices(), operations=bool(web.MODULES.extend("me").get("operations")))


@routes.post("/api/admin/places")
def admin_add_place():
    web.admin_required()
    body = request.get_json(silent=True) or {}
    name, shape = (body.get("name") or "").strip(), _valid_shape(body.get("shape"))
    if not name or len(name) > 80 or shape is None:
        return jsonify(error="a name (max 80 characters) and a valid shape are required"), 400
    con = web.conn()
    operator_id = operators.parse_id(con, body.get("operator_id"))
    if operator_id is False:
        return jsonify(error="no such operator"), 400
    try:
        category, authorisation_id = categories.parse(con, body)
    except categories.CategoryError as exc:
        return jsonify(error=str(exc)), exc.status
    try:
        country = countries.parse(body.get("country"))
        short_name = parse_short_name(con, body.get("short_name"))
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    if type(body.get("bookable", False)) is not bool:
        return jsonify(error="bookable must be true or false"), 400
    cur = con.execute("INSERT INTO places (name, short_name, indoor, shape, operator_id, category, authorisation_id, country, bookable)"
                      " VALUES (?,?,?,?,?,?,?,?,?)", (name, short_name, int(bool(body.get("indoor"))), json.dumps(shape), operator_id,
                                                    category, authorisation_id, country,
                                                    int(body.get("bookable", False) and not body.get("indoor"))))
    con.commit()
    return jsonify(id=cur.lastrowid)


@routes.put("/api/admin/places/<int:place_id>")
def admin_update_place(place_id):
    web.admin_required()
    body = request.get_json(silent=True) or {}
    con = web.conn()
    row = con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone()
    if row is None:
        abort(404)
    name = (body.get("name") or row["name"]).strip()
    shape = _valid_shape(body["shape"]) if "shape" in body else json.loads(row["shape"])
    if not name or len(name) > 80 or shape is None:
        return jsonify(error="invalid name or shape"), 400
    indoor = int(bool(body["indoor"])) if "indoor" in body else row["indoor"]
    if "bookable" in body and type(body["bookable"]) is not bool:
        return jsonify(error="bookable must be true or false"), 400
    bookable = int(body["bookable"]) if "bookable" in body else row["bookable"]
    height = body["max_height_m"] if "max_height_m" in body else row["max_height_m"]
    if height is not None and (type(height) is not int or not 1 <= height <= 1000):
        return jsonify(error="the maximum height is a whole number of metres (1 to 1000)"), 400
    try:  # outdoor operations: the default flight area (null removes it)
        area = ground_risk.parse_area(body["flight_area"]) if "flight_area" in body else (
            json.loads(row["flight_area"]) if row["flight_area"] else None)
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    operator_id = operators.parse_id(con, body["operator_id"]) if "operator_id" in body else row["operator_id"]
    if operator_id is False:
        return jsonify(error="no such operator"), 400
    category, authorisation_id = row["category"], row["authorisation_id"]
    if "category" in body or "authorisation_id" in body:
        try:
            category, authorisation_id = categories.parse(con, body)
        except categories.CategoryError as exc:
            return jsonify(error=str(exc)), exc.status
    try:
        country = countries.parse(body["country"]) if "country" in body else row["country"]
        short_name = parse_short_name(con, body["short_name"], place_id) if "short_name" in body else row["short_name"]
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    try:  # settings of modules (the agenda: how the location is booked); they may write their own settings here
        extra = web.MODULES.extend("place_save", con, body, place_id, row)
    except ValueError as exc:
        con.rollback()
        return jsonify(error=str(exc)), 400
    unknown = set(extra) - {c[1] for c in con.execute("PRAGMA table_info(places)")}
    if unknown:
        raise ValueError(f"a module saves unknown location columns: {sorted(unknown)}")
    fields = dict(name=name, short_name=short_name, indoor=indoor, shape=json.dumps(shape), operator_id=operator_id, category=category,
                  authorisation_id=authorisation_id, country=country, bookable=bookable, max_height_m=height,
                  flight_area=json.dumps(area) if area else None, **extra)
    con.execute(f"UPDATE places SET {', '.join(k + '=?' for k in fields)} WHERE id=?", (*fields.values(), place_id))
    con.commit()
    return jsonify(ok=True)


@routes.delete("/api/admin/places/<int:place_id>")
def admin_delete_place(place_id):
    web.admin_required()
    con = web.conn()
    if con.execute("SELECT 1 FROM flight_records WHERE place_id=?", (place_id,)).fetchone():
        return jsonify(error="This location has historical records. Reassign or remove those records first."), 409
    con.execute("UPDATE users SET home_place_id=NULL WHERE home_place_id=?", (place_id,))  # also for older databases
    for table in ("flights", "projects"):
        con.execute(f"UPDATE {table} SET track_origin_place_id=NULL WHERE track_origin_place_id=?", (place_id,))
    con.execute("DELETE FROM places WHERE id=?", (place_id,))
    con.commit()
    return jsonify(ok=True)


# A 3D model of a location (an indoor flight arena, a building) drawn in the 3D view of the flights there, in metres
# around the location's centre: its up axis (+y: glTF, +z: CAD and Gazebo), turned clockwise by heading_deg (0: the
# model's +x to the east and its other level axis to the north), moved east/north/up and scaled (0.001: millimetres).
MODEL_PLACE = dict(up="+y", heading_deg=0.0, east_m=0.0, north_m=0.0, height_m=0.0, scale=1.0)
MODEL_LIMITS = dict(heading_deg=360, east_m=5000, north_m=5000, height_m=1000, scale=1000)


def parse_model_place(raw, current=None):
    """The placement of a location's model (JSON text or dict, missing keys as `current`), checked; raises ValueError."""
    try:
        given = json.loads(raw) if isinstance(raw, str) else (raw or {})
    except ValueError:
        given = None
    if not isinstance(given, dict):
        raise ValueError("the placement of the 3D model is not valid")
    place = {**MODEL_PLACE, **(current or {}), **{k: v for k, v in given.items() if k in MODEL_PLACE}}
    if place["up"] not in ("+x", "-x", "+y", "-y", "+z", "-z"):
        raise ValueError("choose the up axis of the 3D model")
    for key, limit in MODEL_LIMITS.items():
        value = place[key]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or abs(value) > limit:
            raise ValueError(f"{key.split('_')[0]} of the 3D model is not a number in range")
        place[key] = float(value)
    if place["scale"] <= 0:
        raise ValueError("the scale of the 3D model must be above 0")
    return place


def model_payload(row):
    """What a 3D view needs to draw a location's model: its file, the location's centre and the placement; or None."""
    if not row or not row["model_file"]:
        return None
    rel = row["model_file"]
    lat, lon = home.place_centre(row["shape"])
    return dict(url=f"/api/places/{row['id']}/model?v={rel.rsplit('/', 1)[-1][:12]}", format=rel.rsplit(".", 1)[-1],
                name=row["model_file_name"], place_id=row["id"], place=row["name"], lat=lat, lon=lon,
                **parse_model_place(row["model_place"] or "{}"))


@routes.post("/api/admin/places/<int:place_id>/model")
def upload_place_model(place_id):
    """Save the location's 3D model: a model file (GLB, STL or OBJ, at most 10 MB; optional when it has one) and its
    placement (JSON, see MODEL_PLACE)."""
    web.admin_required()
    con = web.conn()
    row = con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone()
    if row is None:
        abort(404)
    upload = request.files.get("file")
    if (upload is None or not upload.filename) and not row["model_file"]:
        return jsonify(error="choose a 3D model file (.glb, .stl or .obj)"), 400
    try:
        current = json.loads(row["model_place"]) if row["model_place"] else None
        if upload is not None and upload.filename:
            data, fmt = fleet.read_model_upload(upload, fleet.MODEL_MAX_BYTES)
            current = current or dict(MODEL_PLACE, up="+y" if fmt == "glb" else "+z")
        placement = parse_model_place(request.form.get("placement") or "{}", current)
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    rel, name = row["model_file"], row["model_file_name"]
    if upload is not None and upload.filename:
        rel, name = fleet._store(data, fmt), os.path.basename(upload.filename.replace("\\", "/"))[:120]
    con.execute("UPDATE places SET model_file=?, model_file_name=?, model_place=? WHERE id=?",
                (rel, name, json.dumps(placement), place_id))
    if row["model_file"] and row["model_file"] != rel:
        fleet.drop_model_files(con, [row["model_file"]], None)
    con.commit()
    return jsonify(ok=True, model=model_payload(con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone()))


@routes.delete("/api/admin/places/<int:place_id>/model")
def delete_place_model(place_id):
    """Remove the location's 3D model."""
    web.admin_required()
    con = web.conn()
    row = con.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone()
    if row is None:
        abort(404)
    con.execute("UPDATE places SET model_file=NULL, model_file_name=NULL, model_place=NULL WHERE id=?", (place_id,))
    if row["model_file"]:
        fleet.drop_model_files(con, [row["model_file"]], None)
    con.commit()
    return jsonify(ok=True)


@routes.get("/api/places/<int:place_id>/model")
def get_place_model(place_id):
    """The location's 3D model file, for the 3D view of flights there (any signed-in browser)."""
    web.session_required()
    row = web.conn().execute("SELECT model_file FROM places WHERE id=?", (place_id,)).fetchone()
    if row is None or not row["model_file"] or not (web.STORAGE_DIR / row["model_file"]).is_file():
        abort(404)
    fmt = row["model_file"].rsplit(".", 1)[-1]
    response = storage.send_stored(web.STORAGE_DIR / row["model_file"], False, fleet.MODEL_FORMATS[fmt])
    if request.args.get("v"):
        response.headers["Cache-Control"] = "private, max-age=31536000, immutable"
    return response


PLACE_CSV_COLUMNS = ("place", "lat", "lon", "radius_m", "indoor", "country")


# Columns of logbooks/places.csv that the database does not keep; they are accepted and ignored.
PLACE_CSV_IGNORED = ("timezone", "log_names", "source", "confirmed")


@routes.post("/api/admin/places/import")
def admin_import_places():
    """Create or update circular places by name from a CSV (place, lat, lon, radius_m, indoor).
    With the form field preview=1 nothing is written. One bad row imports nothing."""
    web.admin_required()
    con = web.conn()
    preview = request.form.get("preview") == "1"
    try:
        headers, rows = web.app_py.read_catalog_csv()
        missing = [c for c in PLACE_CSV_COLUMNS[:4] if c not in headers]
        unknown = set(headers) - set(PLACE_CSV_COLUMNS) - set(PLACE_CSV_IGNORED)
        if missing or unknown:
            raise historical.RecordError("CSV columns are place, lat, lon, radius_m and optionally indoor and country"
                                         + (f"; missing {', '.join(missing)}" if missing else "")
                                         + (f"; unknown {', '.join(sorted(unknown))}" if unknown else "") + ".")
        existing = {}
        for r in con.execute("SELECT * FROM places"):
            existing.setdefault(r["name"].casefold(), []).append(r)
        result, seen = [], {}
        for line, rec in rows:
            name = rec["place"]
            if not name or len(name) > 80:
                raise historical.RecordError(f"Row {line}: place name is required (max 80 characters).")
            if name.casefold() in seen:
                raise historical.RecordError(f"Row {line}: place '{name}' is already on row {seen[name.casefold()]}.")
            seen[name.casefold()] = line
            try:
                lat, lon, radius = float(rec["lat"]), float(rec["lon"]), float(rec["radius_m"])
            except ValueError:
                raise historical.RecordError(f"Row {line}: lat, lon and radius_m must be numbers.") from None
            if not (-90 <= lat <= 90 and -180 <= lon <= 180 and 0 < radius <= 100_000):
                raise historical.RecordError(f"Row {line}: lat/lon out of range or radius_m not between 0 and 100000.")
            indoor_text = rec.get("indoor", "").casefold()
            if indoor_text not in ("", "yes", "no", "1", "0", "true", "false"):
                raise historical.RecordError(f"Row {line}: indoor must be yes or no.")
            indoor = int(indoor_text in ("yes", "1", "true"))
            try:  # an empty or missing country keeps the one already set
                country = countries.parse(rec.get("country"))
            except ValueError as exc:
                raise historical.RecordError(f"Row {line}: {exc}.") from None
            shape = {"type": "circle", "center": [lat, lon], "radius_m": radius}
            matches = existing.get(name.casefold(), [])
            if len(matches) > 1:
                raise historical.RecordError(f"Row {line}: more than one place is called '{name}'. Rename or delete one first.")
            item = dict(line=line, name=name, indoor=bool(indoor), shape=shape, country=country, warning=None)
            if not matches:
                item["action"] = "create"
            else:
                old = matches[0]
                item["id"] = old["id"]
                old_shape = json.loads(old["shape"])
                if country is None:
                    item["country"] = old["country"]
                if old_shape == shape and old["indoor"] == indoor and old["name"] == name and old["country"] == item["country"]:
                    item["action"] = "unchanged"
                else:
                    item["action"] = "update"
                    if old_shape["type"] == "polygon":
                        item["warning"] = "replaces a polygon drawn on the map with a circle"
            result.append(item)
        if not preview:
            with db.write_lock, con:
                con.execute("BEGIN IMMEDIATE")
                for item in result:
                    values = (item["name"], int(item["indoor"]), json.dumps(item["shape"]), item["country"])
                    if item["action"] == "create":
                        item["id"] = con.execute("INSERT INTO places (name, indoor, shape, country) VALUES (?,?,?,?)",
                                                 values).lastrowid
                    elif item["action"] == "update":
                        con.execute("UPDATE places SET name=?, indoor=?, shape=?, country=? WHERE id=?",
                                    (*values, item["id"]))
        counts = {a: sum(i["action"] == a for i in result) for a in ("create", "update", "unchanged")}
        return jsonify(preview=preview, rows=result, created=counts["create"], updated=counts["update"],
                       unchanged=counts["unchanged"])
    except (historical.RecordError, csv.Error) as exc:
        return jsonify(error=str(exc)), 400


@routes.get("/api/admin/places/template")
def places_csv_template():
    web.admin_required()
    return Response(",".join(PLACE_CSV_COLUMNS + PLACE_CSV_IGNORED) + "\n"
                    'Example field,52.0,4.4,500,no,NL,Europe/Amsterdam,Field;Example,"survey, 2026",yes\n',
                    mimetype="text/csv", headers={"Content-Disposition": 'attachment; filename="places.csv"'})


@routes.get("/locations")
def locations_page():
    return send_from_directory(web.PAGES_DIR, "locations.html")
