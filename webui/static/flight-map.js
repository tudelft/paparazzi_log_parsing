// The 2D map of the flight path.

function initMap() {
  // Tiles stop at zoom 19; beyond that they are scaled up so small indoor (OptiTrack) paths can be inspected.
  map = L.map('map', {maxZoom: 23}).setView([52, 4.4], 6);
  L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {maxNativeZoom: 19, maxZoom: 23,
    attribution: '© OpenStreetMap contributors'}).addTo(map);
  UasZones.attach(map);
  const source = pathSource();
  $('pathSourceBox').hidden = !hasInsPath() || !hasGpsPath();
  $('pathSource').value = source;
  $('pathSource').onchange = () => {
    const url = new URL(location.href);
    url.searchParams.set('path', $('pathSource').value);
    history.replaceState(history.state, '', url);
    const at = shownAt;
    map.remove(); map = null; marker = null;
    initMap(); drawOverviewMap(); show(at);
  };
  const path = D.path.filter(p => geographicPosition(mapPos(p)));
  const ll = path.map(p => [mapPos(p).lat, mapPos(p).lon]);
  const group = L.featureGroup();
  const segments = pathSegments();
  for (const points of segments) {
    if (points.length > 1) L.polyline(points, {color: layerColor('path'), weight: 4}).addTo(group);
    else L.circleMarker(points[0], {radius: 3, color: layerColor('path'), fillOpacity: 1}).addTo(group);
  }
  addGapLines(group, 3);
  if (ll.length) {
    L.circleMarker(ll[0], {radius: 4, color: layerColor('path'), fillOpacity: .9}).bindTooltip('First recorded position').addTo(group);
    L.circleMarker(ll[ll.length - 1], {radius: 4, color: layerColor('path'), fillOpacity: .9}).bindTooltip('Last recorded position').addTo(group);
    marker = L.circleMarker(ll[0], {radius: 8, color: '#000', weight: 2, fillColor: layerColor('aircraft'), fillOpacity: 1});
    $('mapMsg').textContent = path.length < D.path.length || segments.length > 1
      ? 'Partial path: samples without valid geographic coordinates and gaps over 5 seconds are bridged by a dashed straight line, an estimate.' : '';
    const borrowed = D.path_points_from_other_log || 0;
    if (borrowed) $('mapMsg').textContent += `${$('mapMsg').textContent ? ' ' : ''}Includes ${borrowed} points from the other log of this flight (missing positions and gaps).`;
    const recovered = source === 'ins' ? 0 : path.filter(p => p.position.source === 'navigation').length;
    if (source === 'ins' && placedTrack()) $('mapMsg').textContent += `${$('mapMsg').textContent ? ' ' : ''}No GPS: the local position is drawn from the centre of ${D.track_origin.name}, without rotation (a rough location only).`;
    if (recovered) $('mapMsg').textContent += `${$('mapMsg').textContent ? ' ' : ''}Includes ${recovered} GPS-validated navigation positions; these have no GPS altitude.`;
  } else {
    $('mapMsg').textContent = D.path.length
      ? D.track_origin ? 'No GPS, but a local position: choose a Location (Edit flight), or a default location for the project (Edit project), to draw it on the map.'
        : 'No valid geographic positions in the stored path. Sensor data may still be available in the charts.'
      : 'No path samples stored for this flight.';
  }
  for (const [event, label, color] of [['takeoff', 'Takeoff', '#1a7f37'], ['landing', 'Landing', '#c62828']]) {
    // The logbook's takeoff/landing places come from GPS; with the INS path use its own first/last point.
    const position = source === 'ins' ? mapPos((event === 'takeoff' ? path[0] : path[path.length - 1]) || {})
      : D.entry?.[event]?.location;
    if (geographicPosition(position)) {
      L.circleMarker([position.lat, position.lon], {radius: 5, color, fillOpacity: .9})
        .bindTooltip(label).addTo(group);
    }
  }
  const areaBounds = Modules.first('flight.map', map, D, () => map);  // e.g. the agenda's planned flight area
  group.addTo(map);
  const fp = D.flight_plan;
  planLayer = L.layerGroup();
  const visibleWaypoints = L.featureGroup().addTo(planLayer);
  const hiddenWaypoints = L.featureGroup();
  const wps = (fp?.waypoints || []).filter(geographicPosition);
  const sectorLayer = L.featureGroup();
  const waypoints = new Map(wps.map(w => [w.name, w]));
  const invalidSectors = [];
  for (const sector of fp?.sectors || []) {
    const corners = (sector.corners || []).map(name => waypoints.get(name));
    if (corners.length < 3 || corners.some(p => !p)) {
      invalidSectors.push(sector.name || 'Unnamed sector');
      continue;
    }
    const color = typeof sector.color === 'string' && CSS.supports('color', sector.color) ? sector.color : '#8250df';
    L.polygon(corners.map(p => [p.lat, p.lon]), {color, weight: 2, fillOpacity: .08})
      .bindTooltip(esc(sector.name || 'Unnamed sector')).addTo(sectorLayer);
  }
  $('showSectors').disabled = !sectorLayer.getLayers().length;
  $('showSectors').parentElement.title = invalidSectors.length
    ? 'Cannot draw sectors with missing/unlocated corners or fewer than three corners: ' + invalidSectors.join(', ')
    : sectorLayer.getLayers().length ? '' : 'No sectors in the log';
  const toggleSectors = () => { $('showSectors').checked ? sectorLayer.addTo(map) : sectorLayer.remove(); };
  $('showSectors').onchange = toggleSectors;
  toggleSectors();
  const wpLabel = (name, alt) => `<span${alt != null ? ' title="Altitude: ' + esc(alt) + ' m"' : ''}>${esc(name)}</span>`;
  const wpMarker = (w, group) => L.circleMarker([w.lat ?? 0, w.lon ?? 0], {radius: 4, color: layerColor('waypoints'), weight: 2, fillColor: '#fff', fillOpacity: 1})
    .bindTooltip(wpLabel(w.name, w.alt_m), {permanent: true, interactive: true, direction: 'top', offset: [0, -5], opacity: 1, className: 'wp'})
    .addTo(group);
  const wpGroup = name => typeof name === 'string' && name.startsWith('_') ? hiddenWaypoints : visibleWaypoints;
  for (const m of movedWaypoints.values()) m.map = null;  // markers of an earlier map
  for (const w of wps) {
    const marker = wpMarker(w, wpGroup(w.name)), moved = movedOf(w);
    if (moved) moved.map = {marker};
  }
  // Moved waypoints: where they are at the play time (moveWaypoints2d), the flight-plan position faint and dashed.
  for (const m of movedWaypoints.values()) {
    const group = wpGroup(m.name), style = {color: layerColor('waypoints'), weight: 1.5, dashArray: '3 4', opacity: .6};
    m.map = {group, shown: undefined, label: wpLabel,
      marker: m.map?.marker || wpMarker({name: m.name}, group).remove(),
      plan: m.plan && L.circleMarker([m.plan.lat, m.plan.lon], {...style, radius: 4, fill: false})
        .bindTooltip(`${esc(m.name)}: flight-plan position`),
      link: m.plan && L.polyline([[m.plan.lat, m.plan.lon], [m.plan.lat, m.plan.lon]], style)};
  }
  if (!wps.length) { $('showPlan').disabled = true; $('showPlan').parentElement.title = 'No flight plan in the log'; }
  $('showHiddenWaypoints').disabled = !hiddenWaypoints.getLayers().length;
  $('showHiddenWaypoints').parentElement.title = hiddenWaypoints.getLayers().length
    ? 'Reveal waypoint dots and names starting with _' : 'No hidden waypoints in the log';
  const toggleHiddenWaypoints = () => {
    if ($('showHiddenWaypoints').checked) hiddenWaypoints.addTo(planLayer);
    else planLayer.removeLayer(hiddenWaypoints);
  };
  $('showHiddenWaypoints').onchange = toggleHiddenWaypoints;
  toggleHiddenWaypoints();
  const fit = () => {
    const bounds = L.featureGroup([group, sectorLayer, visibleWaypoints,
      ...($('showHiddenWaypoints').checked ? [hiddenWaypoints] : [])]).getBounds();
    const b = group.getBounds().isValid() ? group.getBounds() : bounds;
    if (b.isValid()) map.fitBounds(b.pad(0.1), {maxZoom: source === 'ins' ? 22 : 19});
    else if (areaBounds) map.fitBounds(areaBounds.pad(0.1));  // no path: the flight's location
    else map.setView([52, 4.4], 6);
  };
  const togglePlan = () => { $('showPlan').checked ? planLayer.addTo(map) : planLayer.remove(); };
  $('showPlan').onchange = togglePlan;
  togglePlan(); fit();
  MediaSync.map2d();  // photo markers
  mapFit = fit; mapNeedsFit = $('map').hidden;
  if (D.path.length) [$('scrub').min, $('scrub').max] = fullT();
  $('playEnd').textContent = D.path.length ? '/ ' + rel(D.path[D.path.length - 1].time_s).replace(/\.\d$/, '') : '';
  $('scrub').oninput = () => { stopPlay(); const t = +$('scrub').value; show(nearestIndex(t), t); };
  $('scrub').disabled = $('play').disabled = !D.path.length;
  Overlap.renderMenu(); Overlap.draw();
  drawChart(); show(0);
  applySharedTime();
  setView3d(is3d());
}

