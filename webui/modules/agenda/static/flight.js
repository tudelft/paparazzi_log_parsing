// The agenda on the flight page (modules/agenda, page hooks of flight.html): the outdoor operation this flight
// belongs to (D.operation: its slot and team, with the planned height and 1:1 buffer, or that a flight at a bookable
// location was not planned), and its location boundary, flight area and ground risk buffer under the path.
(() => {
  const TURF = 'https://unpkg.com/@turf/turf@6.5.0/turf.min.js';
  const PANE = 'operationArea';
  const PANE_Z_INDEX = 350;  // below the path (overlay pane, 400)
  let turfLoad = null;  // the promise, once asked for

  // ---- Rows of the Operation box

  const missingHtml = place => '<span style="color:var(--warn);font-weight:600">Not planned</span> '
    + `<span class="mute">no outdoor operation booked at ${esc(place)} for this time</span>`;

  // "2026-01-07 10:00–12:00", with the end's date when that is another day
  function slotTime({start, end}) {
    const day = start.slice(0, 10);
    const until = end.slice(0, 10) === day ? end.slice(11) : end.replace('T', ' ');
    return `${day} ${start.slice(11)}–${until}`;
  }

  function bufferHtml(operation) {
    if (!operation.buffer_m) return '';
    const size = ` · height ${operation.height_m} m, buffer ${Math.round(operation.buffer_m)} m (1:1) `;
    if (operation.buffer_inside) return size + '<span style="color:var(--ok)">✓ inside</span>';
    if (operation.buffer_inside !== false) return size;
    return size + '<span style="color:var(--err);font-weight:600">! crossed the boundary</span>';
  }

  function plannedHtml(operation) {
    const url = `/agenda?item=${operation.thing_id}&amp;week=${esc(operation.start.slice(0, 10))}`
      + `&amp;slot=${operation.booking_id}`;
    return `<a href="${url}">${esc(operation.place)}, ${esc(slotTime(operation))} local</a>`
      + ` · team ${esc(operation.pic)}${bufferHtml(operation)}`
      + ` <span class="mute">${operation.automatic ? '(matched)' : '(linked by hand)'}</span>`;
  }

  // kv(label, html): the page's row helper
  Modules.on('flight.operation', ({operation}, kv) => {
    if (!operation) return '';
    return kv('Flight plan', operation.missing ? missingHtml(operation.missing) : plannedHtml(operation));
  });

  // ---- The map

  function boundaryLayer(shape) {
    const layer = shape.type === 'circle'
      ? L.circle(shape.center, {radius: shape.radius_m, pane: PANE})
      : L.polygon(shape.points, {pane: PANE});
    return layer.setStyle({color: '#57606a', weight: 2, fill: false, dashArray: '2 4', interactive: false});
  }

  const areaLayer = points =>
    L.polygon(points, {pane: PANE, color: '#1a7f37', weight: 2, fillOpacity: .2, interactive: false})
      .bindTooltip('Flight area');

  // Bolder when it crosses the boundary
  function bufferLayer({area, buffer_m: distanceM, inside}) {
    const ring = [...area, area[0]].map(([lat, lon]) => [lon, lat]);
    const buffer = turf.buffer(turf.polygon([ring]), distanceM, {units: 'meters', steps: 16});
    const points = buffer.geometry.coordinates[0].map(([lon, lat]) => [lat, lon]);
    const style = inside === false ? {weight: 4, fillOpacity: .18} : {weight: 2, fillOpacity: .06};
    return L.polygon(points, {pane: PANE, color: '#cf222e', dashArray: '6 4', interactive: false, ...style});
  }

  async function drawBuffer(map, plan, currentMap) {
    turfLoad = turfLoad || window.loadThemeScript(TURF);
    try {
      await turfLoad;
      if (map === currentMap()) bufferLayer(plan).addTo(map);  // else the map was redrawn meanwhile
    } catch {
      // without Turf there is no buffer outline
    }
  }

  // The booked team's area and buffer, else the location's default, in their own pane. currentMap() is the page's map
  // now. Returns the boundary's bounds (to zoom to when there is no path), or null.
  Modules.on('flight.map', (map, {operation}, currentMap) => {
    const plan = operation?.map;
    if (!plan?.boundary) return null;
    map.createPane(PANE).style.zIndex = PANE_Z_INDEX;
    const boundary = boundaryLayer(plan.boundary).addTo(map);
    if (plan.area) areaLayer(plan.area).addTo(map);
    if (plan.area && plan.buffer_m) drawBuffer(map, plan, currentMap);
    return boundary.getBounds();
  });
})();
