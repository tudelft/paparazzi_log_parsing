// Other flights in the air at the same time (D.overlapping_flights): their menu, their paths on the map in a colour of
// their own, and a marker that follows the shown time of this flight by UTC. The ones shown are kept in the address
// (?with=12,34).
// From flight-*.js: D, map, view3d, shownAt, SMOOTH_GAP, geographicPosition(), deriveGroundspeed(), AircraftModel,
// Charts, Scene3d.
window.Overlap = (() => {
  // Not the path blue, takeoff green, landing red or flight-plan purple
  const COLORS = ['#bf3989', '#0a7d8c', '#e16f24', '#6e40c9', '#bf8700', '#57606a'];
  const LINE_GAP_S = 5;  // the path is interrupted where points are further apart
  const MARKER_GAP_S = 5;  // no marker further than this from a point
  const END_MARGIN_S = 1;  // the marker stays this long before and after the path
  const flights = new Map();  // flight id → {points: [{t, lat, lon}], samples, color, info, marker, model, file}
  let layer = null;

  const colorOf = index => COLORS[index % COLORS.length];
  const nameOf = info => info.aircraft || 'Unknown aircraft';
  const utcSeconds = point => point.utc ? Date.parse(point.utc) / 1000 : NaN;

  // The ids of the chosen flights
  function shown() {
    const ids = (new URLSearchParams(location.search).get('with') || '').split(',').map(Number);
    return new Set(ids.filter(id => (D.overlapping_flights || []).some(flight => flight.flight_id === id)));
  }

  function setShown(ids) {
    const url = new URL(location.href);
    if (ids.size) url.searchParams.set('with', [...ids].join(','));
    else url.searchParams.delete('with');
    history.replaceState(history.state, '', url);
  }

  // ---- Menu

  function rowHtml(flight, index, isShown) {
    const project = flight.project_name ? ' · ' + esc(flight.project_name) : '';
    const landing = flight.landing_utc ? Times.time(flight.landing_utc) : '?';
    return `<label title="${esc(nameOf(flight))}${project}">
      <input type="checkbox" data-overlap="${flight.flight_id}" ${isShown ? 'checked' : ''}>
      <span class="sw" style="--c:${colorOf(index)}"></span>
      <span class="name">${esc(nameOf(flight))}</span>
      <span class="mute">${esc(Times.time(flight.takeoff_utc))}–${esc(landing)}</span>
      <a href="/flight/${flight.flight_id}#path" title="Open this flight">Open</a></label>`;
  }

  function renderMenu() {
    const list = D.overlapping_flights || [];
    const ids = shown();
    const count = ids.size ? `${ids.size}/${list.length}` : list.length;
    $('overlapBtn').hidden = !list.length;
    $('overlapBtn').textContent = `Overlapping flights (${count}) ▾`;
    $('overlapMenu').innerHTML = list.map((flight, i) => rowHtml(flight, i, ids.has(flight.flight_id))).join('');
  }

  function openMenu() {
    const button = $('overlapBtn').getBoundingClientRect();
    const menu = $('overlapMenu');
    menu.hidden = false;
    $('overlapBtn').setAttribute('aria-expanded', 'true');
    const maxLeft = innerWidth - menu.offsetWidth - 8;
    menu.style.top = `${button.bottom + scrollY + 6}px`;
    menu.style.left = `${Math.max(8, Math.min(button.left + scrollX, maxLeft))}px`;
  }

  function closeMenu() {
    $('overlapMenu').hidden = true;
    $('overlapBtn').setAttribute('aria-expanded', 'false');
  }

  $('overlapBtn').onclick = event => {
    event.stopPropagation();
    if ($('overlapMenu').hidden) openMenu();
    else closeMenu();
  };
  document.addEventListener('click', event => {
    if (!event.target.closest('#overlapBtn, #overlapMenu')) closeMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || $('overlapMenu').hidden) return;
    closeMenu();
    $('overlapBtn').focus();
  });
  $('overlapMenu').onchange = event => {
    const id = +event.target.dataset.overlap;
    const ids = shown();
    if (event.target.checked) ids.add(id);
    else ids.delete(id);
    setShown(ids);
    renderMenu();
    draw(event.target.checked ? id : null);
  };

  // ---- The other flights' data

  function pathPoint(point) {
    const position = [point.ins, point.position].find(geographicPosition);
    const t = utcSeconds(point);
    return position && Number.isFinite(t) ? {t, lat: position.lat, lon: position.lon} : null;
  }

  // What to subtract from a UTC time in seconds for this flight's clock (time_s)
  function clockStart() {
    const own = (D.path || []).find(point => point.utc);
    return own ? utcSeconds(own) - own.time_s : NaN;
  }

  // For the charts: the flight's path points on this flight's clock (time_s), matched by UTC
  function chartSamples(path) {
    const base = clockStart();
    return deriveGroundspeed(path)
      .map(point => ({...point, time_s: utcSeconds(point) - base}))
      .filter(point => Number.isFinite(point.time_s))
      .sort((a, b) => a.time_s - b.time_s);
  }

  async function load(id) {
    if (flights.has(id)) return flights.get(id);
    const detail = await fetch(`/api/flights/${id}/detail`).then(r => r.ok ? r.json() : null).catch(() => null);
    const path = detail?.path || [];
    const index = D.overlapping_flights.findIndex(flight => flight.flight_id === id);
    const flight = {
      points: path.map(pathPoint).filter(Boolean).sort((a, b) => a.t - b.t),
      samples: chartSamples(path),
      color: colorOf(index),
      info: D.overlapping_flights[index],
      model: AircraftModel.kindOf(detail),
      file: detail?.aircraft_model_file,
    };
    flights.set(id, flight);
    return flight;
  }

  // The chosen flights that are loaded, for the charts
  const loaded = () => [...shown()].map(id => flights.get(id)).filter(flight => flight?.samples.length);

  // The chosen flights, loaded when needed, for the map and the 3D view
  const loadShown = () => Promise.all([...shown()].map(load));

  // ---- Map

  // The path as lines, a new one after each gap
  function pathSegments(points) {
    let segment = [];
    const segments = [segment];
    points.forEach((point, i) => {
      if (i && point.t - points[i - 1].t > LINE_GAP_S) segments.push(segment = []);
      segment.push([point.lat, point.lon]);
    });
    return segments;
  }

  function segmentLayer(segment, color) {
    if (segment.length > 1) return L.polyline(segment, {color, weight: 3, opacity: .85});
    return L.circleMarker(segment[0], {radius: 3, color});
  }

  function drawFlight(flight) {
    const label = esc(nameOf(flight.info));
    const popup = `${label} <a href="/flight/${flight.info.flight_id}#path">Open</a>`;
    const base = clockStart();
    const segments = pathSegments(flight.points);
    const times = PathWindow.split(flight.points.map(point => point.t - base), segments);
    segments.forEach((segment, i) => {
      const line = PathWindow.setTimes(segmentLayer(segment, flight.color), times[i]);
      line.bindTooltip(label, {sticky: true}).bindPopup(popup).addTo(layer);
    });
    const style = {radius: 7, color: '#000', weight: 2, fillColor: flight.color, fillOpacity: 1};
    flight.marker = L.circleMarker([0, 0], style).bindTooltip(label);
  }

  function zoomToInclude(flight) {
    if (!flight?.points.length) return;
    const bounds = layer.getBounds();
    if (bounds.isValid() && !map.getBounds().contains(bounds)) map.fitBounds(bounds.extend(map.getBounds()));
  }

  // Draws the chosen flights on the current map; `added` (a flight id) zooms to include its path
  async function draw(added) {
    const drawnMap = map;
    if (!drawnMap) return;
    const chosen = await loadShown();
    if (drawnMap !== map) return;  // the map was redrawn meanwhile
    layer?.remove();
    layer = L.featureGroup().addTo(map);
    for (const flight of chosen) {
      flight.marker = null;
      if (flight.points.length) drawFlight(flight);
    }
    const missing = chosen.filter(flight => !flight.points.length).map(flight => nameOf(flight.info));
    $('overlapBtn').title = missing.length ? 'No map path for: ' + missing.join(', ')
      : 'Other aircraft in the air during this flight: show their paths on the map, moving with this flight\'s time';
    if (added != null) zoomToInclude(flights.get(added));
    moveMarkers(shownAt);
    PathWindow.update();
    Charts.draw(shownAt);
    if (view3d) Scene3d.build();  // rebuild the 3D view with the chosen flights
  }

  // The points before and after time t
  function pointsAround(points, t) {
    let before = 0, after = points.length - 1;
    while (after - before > 1) {
      const middle = (before + after) >> 1;
      if (points[middle].t < t) before = middle;
      else after = middle;
    }
    return [points[before], points[after]];
  }

  // Where a flight is at time t, or null outside its recorded path
  function positionAt(points, t) {
    if (!Number.isFinite(t)) return null;
    if (t < points[0].t - END_MARGIN_S || t > points.at(-1).t + END_MARGIN_S) return null;
    const [before, after] = pointsAround(points, t);
    const nearest = Math.abs(after.t - t) < Math.abs(before.t - t) ? after : before;
    if (Math.abs(nearest.t - t) > MARKER_GAP_S) return null;
    const part = (t - before.t) / (after.t - before.t);
    const isBetween = part > 0 && part < 1 && after.t - before.t <= SMOOTH_GAP;
    if (!isBetween) return [nearest.lat, nearest.lon];
    return [before.lat + (after.lat - before.lat) * part, before.lon + (after.lon - before.lon) * part];
  }

  // Places the markers at the time of this flight's point i, or at `time_s` (this flight's clock) between two points
  // while playing.
  function moveMarkers(i, time_s) {
    const point = D.path?.[i];
    const offset = time_s != null ? time_s - point?.time_s : 0;
    const t = point ? utcSeconds(point) + offset : NaN;
    for (const id of shown()) {
      const flight = flights.get(id);
      if (!flight?.marker || !layer) continue;
      const position = positionAt(flight.points, t);
      if (position) flight.marker.setLatLng(position).addTo(layer);
      else flight.marker.remove();
    }
  }

  return {draw, loaded, loadShown, moveMarkers, renderMenu};
})();
