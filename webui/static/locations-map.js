// The map: boundaries of the locations when zoomed in, else a marker per location or per group of near ones.
// A boundary or a marker opens the location page, a group zooms in.
// From locations-state.js: LocationsState, $. From locations-draw.js, once the page runs: LocationsDraw.
// From uas_zones.js: UasZones. From the theme: esc. Leaflet: L.
window.LocationsMap = (() => {
  const state = LocationsState;

  const BOUNDARY_ZOOM = 13;  // from here on boundaries are shown, not markers
  const GROUP_SIZE_PX = 64;  // places in the same square of this size share a marker

  let map = null;  // stays null when Leaflet could not be loaded
  let shownBoundaries = null;
  let markers = null;
  let selectedId = null;  // the location just added: its boundary and name stay shown
  let isFitted = false;  // once per page: later the map stays where the person moved it
  const boundaryById = new Map();

  function start() {
    if (typeof L === 'undefined') {
      $('mapMsg').textContent = 'The map library (Leaflet) could not be loaded; the server needs internet access for '
        + 'the map and tiles in your browser.';
      return;
    }
    map = L.map('map').setView([52.0, 4.4], 8);
    L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {
      maxZoom: 19,
      attribution: '© OpenStreetMap contributors',
    }).addTo(map);
    shownBoundaries = L.layerGroup().addTo(map);
    markers = L.layerGroup().addTo(map);
    map.on('zoomend', render);
    UasZones.attach(map);
  }

  // ---- Boundaries

  function boundaryOf({id, name, shape}) {
    const boundary = shape.type === 'circle'
      ? L.circle(shape.center, {radius: shape.radius_m})
      : L.polygon(shape.points);
    boundary.bindTooltip(esc(name), {permanent: id === selectedId, direction: 'top'});
    boundary.on('click', event => state.openPlace(id, event.originalEvent));
    return boundary;
  }

  // getBounds() of a circle needs the circle to be on the map
  function boundsOf(boundary) {
    if (boundary instanceof L.Circle) return boundary.getLatLng().toBounds(2 * boundary.getRadius());
    return boundary.getBounds();
  }

  // The places were loaded (again); render() shows them
  function setPlaces() {
    const {places} = state.data;
    if (!places.some(place => place.id === selectedId)) selectedId = null;
    shownBoundaries.clearLayers();
    boundaryById.clear();
    for (const place of places) boundaryById.set(place.id, boundaryOf(place));
  }

  // The name of the selected location is always shown, the others on hover
  function keepNameShown(boundary, isPermanent) {
    const tooltip = boundary.getTooltip();
    if (tooltip.options.permanent === isPermanent) return;
    boundary.unbindTooltip().bindTooltip(tooltip.getContent(), {permanent: isPermanent, direction: 'top'});
  }

  function renderBoundaries(isAllShown) {
    for (const [id, boundary] of boundaryById) {
      const isSelected = id === selectedId;
      if (isAllShown || isSelected) shownBoundaries.addLayer(boundary);
      else shownBoundaries.removeLayer(boundary);
      keepNameShown(boundary, isSelected);
    }
  }

  // ---- Markers

  // Lists of {place, center} that are near each other at this zoom
  function groupsOfPlaces() {
    const groups = new Map();
    for (const place of state.data.places) {
      if (place.id === selectedId) continue;
      const center = boundsOf(boundaryById.get(place.id)).getCenter();
      const {x, y} = map.project(center);
      const square = `${Math.floor(x / GROUP_SIZE_PX)},${Math.floor(y / GROUP_SIZE_PX)}`;
      if (!groups.has(square)) groups.set(square, []);
      groups.get(square).push({place, center});
    }
    return [...groups.values()];
  }

  function addMarker(center, {text, title, tooltip, onClick}) {
    const icon = L.divIcon({className: 'place-marker', html: text, iconSize: [34, 34]});
    L.marker(center, {icon, title}).addTo(markers).bindTooltip(tooltip).on('click', onClick);
  }

  function addPlaceMarker({place, center}) {
    addMarker(center, {
      text: '',
      title: place.name,
      tooltip: esc(place.name),
      onClick: event => state.openPlace(place.id, event.originalEvent),
    });
  }

  function addGroupMarker(group) {
    const bounds = L.latLngBounds(group.map(({center}) => center));
    const zoomIn = () => map.fitBounds(bounds.pad(.3), {
      maxZoom: Math.min(BOUNDARY_ZOOM, map.getZoom() + 3),
      animate: false,
    });
    addMarker(bounds.getCenter(), {
      text: String(group.length),
      title: `${group.length} locations: click to zoom in`,
      tooltip: `${group.length} locations`,
      onClick: zoomIn,
    });
  }

  function render() {
    if (!map) return;
    const isAllShown = map.getZoom() >= BOUNDARY_ZOOM || LocationsDraw.isDrawing();
    renderBoundaries(isAllShown);
    markers.clearLayers();
    if (isAllShown) return;
    for (const group of groupsOfPlaces()) {
      if (group.length === 1) addPlaceMarker(group[0]);
      else addGroupMarker(group);
    }
  }

  // ---- Where the map looks

  // The most-flown places that together hold 90% of the flights, so a few far-away places do not zoom the map out to
  // the whole world
  function mostFlownPlaces() {
    const flown = state.data.places.filter(place => place.flights > 0).sort((a, b) => b.flights - a.flights);
    const total = flown.reduce((sum, place) => sum + place.flights, 0);
    let counted = 0;
    return flown.filter(place => {
      const isNeeded = counted < 0.9 * total;
      counted += place.flights;
      return isNeeded;
    });
  }

  // When the page opens: where most flying happens, or all places and dots when nothing was flown
  function fitOnce() {
    if (isFitted) return;
    const bounds = L.latLngBounds([]);
    for (const place of mostFlownPlaces()) bounds.extend(boundsOf(boundaryById.get(place.id)));
    if (!bounds.isValid()) {
      for (const boundary of boundaryById.values()) bounds.extend(boundsOf(boundary));
      for (const {lat, lon} of state.data.points) bounds.extend([lat, lon]);
    }
    if (!bounds.isValid()) return;
    map.fitBounds(bounds.pad(0.2), {maxZoom: 16});
    isFitted = true;
  }

  // The map already shows what it should: no fitOnce() later
  function keepView() {
    isFitted = true;
  }

  // Before setPlaces()
  function select(id) {
    selectedId = id;
    isFitted = true;
  }

  function zoomToSelected() {
    map.fitBounds(boundsOf(boundaryById.get(selectedId)).pad(.3), {maxZoom: 18, animate: false});
    render();
  }

  const openSelectedName = () => boundaryById.get(selectedId).openTooltip();

  return {
    get map() { return map; },
    fitOnce,
    keepView,
    openSelectedName,
    render,
    select,
    setPlaces,
    start,
    zoomToSelected,
  };
})();
