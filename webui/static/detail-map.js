// The map on the Overview: the takeoff points of the shown flights, and on the page of a location also its area.
// Modules add to it (page hook locations.map).
// From detail-state.js: DetailState, $. From detail-format.js: DetailFormat. From Leaflet: L. From the theme: esc,
// Modules.
window.DetailMap = (() => {
  const state = DetailState;
  const {counted, hours} = DetailFormat;
  const AREA_STYLE = {color: '#1f6feb', weight: 2, fillOpacity: .12};
  const SPOT_STYLE = {color: '#1a7f37', weight: 2, fillOpacity: .55};
  let map = null;
  let layer = null;  // everything on the map but the background

  function create() {
    map = L.map('map', {scrollWheelZoom: false}).setView([52, 4.4], 6);
    L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {
      maxZoom: 19,
      attribution: '© OpenStreetMap contributors',
    }).addTo(map);
  }

  function drawArea(place) {
    const {shape} = place;
    if (shape.type === 'circle') L.circle(shape.center, {...AREA_STYLE, radius: shape.radius_m}).addTo(layer);
    else L.polygon(shape.points, AREA_STYLE).addTo(layer);
    Modules.call('locations.map', place, layer);  // e.g. the agenda's flight area
  }

  // Takeoffs within about 10 m of each other are one spot
  function spotsOf(flights) {
    const spots = new Map();
    for (const flight of flights) {
      const {takeoff_lat: lat, takeoff_lon: lon} = flight;
      if (lat == null) continue;
      const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
      if (!spots.has(key)) spots.set(key, {lat, lon, place: flight.takeoff_place, count: 0, seconds: 0});
      const spot = spots.get(key);
      spot.count += flight.flight_count || 1;  // a paper record can join several logged flights
      spot.seconds += flight.duration_s || 0;
    }
    return [...spots.values()];
  }

  function drawSpot(spot) {
    const place = spot.place ? `${esc(spot.place)}<br>` : '';
    const radius = Math.min(14, 5 + Math.sqrt(spot.count) * 1.5);
    L.circleMarker([spot.lat, spot.lon], {...SPOT_STYLE, radius})
      .bindTooltip(`${place}${counted(spot.count, 'flight')}, ${hours(spot.seconds)}`)
      .addTo(layer);
  }

  function draw(flights) {
    const isLocation = state.kind === 'locations';
    $('mapTitle').textContent = isLocation ? 'Area and takeoff points' : 'Takeoff locations';
    if (!map) create();
    map.invalidateSize();  // it may have been hidden (no flights) before
    if (layer) layer.remove();
    layer = L.featureGroup().addTo(map);
    if (isLocation) drawArea(state.data.item);
    spotsOf(flights).forEach(drawSpot);
    const bounds = layer.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds.pad(0.2), {maxZoom: 16});
  }

  // After the Overview was hidden: the map was laid out without a size
  function redraw() {
    if (map) draw(state.shownFlights());
  }

  return {draw, redraw};
})();
