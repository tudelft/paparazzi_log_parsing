// The points of the flight path (D.path): where they are on the map, their height and speed.
// Plain names, as most flight-*.js and media-*.js files use them. From flight-base.js: D.
const PATH_GAP_S = 5;  // the drawn path is interrupted where points are further apart

const pt = i => D.path[i];

// Whether a position can be drawn; 0,0 is what a receiver without a fix reports
function geographicPosition(position) {
  return position && Number.isFinite(position.lat) && Number.isFinite(position.lon)
    && Math.abs(position.lat) <= 90 && Math.abs(position.lon) <= 180
    && (position.lat !== 0 || position.lon !== 0);
}

// ---- GPS or INS: the GPS position, or the aircraft's own estimate (OptiTrack indoors)

const hasInsPath = () => (D.path || []).some(point => geographicPosition(point.ins));
const hasGpsPath = () => (D.path || []).some(point => geographicPosition(point.position));

// A local position without its own origin is placed at the flight's or project's location (D.track_origin)
const placedTrack = () => (D.path || []).some(point => point.ins?.placed);

// 'gps' or 'ins': as asked in the address (?path=), else the INS path when there is one
function pathSource() {
  if (!hasInsPath()) return 'gps';
  if (!hasGpsPath()) return 'ins';
  return new URLSearchParams(location.search).get('path') === 'gps' ? 'gps' : 'ins';
}

const mapPos = point => pathSource() === 'ins' ? point.ins : point.position;

// ---- The path in pieces

// [[lat, lon], ...] per piece: a gap in time or points without a position start a new one
function pathSegments() {
  const segments = [];
  let segment = null;
  let previous = null;
  for (const point of D.path || []) {
    const position = mapPos(point);
    if (!geographicPosition(position)) {
      segment = null;
      continue;
    }
    if (!segment || point.time_s - previous.time_s > PATH_GAP_S) segments.push(segment = []);
    segment.push([position.lat, position.lon]);
    previous = point;
  }
  return segments;
}

let locatedPoints = null;  // the last answer of geoIndexes(): {path, source, indexes}

// The indexes of the path points with a position on the map
function geoIndexes() {
  const path = D.path;
  const source = pathSource();
  if (locatedPoints?.path !== path || locatedPoints.source !== source) {
    const indexes = (path || []).flatMap((point, i) => geographicPosition(mapPos(point)) ? [i] : []);
    locatedPoints = {path, source, indexes};
  }
  return locatedPoints.indexes;
}

// ---- Height and speed

// Height of a path point: above the navigation origin (INS), else the GPS or barometer altitude
function alt(point) {
  if (point.ins?.position_ned_m) return -point.ins.position_ned_m.down;
  if (point.position?.source === 'navigation') return null;
  return point.position?.gps_alt_m ?? point.position?.baro_alt_m ?? null;
}

// Ground speed in m/s
const gs = point => point.ins?.groundspeed_ms ?? point.groundspeed_ms ?? null;

// Adds the ground speed, from the distance flown, where the log has none
function deriveGroundspeed(path) {
  const MIN_STEP_S = .05;  // shorter steps give no usable speed
  for (let i = 1; i < path.length; i++) {
    const previous = path[i - 1];
    const point = path[i];
    if (gs(point) != null || previous.distance_m == null || point.distance_m == null) continue;
    const seconds = point.time_s - previous.time_s;
    if (seconds > MIN_STEP_S) point.groundspeed_ms = Math.max(0, (point.distance_m - previous.distance_m) / seconds);
  }
  return path;
}
