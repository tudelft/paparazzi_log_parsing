// Other flights in the air at the same time, on the map.

// Other flights in the air at the same time (D.overlapping_flights), drawn on the map in their own colour; the ones
// shown are kept in the URL (?with=12,34). Their marker follows this flight's scrubber by UTC time.
// Not the path blue, takeoff green, landing red or flight-plan purple.
const OVERLAP_COLORS = ['#bf3989', '#0a7d8c', '#e16f24', '#6e40c9', '#bf8700', '#57606a'];
const overlapData = new Map();  // flight id → {color, points: [{t, lat, lon}], layer, marker}
let overlapLayer = null;
const overlapShown = () => new Set((new URLSearchParams(location.search).get('with') || '').split(',').map(Number)
  .filter(id => (D.overlapping_flights || []).some(f => f.flight_id === id)));
const localHM = iso => Times.time(iso);  // in the zone in use, like the rest of the page
function renderOverlapMenu() {
  const list = D.overlapping_flights || [], shown = overlapShown();
  $('overlapBtn').hidden = !list.length;
  $('overlapBtn').textContent = `Overlapping flights${shown.size ? ` (${shown.size}/${list.length})` : ` (${list.length})`} ▾`;
  $('overlapMenu').innerHTML = list.map((f, i) => `<label title="${esc(f.aircraft || 'Unknown aircraft')}${f.project_name ? ' · ' + esc(f.project_name) : ''}">
    <input type="checkbox" data-overlap="${f.flight_id}" ${shown.has(f.flight_id) ? 'checked' : ''}>
    <span class="sw" style="--c:${OVERLAP_COLORS[i % OVERLAP_COLORS.length]}"></span>
    <span class="name">${esc(f.aircraft || 'Unknown aircraft')}</span>
    <span class="mute">${esc(localHM(f.takeoff_utc))}–${esc(f.landing_utc ? localHM(f.landing_utc) : '?')}</span>
    <a href="/flight/${f.flight_id}#path" title="Open this flight">Open</a></label>`).join('');
}
function closeOverlap() { $('overlapMenu').hidden = true; $('overlapBtn').setAttribute('aria-expanded', 'false'); }
$('overlapBtn').onclick = event => {
  event.stopPropagation();
  const open = $('overlapMenu').hidden;
  $('overlapMenu').hidden = !open;
  $('overlapBtn').setAttribute('aria-expanded', String(open));
  if (open) {
    const r = $('overlapBtn').getBoundingClientRect();
    $('overlapMenu').style.top = `${r.bottom + scrollY + 6}px`;
    $('overlapMenu').style.left = `${Math.max(8, Math.min(r.left + scrollX, innerWidth - $('overlapMenu').offsetWidth - 8))}px`;
  }
};
document.addEventListener('click', event => { if (!event.target.closest('#overlapBtn, #overlapMenu')) closeOverlap(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('overlapMenu').hidden) { closeOverlap(); $('overlapBtn').focus(); } });
$('overlapMenu').onchange = event => {
  const id = +event.target.dataset.overlap, shown = overlapShown();
  event.target.checked ? shown.add(id) : shown.delete(id);
  const url = new URL(location.href);
  shown.size ? url.searchParams.set('with', [...shown].join(',')) : url.searchParams.delete('with');
  history.replaceState(history.state, '', url);
  renderOverlapMenu();
  drawOverlaps(event.target.checked ? id : null);
};
async function loadOverlap(id) {
  if (overlapData.has(id)) return overlapData.get(id);
  const d = await fetch(`/api/flights/${id}/detail`).then(r => r.ok ? r.json() : null).catch(() => null);
  const points = (d?.path || []).map(p => {
    const q = geographicPosition(p.ins) ? p.ins : geographicPosition(p.position) ? p.position : null;
    const t = p.utc ? Date.parse(p.utc) / 1000 : NaN;
    return q && Number.isFinite(t) ? {t, lat: q.lat, lon: q.lon} : null;
  }).filter(Boolean).sort((a, b) => a.t - b.t);
  // For the charts: its samples on this flight's clock (time_s), matched by UTC.
  const own = (D.path || []).find(p => p.utc), base = own ? Date.parse(own.utc) / 1000 - own.time_s : NaN;
  const samples = deriveGroundspeed(d?.path || []).map(p => ({...p, time_s: (p.utc ? Date.parse(p.utc) / 1000 : NaN) - base}))
    .filter(p => Number.isFinite(p.time_s)).sort((a, b) => a.time_s - b.time_s);
  const index = D.overlapping_flights.findIndex(f => f.flight_id === id);
  const item = {points, samples, color: OVERLAP_COLORS[index % OVERLAP_COLORS.length], info: D.overlapping_flights[index],
    model: aircraftKind(d), file: d?.aircraft_model_file};
  overlapData.set(id, item);
  return item;
}
// Draws the chosen overlapping flights on the current map; `added` (a flight id) zooms to include its path.
async function drawOverlaps(added) {
  const m = map;
  if (!m) return;
  const shown = overlapShown(), items = await Promise.all([...shown].map(loadOverlap));
  if (m !== map) return;  // the map was redrawn meanwhile
  overlapLayer?.remove();
  overlapLayer = L.featureGroup().addTo(map);
  const missing = [];
  for (const item of items) {
    item.marker = null;
    const label = esc(item.info.aircraft || 'Unknown aircraft');
    if (!item.points.length) { missing.push(item.info.aircraft || 'Unknown aircraft'); continue; }
    let segment = [];
    const segments = [segment];
    item.points.forEach((p, i) => {
      if (i && p.t - item.points[i - 1].t > 5) segments.push(segment = []);
      segment.push([p.lat, p.lon]);
    });
    const tip = `${label} <a href="/flight/${item.info.flight_id}#path">Open</a>`;
    for (const s of segments) {
      (s.length > 1 ? L.polyline(s, {color: item.color, weight: 3, opacity: .85}) : L.circleMarker(s[0], {radius: 3, color: item.color}))
        .bindTooltip(label, {sticky: true}).bindPopup(tip).addTo(overlapLayer);
    }
    item.marker = L.circleMarker([0, 0], {radius: 7, color: '#000', weight: 2, fillColor: item.color, fillOpacity: 1})
      .bindTooltip(label);
  }
  $('overlapBtn').title = missing.length ? 'No map path for: ' + missing.join(', ')
    : 'Other aircraft in the air during this flight: show their paths on the map, moving with this flight\'s time';
  if (added != null && overlapData.get(added)?.points.length) {
    const b = overlapLayer.getBounds();
    if (b.isValid() && !map.getBounds().contains(b)) map.fitBounds(b.extend(map.getBounds()));
  }
  moveOverlapMarkers(shownAt);
  drawChart(shownAt);
  if (view3d) build3d();  // rebuild the 3D view with the chosen flights
}
// The chosen overlapping flights that are loaded, for the charts.
const shownOverlaps = () => [...overlapShown()].map(id => overlapData.get(id)).filter(item => item?.samples.length);
// Place each overlapping flight's marker at the time of this flight's point i (hidden outside its recorded path).
// at: this flight's time (s) to show, between path points while playing (default: point i's own time).
function moveOverlapMarkers(i, at) {
  const p = D.path?.[i], t = p?.utc ? Date.parse(p.utc) / 1000 + (at != null ? at - p.time_s : 0) : NaN;
  for (const id of overlapShown()) {
    const item = overlapData.get(id);
    if (!item?.marker || !overlapLayer) continue;
    const pts = item.points;
    if (!Number.isFinite(t) || t < pts[0].t - 1 || t > pts[pts.length - 1].t + 1) { item.marker.remove(); continue; }
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; pts[mid].t < t ? lo = mid : hi = mid; }
    const q = Math.abs(pts[hi].t - t) < Math.abs(pts[lo].t - t) ? pts[hi] : pts[lo];
    if (Math.abs(q.t - t) > 5) { item.marker.remove(); continue; }
    const a = pts[lo], b = pts[hi], f = (t - a.t) / (b.t - a.t);  // between two points (smooth play)
    item.marker.setLatLng(f > 0 && f < 1 && b.t - a.t <= SMOOTH_GAP ? [a.lat + (b.lat - a.lat) * f, a.lon + (b.lon - a.lon) * f]
      : [q.lat, q.lon]).addTo(overlapLayer);
  }
}
