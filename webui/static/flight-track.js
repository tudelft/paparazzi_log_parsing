// Positions along the flight path: GPS or INS, gaps, speeds and waypoints that were moved.

// Map position of a path point: the GPS position, or the INS estimate (OptiTrack indoors) when chosen. Without GPS
// the INS estimate is shown; a local position without its own origin is placed at the flight's or project's location (D.track_origin).
const hasInsPath = () => (D.path || []).some(p => geographicPosition(p.ins));
const hasGpsPath = () => (D.path || []).some(p => geographicPosition(p.position));
const placedTrack = () => (D.path || []).some(p => p.ins?.placed);
function pathSource() {
  const asked = new URLSearchParams(location.search).get('path');
  if (!hasInsPath()) return 'gps';
  if (!hasGpsPath()) return 'ins';
  return asked === 'gps' || asked === 'ins' ? asked : 'ins';  // the INS path by default when there is one
}
const mapPos = p => pathSource() === 'ins' ? p.ins : p.position;
// Geographic path pieces; a gap of more than 5 s starts a new piece.
function pathSegments() {
  const segments = [];
  let segment = null, previous = null;
  for (const p of D.path || []) {
    const q = mapPos(p);
    if (!geographicPosition(q)) { segment = null; previous = null; continue; }
    if (!segment || p.time_s - previous.time_s > 5) {
      segment = [];
      segments.push(segment);
    }
    segment.push([q.lat, q.lon]);
    previous = p;
  }
  return segments;
}
// Breaks in the map path (a gap over 5 s or samples without a position, e.g. datalink loss) are bridged by an
// estimate: a straight line at constant speed, drawn dashed, with the moving marker faded while it is on it.
let geoCache = null;
function geoIndexes() {  // indexes of the D.path points with a map position
  const source = pathSource();
  if (geoCache?.path !== D.path || geoCache.source !== source) {
    geoCache = {path: D.path, source, idx: (D.path || []).flatMap((p, i) => geographicPosition(mapPos(p)) ? [i] : [])};
  }
  return geoCache.idx;
}
const isBreak = (a, b) => b - a > 1 || D.path[b].time_s - D.path[a].time_s > 5;
// The estimate at time t when it falls in a break: the points before (a) and after (b) it and the fraction f between.
function estimateAt(t) {
  const idx = geoIndexes();
  if (idx.length < 2 || !Number.isFinite(t)) return null;
  let lo = 0, hi = idx.length - 1;
  if (t <= D.path[idx[lo]].time_s || t >= D.path[idx[hi]].time_s) return null;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; D.path[idx[mid]].time_s <= t ? lo = mid : hi = mid; }
  const a = idx[lo], b = idx[hi], t0 = D.path[a].time_s, t1 = D.path[b].time_s;
  if (t === t0 || !isBreak(a, b)) return null;
  return {a, b, f: t1 > t0 ? (t - t0) / (t1 - t0) : 0, seconds: t1 - t0};
}
function estimatedLatLng(e) {
  const p = mapPos(D.path[e.a]), q = mapPos(D.path[e.b]);
  return [p.lat + (q.lat - p.lat) * e.f, p.lon + (q.lon - p.lon) * e.f];
}
function addGapLines(group, weight) {
  const idx = geoIndexes();
  for (let k = 1; k < idx.length; k++) {
    const [a, b] = [idx[k - 1], idx[k]];
    if (!isBreak(a, b)) continue;
    const p = mapPos(D.path[a]), q = mapPos(D.path[b]);
    const line = L.polyline([[p.lat, p.lon], [q.lat, q.lon]],
      {color: layerColor('path'), weight, opacity: .6, dashArray: '4 8'});
    const [from, to] = [D.path[a].time_s, D.path[b].time_s];
    PathWindow.setTimes(line, [from, from], [to, to]);
    line.bindTooltip(`No position for ${(to - from).toFixed(1)} s: dashed is a straight-line estimate`, {sticky: true})
      .addTo(group);
  }
}

const pt = i => D.path[i];
const alt = p => p.ins?.position_ned_m ? -p.ins.position_ned_m.down
  : p.position?.source === 'navigation' ? null
  : (p.position?.gps_alt_m ?? p.position?.baro_alt_m ?? null);
const gs = p => p.ins?.groundspeed_ms ?? p.groundspeed_ms ?? null;
// Ground speed from the distance flown where the log has none.
function deriveGroundspeed(path) {
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    if (b.groundspeed_ms == null && !(b.ins && b.ins.groundspeed_ms != null) && a.distance_m != null && b.distance_m != null) {
      const dt = b.time_s - a.time_s;
      if (dt > 0.05) b.groundspeed_ms = Math.max(0, (b.distance_m - a.distance_m) / dt);
    }
  }
  return path;
}

// Waypoints moved during the log (D.waypoint_moves, parser 1.22.0) by waypoint id: the flight-plan entry (null when
// the plan has none), the name and the moves in time order. Waypoint id k is the plan's waypoint k - 1.
let movedWaypoints = new Map();
function setupWaypointMoves() {
  const plan = D.flight_plan?.waypoints || [];
  movedWaypoints = new Map();
  for (const m of [...(D.waypoint_moves || [])].sort((a, b) => a.time_s - b.time_s)) {
    if (!geographicPosition(m) || !Number.isFinite(m.time_s)) continue;
    let w = movedWaypoints.get(m.wp_id);
    if (!w) {
      const p = plan.find(x => x.index === m.wp_id - 1 && (m.name == null || x.name === m.name));
      movedWaypoints.set(m.wp_id, w = {plan: geographicPosition(p) ? p : null, name: m.name ?? p?.name ?? `#${m.wp_id}`, moves: []});
    }
    w.moves.push(m);
  }
}
const movedOf = w => [...movedWaypoints.values()].find(m => m.plan === w) || null;
// Where moved waypoint w is at time t: its last move up to t, else its flight-plan position (null: not known yet).
function waypointAt(w, t) {
  let at = w.plan;
  for (const m of w.moves) { if (m.time_s > t) break; at = m; }
  return at;
}
const sameSpot = (a, b) => Math.abs(a.lat - b.lat) < 5e-6 && Math.abs(a.lon - b.lon) < 8e-6
  && Math.abs((a.alt_m ?? 0) - (b.alt_m ?? 0)) < .5;
function geographicPosition(p) {
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lon)
    && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 && (p.lat !== 0 || p.lon !== 0);
}
