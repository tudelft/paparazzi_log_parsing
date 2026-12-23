function initMap() {
  if (typeof L === 'undefined') { $('mapMsg').textContent = 'The map library (Leaflet) could not be loaded; the server needs internet access for the map and tiles in your browser.'; return; }
  map = L.map('map').setView([52.0, 4.4], 8);
  L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {maxZoom: 19, attribution: '© OpenStreetMap contributors'}).addTo(map);
  layers = new L.FeatureGroup();
  visibleBoundaries = L.layerGroup().addTo(map);
  namedMarkers = L.layerGroup().addTo(map);
  layers.on('layerremove', e => visibleBoundaries.removeLayer(e.layer));
  layers.on('layeradd', e => {
    if (showAll() || map.getZoom() >= 13 || e.layer.placeId === selectedPlace)
      visibleBoundaries.addLayer(e.layer);
  });
  map.on('zoomend', renderNamedPlaces);
  UasZones.attach(map);
  map.on(L.Draw.Event.CREATED, e => {
    stopAdd();
    pendingLayer = e.layer.addTo(map);
    EditDialogs.open('location', null, {shape: shapeOf(e.layer),
      saved: id => { if (id) pendingPlace = id; return loadPlaces(); },
      closed: () => { if (pendingLayer) { pendingLayer.remove(); pendingLayer = null; } }});
  });
  map.on(L.Draw.Event.DRAWSTOP, () => {
    if (adding) stopAdd();  // Escape while drawing a new location
  });
}

function bindPlace(layer, place) {
  layer.bindTooltip(esc(place.name), {permanent: place.id === selectedPlace, direction: 'top'});
  layer.on('click', e => openPlace(place.id, e.originalEvent));
  return layer;
}

function renderNamedPlaces() {
  if (!map || !visibleBoundaries) return;
  const local = map.getZoom() >= 13, editing = showAll();
  for (const layer of visibleBoundaries.getLayers()) {
    if (!layers.hasLayer(layer) || (!local && !editing && layer.placeId !== selectedPlace))
      visibleBoundaries.removeLayer(layer);
  }
  for (const layer of layers.getLayers()) {
    const selected = layer.placeId === selectedPlace;
    if (local || editing || selected) visibleBoundaries.addLayer(layer);
    if (layer.getTooltip().options.permanent !== selected) {
      const content = layer.getTooltip().getContent();
      layer.unbindTooltip().bindTooltip(content, {permanent: selected, direction: 'top'});
    }
  }
  namedMarkers.clearLayers();
  if (local || editing) return;
  const groups = new Map();
  for (const place of placeData.places) {
    if (place.id === selectedPlace) continue;
    const center = boundaryBounds(layerById.get(place.id)).getCenter();
    const pixel = map.project(center);
    const key = `${Math.floor(pixel.x / 64)},${Math.floor(pixel.y / 64)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({place, center});
  }
  for (const group of groups.values()) {
    const bounds = L.latLngBounds(group.map(p => p.center));
    const marker = L.marker(bounds.getCenter(), {
      icon: L.divIcon({className: 'place-marker', html: group.length > 1 ? String(group.length) : '', iconSize: [34, 34]}),
      title: group.length > 1 ? `${group.length} locations: click to zoom in` : group[0].place.name,
    }).addTo(namedMarkers);
    marker.bindTooltip(group.length > 1 ? `${group.length} locations` : esc(group[0].place.name));
    marker.on('click', () => {
      if (group.length === 1) openPlace(group[0].place.id);
      else map.fitBounds(bounds.pad(.3), {maxZoom: Math.min(13, map.getZoom() + 3), animate: false});
    });
  }
}