// Markers at path point i, or at time t (playback) on the estimate when t falls in a break of the path.
let estimate = null;
// The moved waypoints on the map at time t: only the ones whose position changed since the last call are touched.
function moveWaypoints2d(t) {
  for (const m of movedWaypoints.values()) {
    const g = m.map, pos = g && waypointAt(m, t);
    if (!g || pos === g.shown) continue;
    g.shown = pos;
    const off = !!(pos && m.plan) && !sameSpot(pos, m.plan);
    if (pos) g.marker.setLatLng([pos.lat, pos.lon]).setTooltipContent(g.label(m.name, pos.alt_m)).addTo(g.group);
    else g.marker.remove();
    if (!m.plan) continue;
    if (off) { g.plan.addTo(g.group); g.link.setLatLngs([[m.plan.lat, m.plan.lon], [pos.lat, pos.lon]]).addTo(g.group); }
    else { g.plan.remove(); g.link.remove(); }
  }
}
// The position target on the map (Setpoint): an orange dot, and an arrow to it from the aircraft. The logged offset
// from the measured position, between the path points that carry one, as smooth as the aircraft.
let carrot2d = null;
function setpointOffsetAt(t) {
  const sp = D.path.setpoints ||= D.path.filter(p => Number.isFinite(p.setpoint?.offset_m?.east) && Number.isFinite(p.setpoint.offset_m.north));
  if (!sp.length) return null;
  let lo = 0, hi = sp.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; sp[mid].time_s < t ? lo = mid : hi = mid; }
  const a = sp[lo].setpoint.offset_m, b = sp[hi].setpoint.offset_m, span = sp[hi].time_s - sp[lo].time_s;
  if (span > 0 && span <= SMOOTH_GAP && t > sp[lo].time_s && t < sp[hi].time_s) {
    const f = (t - sp[lo].time_s) / span;
    return {east: a.east + (b.east - a.east) * f, north: a.north + (b.north - a.north) * f, up: a.up + (b.up - a.up) * f};
  }
  const near = Math.abs(sp[hi].time_s - t) < Math.abs(sp[lo].time_s - t) ? sp[hi] : sp[lo];
  return Math.abs(near.time_s - t) > 5 ? null : near.setpoint.offset_m;
}
function placeCarrot2d(t) {
  if (carrot2d?.map !== map) {
    const style = {color: layerColor('arrow'), weight: 3, opacity: .95, interactive: false};
    carrot2d = {map, arrow: L.polyline([], style), dot: L.circleMarker([0, 0], {...style, color: layerColor('setpoint'), weight: 2, radius: 5, fillOpacity: .5}),
      label: L.tooltip({permanent: true, direction: 'right', offset: [6, 0], className: 'wp carrot-dist', interactive: false})};
    map.on('zoomend', () => { if (carrot2d?.map === map && carrot2d.t != null) placeCarrot2d(carrot2d.t); });
  }
  const {arrow, dot, label} = carrot2d, o = !estimate && marker && map.hasLayer(marker) && $('ghost').checked && setpointOffsetAt(t);
  carrot2d.t = t;
  arrow.remove(); label.remove();
  if (!o) { dot.remove(); return; }
  const from = marker.getLatLng(), to = L.latLng(from.lat + o.north / 111320,
    from.lng + o.east / (111320 * Math.cos(from.lat * Math.PI / 180)));
  dot.setLatLng(to).addTo(map);
  // In pixels: from the aircraft marker's edge to the dot's edge, with a head of two short strokes.
  const a = map.latLngToLayerPoint(from), b = map.latLngToLayerPoint(to), d = b.subtract(a), n = d.distanceTo(L.point(0, 0));
  if (n < 8 + 5 + 14 || carrotMode() === 'off') return;
  const u = d.divideBy(n), start = a.add(u.multiplyBy(9)), tip = b.subtract(u.multiplyBy(6));
  const side = L.point(-u.y, u.x), back = tip.subtract(u.multiplyBy(10));
  const ll = pt => map.layerPointToLatLng(pt);
  arrow.setLatLngs([[ll(start), ll(tip)], [ll(back.add(side.multiplyBy(6))), ll(tip), ll(back.subtract(side.multiplyBy(6)))]]).addTo(map);
  if (carrotMode() === 'dist') label.setLatLng(ll(a.add(b).divideBy(2))).setContent(carrotLabelText(Math.hypot(o.east, o.north), o.up)).addTo(map);
}
function placeMarkers(i, t = pt(i).time_s) {
  const p = pt(i);
  moveWaypoints2d(t);
  estimate = estimateAt(t);
  if (marker) {
    if (estimate || geographicPosition(mapPos(p))) {
      marker.setLatLng(estimate ? estimatedLatLng(estimate) : betweenLatLng(i, t)).addTo(map)
        .setStyle(estimate ? {opacity: .45, fillOpacity: .3, dashArray: '3 3'} : {opacity: 1, fillOpacity: 1, dashArray: null});
      if ($('follow').checked && !view3d) map.panTo(marker.getLatLng(), {animate: false});
    } else marker.remove();
    placeCarrot2d(t);
  }
  update3d(i, t);
}
// The map position at time t near path point i: between it and its neighbour while playing (see SMOOTH_GAP).
function betweenLatLng(i, t) {
  const p = pt(i), here = [mapPos(p).lat, mapPos(p).lon];
  const q = pt(t > p.time_s ? i + 1 : i - 1), o = q && mapPos(q);
  if (!q || t === p.time_s || !geographicPosition(o) || Math.abs(q.time_s - p.time_s) > SMOOTH_GAP) return here;
  const f = Math.min(1, (t - p.time_s) / (q.time_s - p.time_s));
  return [here[0] + (o.lat - here[0]) * f, here[1] + (o.lon - here[1]) * f];
}
