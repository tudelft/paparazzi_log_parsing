// The 2D map of the flight path. Sets map and marker (flight-base.js).
// From flight-*.js: D, shownAt, show(), the path helpers of flight-track.js, Charts, LayerColors, MapPlan,
// Overlap, OverviewMap, PathBreaks, PathWindow, Replay, ViewLink, ViewSwitch.
// From other files: UasZones, Modules, MediaSync.
window.FlightMap = (() => {
  const START_VIEW = [[52, 4.4], 6];  // centre and zoom without anything to show
  // Tiles stop at zoom 19; beyond that they are scaled up so small indoor (OptiTrack) paths can be inspected.
  const TILE_ZOOM = 19;
  const MAX_ZOOM = 23;
  const FIT_ZOOM_INS = 22;
  const FIT_MARGIN = .1;
  const TAKEOFF_COLOR = '#1a7f37';
  const LANDING_COLOR = '#c62828';
  let fitWhenShown = null;  // fits a map that was built while hidden (3D shown)

  function build() {
    map = L.map('map', {maxZoom: MAX_ZOOM}).setView(...START_VIEW);
    L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {
      maxNativeZoom: TILE_ZOOM,
      maxZoom: MAX_ZOOM,
      attribution: '© OpenStreetMap contributors',
    }).addTo(map);
    UasZones.attach(map);
    setupPathSource();
    const track = trackLayer();
    const areaBounds = Modules.first('flight.map', map, D, () => map);  // e.g. the agenda's planned flight area
    track.addTo(map);
    const plan = MapPlan.draw();
    const trackBounds = track.getBounds();  // of the whole path, also when a part is shown
    const fitAll = () => fit(trackBounds, plan, areaBounds);
    fitAll();
    MediaSync.map2d();  // photo markers
    fitWhenShown = $('map').hidden ? fitAll : null;
    Replay.setupBar();
    Overlap.renderMenu();
    Overlap.draw();
    Charts.draw();
    show(0);
    ViewLink.applyTime();
    ViewSwitch.apply();
  }

  // Draws the map again, with another path or other colours; the caller shows the time again
  function rebuild() {
    map.remove();
    map = null;
    marker = null;
    build();
    OverviewMap.draw();
  }

  // After the 3D view: the map may have another size than when it was drawn
  function onShown() {
    map.invalidateSize();
    fitWhenShown?.();
    fitWhenShown = null;
  }

  function setupPathSource() {
    $('pathSource').hidden = !hasInsPath() || !hasGpsPath();
    $('pathSource').value = pathSource();
    $('pathSource').onchange = () => {
      setParam('path', $('pathSource').value);
      const wasShownAt = shownAt;
      rebuild();
      show(wasShownAt);
    };
  }

  // ---- The path, with its ends and the takeoff and landing

  function trackLayer() {
    const track = L.featureGroup();
    const located = D.path.filter(point => geographicPosition(mapPos(point)));
    const segments = pathSegments();
    const times = PathWindow.split(geoIndexes().map(i => D.path[i].time_s), segments);
    segments.forEach((points, i) => PathWindow.setTimes(segmentLayer(points), times[i]).addTo(track));
    PathBreaks.addLines(track, 3);
    if (located.length) addEnds(track, located);
    $('mapMsg').textContent = located.length ? pathMessage(located, segments) : noPathMessage();
    addEvent(track, eventPosition('takeoff', located[0]), 'Takeoff', TAKEOFF_COLOR);
    addEvent(track, eventPosition('landing', located[located.length - 1]), 'Landing', LANDING_COLOR);
    return track;
  }

  function segmentLayer(points) {
    const color = LayerColors.of('path');
    if (points.length > 1) return L.polyline(points, {color, weight: 4});
    return L.circleMarker(points[0], {radius: 3, color, fillOpacity: 1});
  }

  function addEnds(track, located) {
    const latLng = point => [mapPos(point).lat, mapPos(point).lon];
    const first = latLng(located[0]);
    const last = latLng(located[located.length - 1]);
    const style = {radius: 4, color: LayerColors.of('path'), fillOpacity: .9};
    L.circleMarker(first, style).bindTooltip('First recorded position').addTo(track);
    L.circleMarker(last, style).bindTooltip('Last recorded position').addTo(track);
    marker = L.circleMarker(first, {
      radius: 8,
      color: '#000',
      weight: 2,
      fillColor: LayerColors.of('aircraft'),
      fillOpacity: 1,
    });
  }

  // The logbook's takeoff/landing places come from GPS; with the INS path use its own first/last point.
  function eventPosition(event, pathEnd) {
    return pathSource() === 'ins' ? mapPos(pathEnd || {}) : D.entry?.[event]?.location;
  }

  function addEvent(track, position, label, color) {
    if (!geographicPosition(position)) return;
    L.circleMarker([position.lat, position.lon], {radius: 5, color, fillOpacity: .9}).bindTooltip(label).addTo(track);
  }

  // ---- What the path is made of, under the map

  function pathMessage(located, segments) {
    const isIns = pathSource() === 'ins';
    const borrowed = D.path_points_from_other_log || 0;
    const recovered = isIns ? 0 : located.filter(point => point.position.source === 'navigation').length;
    const notes = [];
    if (located.length < D.path.length || segments.length > 1) {
      notes.push('Partial path: samples without valid geographic coordinates and gaps over 5 seconds are bridged by '
        + 'a dashed straight line, an estimate.');
    }
    if (borrowed) {
      notes.push(`Includes ${borrowed} points from the other log of this flight (missing positions and gaps).`);
    }
    if (isIns && placedTrack()) {
      notes.push(`No GPS: the local position is drawn from the centre of ${D.track_origin.name}, without rotation `
        + '(a rough location only).');
    }
    if (recovered) {
      notes.push(`Includes ${recovered} GPS-validated navigation positions; these have no GPS altitude.`);
    }
    return notes.join(' ');
  }

  function noPathMessage() {
    if (!D.path.length) return 'No path samples stored for this flight.';
    if (D.track_origin) {
      return 'No GPS, but a local position: choose a Location (Edit flight), or a default location for the project '
        + '(Edit project), to draw it on the map.';
    }
    return 'No valid geographic positions in the stored path. Sensor data may still be available in the charts.';
  }

  // ---- The view: the path, else the flight plan, else the flight's location

  function fit(trackBounds, plan, areaBounds) {
    const bounds = trackBounds.isValid() ? trackBounds : L.featureGroup(plan.shownLayers()).getBounds();
    const maxZoom = pathSource() === 'ins' ? FIT_ZOOM_INS : TILE_ZOOM;
    if (bounds.isValid()) map.fitBounds(bounds.pad(FIT_MARGIN), {maxZoom});
    else if (areaBounds) map.fitBounds(areaBounds.pad(FIT_MARGIN));
    else map.setView(...START_VIEW);
  }

  return {build, onShown, rebuild};
})();
