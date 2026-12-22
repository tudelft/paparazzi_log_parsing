// The small read-only map on the Overview; clicking it opens Path & charts.
// From flight-*.js: pathSegments(), pathSource(), PathBreaks. From other scripts: Leaflet, layerColor().
window.OverviewMap = (() => {
  const MAX_ZOOM = 22;
  const MAX_TILE_ZOOM = 19;
  const MAX_FIT_ZOOM = 18;
  const MAX_FIT_ZOOM_INS = 21;  // the INS path is precise enough for a small (indoor) flight
  const READ_ONLY = {
    attributionControl: false,
    boxZoom: false,
    doubleClickZoom: false,
    dragging: false,
    keyboard: false,
    scrollWheelZoom: false,
    touchZoom: false,
    zoomControl: false,
  };
  let map = null;

  function segmentLayer(points) {
    const color = layerColor('path');
    if (points.length > 1) return L.polyline(points, {color, weight: 3});
    return L.circleMarker(points[0], {radius: 3, color, fillOpacity: 1});
  }

  // Into the element the Overview has just written
  function draw() {
    map?.remove();
    map = null;
    const box = $('overviewMap');
    if (!box) return;
    const segments = pathSegments();
    if (!window.L || !segments.length) {
      box.parentElement.hidden = true;
      return;
    }
    map = L.map(box, READ_ONLY);
    L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {maxNativeZoom: MAX_TILE_ZOOM, maxZoom: MAX_ZOOM}).addTo(map);
    const track = L.featureGroup().addTo(map);
    for (const points of segments) segmentLayer(points).addTo(track);
    PathBreaks.addLines(track, 2);
    const maxZoom = pathSource() === 'ins' ? MAX_FIT_ZOOM_INS : MAX_FIT_ZOOM;
    map.fitBounds(track.getBounds().pad(.15), {maxZoom});
  }

  return {draw};
})();
