// The map of the Overview.
function renderMap(list) {
  if (!map) {
    map = L.map('map', {scrollWheelZoom: false}).setView([52, 4.4], 6);
    L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {maxZoom: 19, attribution: '© OpenStreetMap contributors'}).addTo(map);
  }
  map.invalidateSize();  // it may have been hidden (no flights) before
  if (mapLayer) mapLayer.remove();
  mapLayer = L.featureGroup().addTo(map);
  if (KIND === 'locations') {
    const sh = D.item.shape, style = {color: '#1f6feb', weight: 2, fillOpacity: .12};
    if (sh.type === 'circle') L.circle(sh.center, {...style, radius: sh.radius_m}).addTo(mapLayer);
    else L.polygon(sh.points, style).addTo(mapLayer);
    Modules.call('locations.map', D.item, mapLayer);  // e.g. the agenda's flight area
  }
  const spots = new Map();
  for (const f of list) {
    if (f.takeoff_lat == null) continue;
    const k = `${f.takeoff_lat.toFixed(4)},${f.takeoff_lon.toFixed(4)}`;
    const s = spots.get(k) || {lat: f.takeoff_lat, lon: f.takeoff_lon, n: 0, seconds: 0, place: f.takeoff_place};
    s.n += 1; s.seconds += f.duration_s || 0;
    spots.set(k, s);
  }
  for (const s of spots.values()) {
    L.circleMarker([s.lat, s.lon], {radius: Math.min(14, 5 + Math.sqrt(s.n) * 1.5), color: '#1a7f37', weight: 2, fillOpacity: .55})
      .bindTooltip(`${s.place ? esc(s.place) + '<br>' : ''}${s.n} flight${s.n === 1 ? '' : 's'}, ${fmtHours(s.seconds)}`).addTo(mapLayer);
  }
  const b = mapLayer.getBounds();
  if (b.isValid()) map.fitBounds(b.pad(0.2), {maxZoom: 16});
}
