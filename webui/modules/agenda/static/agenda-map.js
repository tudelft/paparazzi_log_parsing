// The map libraries (Leaflet, Leaflet.draw, Turf for the buffer outline) load only when a map is needed.
let mapLibs = null;
function needMap() {
  const css = href => new Promise(r => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.onload = l.onerror = r; document.head.append(l); });
  const js = src => new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = fail; document.head.append(s); });
  return mapLibs = mapLibs || Promise.all([css('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'), css('https://unpkg.com/leaflet-draw@1.0.4/dist/leaflet.draw.css')])
    .then(() => js('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'))
    .then(() => Promise.all([js('https://unpkg.com/leaflet-draw@1.0.4/dist/leaflet.draw.js'), js('https://unpkg.com/@turf/turf@6.5.0/turf.min.js')]));
}
function newMap(el) {
  const m = L.map(el, {attributionControl: false, scrollWheelZoom: false});
  L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {maxZoom: 19}).addTo(m);
  return m;
}
// A location's boundary, a flight area and its ground risk buffer (inside: the server's verdict) on a map.
function drawArea(m, group, shape, a) {
  group.clearLayers();
  // a circle needs a map with a view before it is added (its radius is projected); fit() below sets the real view
  if (!m._loaded) m.setView(shape.type === 'circle' ? shape.center : L.latLngBounds(shape.points).getCenter(), 15);
  const boundary = shape.type === 'circle' ? L.circle(shape.center, {radius: shape.radius_m}) : L.polygon(shape.points);
  boundary.setStyle({color: '#57606a', weight: 2, fill: false, dashArray: '2 4'}).addTo(group);
  if (a && a.area && a.buffer_m && window.turf) {
    const ring = [...a.area.map(([lat, lon]) => [lon, lat]), [a.area[0][1], a.area[0][0]]];
    const buffer = turf.buffer(turf.polygon([ring]), a.buffer_m, {units: 'meters', steps: 16});
    L.polygon(buffer.geometry.coordinates[0].map(([lon, lat]) => [lat, lon]),
      {color: '#cf222e', weight: a.inside ? 2 : 4, fillOpacity: a.inside ? .06 : .18, dashArray: '6 4'}).addTo(group);  // bolder: crosses the boundary
  }
  if (a && a.area) L.polygon(a.area, {color: '#1a7f37', weight: 2, fillOpacity: .25}).addTo(group);
  // Fit the boundary, area and buffer; again once the dialog has its final size (a map laid out while the dialog
  // opens is still small, which zoomed far out).
  const fit = () => { m.invalidateSize(); m.fitBounds(L.featureGroup(group.getLayers()).getBounds(), {padding: [10, 10]}); };
  fit();
  requestAnimationFrame(fit);
  setTimeout(fit, 300);
}
