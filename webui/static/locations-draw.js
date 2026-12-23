// Add location (administrators): draw one shape on the map (the bar on the map picks its kind), then name it in
// New location, the same dialog as Edit location.
// From locations-state.js: LocationsState, $. From locations-map.js: LocationsMap. From locations-page.js, once the
// page runs: LocationsPage. From edit-dialogs.js: EditDialogs. Leaflet with Leaflet.draw: L.
window.LocationsDraw = (() => {
  let drawer = null;  // of Leaflet.draw, while a shape is being drawn
  let drawnShape = null;  // stays on the map while New location is open

  let isAvailable = false;  // stays false when Leaflet or Leaflet.draw could not be loaded

  const isDrawing = () => !!drawer;

  function newDrawer(map, kind) {
    if (kind === 'rectangle') return new L.Draw.Rectangle(map, {});
    if (kind === 'circle') return new L.Draw.Circle(map, {});
    return new L.Draw.Polygon(map, {allowIntersection: false});
  }

  function start() {
    const {map} = LocationsMap;
    if (!isAvailable || !LocationsState.isAdmin()) return;
    stop();
    drawer = newDrawer(map, $('drawType').value);
    drawer.enable();
    $('drawBar').hidden = false;
    LocationsMap.render();
    $('map').scrollIntoView({behavior: 'smooth', block: 'nearest'});
  }

  function stop() {
    if (!drawer) return;
    const stopped = drawer;
    drawer = null;  // first: disable() fires DRAWSTOP, which calls stop() again
    stopped.disable();
    $('drawBar').hidden = true;
    LocationsMap.render();
  }

  // As the server keeps it
  function shapeOf(layer) {
    if (layer instanceof L.Circle) {
      const {lat, lng} = layer.getLatLng();
      return {type: 'circle', center: [lat, lng], radius_m: layer.getRadius()};
    }
    const [corners] = layer.getLatLngs();
    return {type: 'polygon', points: corners.map(({lat, lng}) => [lat, lng])};
  }

  function removeDrawnShape() {
    drawnShape?.remove();
    drawnShape = null;
  }

  function nameShape(layer) {
    stop();
    drawnShape = layer.addTo(LocationsMap.map);
    EditDialogs.open('location', null, {
      shape: shapeOf(layer),
      saved: id => LocationsPage.loadNew(id),
      closed: removeDrawnShape,
    });
  }

  function attach(map) {
    if (!L.Draw) return;
    isAvailable = true;
    map.on(L.Draw.Event.CREATED, event => nameShape(event.layer));
    map.on(L.Draw.Event.DRAWSTOP, stop);  // Escape while drawing
  }

  $('drawType').onchange = () => {
    if (isDrawing()) start();
  };

  return {
    get isAvailable() { return isAvailable; },
    attach,
    isDrawing,
    start,
    stop,
  };
})();
