// The maps of Outdoor operations on the Agenda page: a location's boundary with a flight area and its ground risk
// buffer. The map libraries (Leaflet, Leaflet.draw, Turf for the buffer) load only when a map is needed.
// Uses nothing of the page.
window.AgendaMap = (() => {
  const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet';
  const LEAFLET_DRAW = 'https://unpkg.com/leaflet-draw@1.0.4/dist/leaflet.draw';
  const TURF = 'https://unpkg.com/@turf/turf@6.5.0/turf.min.js';
  const FIRST_ZOOM = 15;
  const DIALOG_OPEN_MS = 300;
  let libraries = null;  // the promise, once asked for

  function loadStyle(href) {
    return new Promise(resolve => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.onload = link.onerror = resolve;  // a map without its style still works
      document.head.append(link);
    });
  }

  async function loadLibraries() {
    await Promise.all([loadStyle(LEAFLET + '.css'), loadStyle(LEAFLET_DRAW + '.css')]);
    await window.loadThemeScript(LEAFLET + '.js');
    await Promise.all([window.loadThemeScript(LEAFLET_DRAW + '.js'), window.loadThemeScript(TURF)]);
  }

  function load() {
    libraries = libraries || loadLibraries();
    return libraries;
  }

  // A new map in the element with this id
  function create(elementId) {
    const map = L.map(elementId, {attributionControl: false, scrollWheelZoom: false});
    L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {maxZoom: 19}).addTo(map);
    return map;
  }

  function boundaryLayer(shape) {
    const isCircle = shape.type === 'circle';
    const layer = isCircle ? L.circle(shape.center, {radius: shape.radius_m}) : L.polygon(shape.points);
    return layer.setStyle({color: '#57606a', weight: 2, fill: false, dashArray: '2 4'});
  }

  // The outline around the points at a distance; [lat, lon] points in and out
  function bufferPoints(points, distanceM) {
    const ring = [...points, points[0]].map(([lat, lon]) => [lon, lat]);
    const buffer = turf.buffer(turf.polygon([ring]), distanceM, {units: 'meters', steps: 16});
    return buffer.geometry.coordinates[0].map(([lon, lat]) => [lat, lon]);
  }

  function bufferLayer(area) {
    const style = area.inside ? {weight: 2, fillOpacity: .06} : {weight: 4, fillOpacity: .18};  // bolder: crosses it
    return L.polygon(bufferPoints(area.area, area.buffer_m), {color: '#cf222e', dashArray: '6 4', ...style});
  }

  // group: the layer group to draw in; shape: the location's boundary; area: the server's answer {area, buffer_m,
  // inside}, may be missing
  function draw(map, group, shape, area) {
    group.clearLayers();
    // A circle needs a map with a view before it is added (its radius is projected); fit() below sets the real view.
    if (!map._loaded) {
      const center = shape.type === 'circle' ? shape.center : L.latLngBounds(shape.points).getCenter();
      map.setView(center, FIRST_ZOOM);
    }
    boundaryLayer(shape).addTo(group);
    if (area?.area && area.buffer_m && window.turf) bufferLayer(area).addTo(group);
    if (area?.area) L.polygon(area.area, {color: '#1a7f37', weight: 2, fillOpacity: .25}).addTo(group);

    // Again once the dialog has its final size: a map laid out while the dialog opens is still small, which zoomed far
    // out.
    function fit() {
      map.invalidateSize();
      map.fitBounds(L.featureGroup(group.getLayers()).getBounds(), {padding: [10, 10]});
    }
    fit();
    requestAnimationFrame(fit);
    setTimeout(fit, DIALOG_OPEN_MS);
  }

  return {load, create, draw};
})();
