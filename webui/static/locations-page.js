// Admin tools: Add location, Manage ▾, Only unnamed dots and the Edit button of each row.
function paintMode() {
  const admin = isAdmin();
  $('unnamedFilter').hidden = $('pointSummary').hidden = $('unnamedHelp').hidden = !admin;
  if (!admin) $('unnamedOnly').checked = false;
  renderPoints();
  $('intro').textContent = admin
    ? 'Takeoffs and landings inside a place show its name in the logbook (the smallest matching shape wins). Add location draws a polygon, rectangle or circle on the map and names it. Click a location for its page. Edit (in its row, or on its page) changes its name, country, operator, category and indoors; ⋯ in that dialog changes its boundary (the location keeps its name and linked records) or deletes it. Manage ▾ → Import CSV adds circles from a CSV.'
    : 'Places where flights you have access to took off or landed.';
  if (!admin) stopAdd();
  $('addPlaceBtn').hidden = $('manageWrap').hidden = !admin;
  renderTable();
  renderNamedPlaces();
  $('pointHint').textContent = admin ? 'Add location, then draw a boundary around the selected dot.' : '';
}

async function loadPlaces() {
  filtersPending = false;
  const generation = ++placesGeneration;
  const r = await fetch('/api/places?' + window.flightFilters.params());
  if (generation !== placesGeneration) return;
  if (!r.ok) { $('err').textContent = (await r.json()).error || 'Could not load the places.'; return; }
  const data = await r.json();
  if (generation !== placesGeneration) return;
  placeData = data;
  $('err').textContent = '';
  if (!map) { paintMode(); return; }
  layers.clearLayers(); layerById.clear();
  if (pendingPlace != null && placeData.places.some(p => p.id === pendingPlace)) { selectedPlace = pendingPlace; fitted = true; }
  if (!placeData.places.some(p => p.id === selectedPlace)) selectedPlace = null;
  for (const p of placeData.places) {
    const layer = bindPlace(layerOf(p.shape), p);
    layer.placeId = p.id; layers.addLayer(layer); layerById.set(p.id, layer);
  }
  paintMode();
  renderPoints($('unnamedOnly').checked);
  if (!fitted && !$('unnamedOnly').checked) {
    // Where most flying happens: the most-flown places that together hold 90% of the flights (all places and dots
    // when there are no flights yet), so a few far-away places do not zoom the map out to the whole world.
    const b = L.latLngBounds([]);
    const flown = [...placeData.places].filter(p => p.flights > 0).sort((x, y) => y.flights - x.flights);
    const total = flown.reduce((n, p) => n + p.flights, 0);
    let sum = 0;
    for (const p of flown) { if (sum >= 0.9 * total) break; sum += p.flights; if (layerById.has(p.id)) b.extend(boundaryBounds(layerById.get(p.id))); }
    if (!b.isValid()) {
      layers.getLayers().forEach(layer => b.extend(boundaryBounds(layer)));
      pointMarkers.forEach(marker => b.extend(marker.getLatLng()));
    }
    if (b.isValid()) { map.fitBounds(b.pad(0.2), {maxZoom: 16}); fitted = true; }
  }
  if (pendingPlace != null) { const id = pendingPlace; pendingPlace = null; if (id === selectedPlace) zoomPlace(id); }
}
// A location just added: the map zooms to it and the list pages to it.
function zoomPlace(id) {
  const layer = layerById.get(id);
  selectedPlace = id;
  if (!layer || !map) { renderTable(); return; }  // without the map (library not loaded) the list still works
  const index = sortedPlaces().findIndex(p => p.id === id);
  if (index >= 0) placePage = Math.floor(index / placePageSize());
  map.fitBounds(boundaryBounds(layer).pad(.3), {maxZoom: 18, animate: false});
  renderNamedPlaces();
  renderTable();
  saveState();
  layer.openTooltip();
}
fetch('/api/me').then(r => r.json()).then(d => {
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
});
// Old links: ?place=<id> (the location once opened beside the list, also with &edit=1) open the location page.
{
  const place = window.viewState.integer(new URLSearchParams(location.search).get('place'), null);
  if (place) location.replace(`/locations/${place}`);
}
window.viewState.setup(p => {
  $('placeSearch').value = p.get('q') || '';
  pendingCountry = p.get('country') || '';
  $('placeCountry').value = pendingCountry;
  placePage = window.viewState.integer(p.get('page'), 1) - 1;
  const [sortKey, sortDir] = (p.get('sort') || 'name-asc').split('-');
  placeSort = PLACE_SORTS[sortKey] ? sortKey : 'name'; placeDesc = sortDir === 'desc';
}, p => {
  const set = window.viewState.set;
  set(p, 'q', $('placeSearch').value); set(p, 'country', $('placeCountry').value || pendingCountry);
  set(p, 'page', placePage + 1, 1);
  set(p, 'sort', `${placeSort}-${placeDesc ? 'desc' : 'asc'}`, 'name-asc');
}, () => renderTable(), {usesFilters: true});
let searchTimer = 0;  // the list redraws once typing pauses
$('placeSearch').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { placePage = 0; saveState(); renderTable(); }, 150); };
$('placeCountry').onchange = () => { placePage = 0; pendingCountry = ''; saveState(true); renderTable(); };
initMap();
window.addEventListener('flightfilterschange', () => loadPlaces().catch(e => { $('err').textContent = e.message; }));
$('unnamedOnly').onchange = () => renderPoints(true);
loadPlaces();
