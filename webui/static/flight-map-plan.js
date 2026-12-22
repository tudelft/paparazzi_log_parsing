// The flight plan on the map: sectors, waypoints and the waypoints that were moved during the flight.
// From flight-*.js: D, map, geographicPosition(), LayerColors, WaypointMoves.
window.MapPlan = (() => {
  const SECTOR_COLOR = '#8250df';  // of a sector without a usable colour
  let planLayer = null;
  let shownWaypoints = null;
  let hiddenWaypoints = null;  // names starting with _

  // Draws the plan on a new map; shownLayers() of the result: what the map can fit without a path
  function draw() {
    planLayer = L.layerGroup();
    shownWaypoints = L.featureGroup().addTo(planLayer);
    hiddenWaypoints = L.featureGroup();
    const waypoints = (D.flight_plan?.waypoints || []).filter(geographicPosition);
    const sectors = drawSectors(waypoints);
    drawWaypoints(waypoints);
    if (!waypoints.length) {
      $('showPlan').disabled = true;
      $('showPlan').parentElement.title = 'No flight plan in the log';
    }
    setupHiddenWaypoints();
    bindToggle($('showPlan'), planLayer, map);
    const shownLayers = () =>
      [sectors, shownWaypoints, ...($('showHiddenWaypoints').checked ? [hiddenWaypoints] : [])];
    return {shownLayers};
  }

  // A checkbox that shows a layer on its parent (the map or another layer), now and when it changes
  function bindToggle(box, layer, parent) {
    const update = () => {
      if (box.checked) layer.addTo(parent);
      else parent.removeLayer(layer);
    };
    box.onchange = update;
    update();
  }

  // ---- Sectors

  function drawSectors(waypoints) {
    const layer = L.featureGroup();
    const byName = new Map(waypoints.map(waypoint => [waypoint.name, waypoint]));
    const invalid = [];
    for (const sector of D.flight_plan?.sectors || []) {
      const corners = (sector.corners || []).map(name => byName.get(name));
      const name = sector.name || 'Unnamed sector';
      if (corners.length < 3 || corners.some(corner => !corner)) invalid.push(name);
      else sectorLayer(sector, corners).bindTooltip(esc(name)).addTo(layer);
    }
    const isEmpty = !layer.getLayers().length;
    $('showSectors').disabled = isEmpty;
    $('showSectors').parentElement.title = sectorsTitle(invalid, isEmpty);
    bindToggle($('showSectors'), layer, map);
    return layer;
  }

  function sectorLayer(sector, corners) {
    const isColor = typeof sector.color === 'string' && CSS.supports('color', sector.color);
    const color = isColor ? sector.color : SECTOR_COLOR;
    return L.polygon(corners.map(corner => [corner.lat, corner.lon]), {color, weight: 2, fillOpacity: .08});
  }

  function sectorsTitle(invalid, isEmpty) {
    if (invalid.length) {
      return 'Cannot draw sectors with missing/unlocated corners or fewer than three corners: ' + invalid.join(', ');
    }
    return isEmpty ? 'No sectors in the log' : '';
  }

  // ---- Waypoints

  function labelHtml(name, altitude) {
    const title = altitude != null ? ` title="Altitude: ${esc(altitude)} m"` : '';
    return `<span${title}>${esc(name)}</span>`;
  }

  function waypointMarker(waypoint) {
    const dot = {radius: 4, color: LayerColors.of('waypoints'), weight: 2, fillColor: '#fff', fillOpacity: 1};
    const label = {permanent: true, interactive: true, direction: 'top', offset: [0, -5], opacity: 1, className: 'wp'};
    return L.circleMarker([waypoint.lat ?? 0, waypoint.lon ?? 0], dot)
      .bindTooltip(labelHtml(waypoint.name, waypoint.alt_m), label);
  }

  function layerOf(name) {
    return typeof name === 'string' && name.startsWith('_') ? hiddenWaypoints : shownWaypoints;
  }

  function drawWaypoints(waypoints) {
    const markers = new Map();  // by waypoint of the plan
    const addMarker = waypoint => waypointMarker(waypoint).addTo(layerOf(waypoint.name));
    for (const waypoint of waypoints) markers.set(waypoint, addMarker(waypoint));
    for (const moved of WaypointMoves.all()) {
      const marker = markers.get(moved.plan) || addMarker({name: moved.name});  // else not in the plan
      moved.map = movedLayers(moved, marker);
    }
  }

  function setupHiddenWaypoints() {
    const isEmpty = !hiddenWaypoints.getLayers().length;
    $('showHiddenWaypoints').disabled = isEmpty;
    $('showHiddenWaypoints').parentElement.title = isEmpty ? 'No hidden waypoints in the log'
      : 'Reveal waypoint dots and names starting with _';
    bindToggle($('showHiddenWaypoints'), hiddenWaypoints, planLayer);
  }

  // ---- Moved waypoints: where they are at the time shown, the flight-plan position faint and dashed

  function movedLayers(moved, marker) {
    const layers = {layer: layerOf(moved.name), marker, shown: undefined};  // shown: the position drawn
    if (!moved.plan) return layers;
    const {lat, lon} = moved.plan;
    const style = {color: LayerColors.of('waypoints'), weight: 1.5, dashArray: '3 4', opacity: .6};
    layers.plan = L.circleMarker([lat, lon], {...style, radius: 4, fill: false})
      .bindTooltip(`${esc(moved.name)}: flight-plan position`);
    layers.link = L.polyline([[lat, lon], [lat, lon]], style);
    return layers;
  }

  // The moved waypoints at time t: only the ones whose position changed since the last call are touched
  function moveWaypoints(t) {
    for (const moved of WaypointMoves.all()) {
      if (!moved.map) continue;
      const position = WaypointMoves.positionAt(moved, t);
      if (position === moved.map.shown) continue;
      moved.map.shown = position;
      placeWaypoint(moved, position);
    }
  }

  function placeWaypoint({name, plan, map: layers}, position) {
    if (position) {
      layers.marker.setLatLng([position.lat, position.lon])
        .setTooltipContent(labelHtml(name, position.alt_m))
        .addTo(layers.layer);
    } else {
      layers.marker.remove();
    }
    if (!plan) return;
    if (position && !WaypointMoves.isSameSpot(position, plan)) {
      layers.plan.addTo(layers.layer);
      layers.link.setLatLngs([[plan.lat, plan.lon], [position.lat, position.lon]]).addTo(layers.layer);
    } else {
      layers.plan.remove();
      layers.link.remove();
    }
  }

  return {draw, moveWaypoints};
})();
