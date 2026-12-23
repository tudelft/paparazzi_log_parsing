// The Locations page itself: loads the account and the places, draws the page and keeps its state in the URL.
// Last of the locations-*.js files.
// No Edit mode (UI rule): administrators get Add location, Manage ▾, Only unnamed dots and the Edit button of a row.
// From the other locations-*.js files: what they draw. From the theme: flightFilters, viewState.

(() => {
  const plainFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await plainFetch(...args);
    if (response.status === 401) location.href = '/login';  // the session has expired
    return response;
  };
})();

window.LocationsPage = (() => {
  const state = LocationsState;

  const ADMIN_PARTS = ['unnamedFilter', 'pointSummary', 'unnamedHelp', 'manageWrap'];
  const ADMIN_INTRO = 'Takeoffs and landings inside a place show its name in the logbook (the smallest matching '
    + 'shape wins). Add location draws a polygon, rectangle or circle on the map and names it. '
    + 'Click a location for its page. '
    + 'Edit (in its row, or on its page) changes its name, country, operator, category and indoors; ⋯ in that dialog '
    + 'changes its boundary (the location keeps its name and linked records) or deletes it. Manage ▾ → Import CSV adds '
    + 'circles from a CSV.';
  const NO_DRAWING = 'The drawing library (Leaflet.draw) could not be loaded, so no location can be added; reload the '
    + 'page to try again.';
  const USER_INTRO = 'Places where flights you have access to took off or landed.';

  // ---- Drawing

  function paintTools() {
    const isAdmin = state.isAdmin();
    const canDraw = isAdmin && LocationsDraw.isAvailable;
    for (const id of ADMIN_PARTS) $(id).hidden = !isAdmin;
    $('addPlaceBtn').hidden = !canDraw;
    $('intro').textContent = isAdmin ? ADMIN_INTRO : USER_INTRO;
    $('pointHint').textContent = canDraw ? 'Add location, then draw a boundary around the selected dot.' : '';
    if (isAdmin && LocationsMap.map && !canDraw) $('mapMsg').textContent = NO_DRAWING;
    if (isAdmin) return;
    $('unnamedOnly').checked = false;
    LocationsDraw.stop();
  }

  function render() {
    paintTools();
    LocationsList.render();
    LocationsMap.render();
    LocationsDots.render();  // last: on top of the boundaries
  }

  // ---- Loading

  let lastLoad = 0;  // only the answer of the last request counts
  let newId = null;  // the location just added, until it is among the loaded places

  // {answer}, or {error}: why there is none
  async function readPlaces() {
    const fallback = 'Could not load the places (reload the page to try again).';
    try {
      const response = await fetch(`/api/places?${window.flightFilters.params()}`);
      const answer = await response.json();
      return response.ok ? {answer} : {error: answer.error || fallback};
    } catch {  // no connection, or an answer that is not JSON
      return {error: fallback};
    }
  }

  async function load() {
    const thisLoad = ++lastLoad;
    const {answer, error} = await readPlaces();
    if (thisLoad !== lastLoad) return;
    state.showError('places', error || '');
    if (error) return;
    state.data = answer;
    state.isLoaded = true;
    if (LocationsMap.map) showOnMap();
    else render();  // without the map the list still works
  }

  function showOnMap() {
    const isNewLoaded = newId !== null && state.data.places.some(place => place.id === newId);
    if (isNewLoaded) LocationsMap.select(newId);
    LocationsMap.setPlaces();
    render();
    if (LocationsDots.isVisiting()) LocationsMap.keepView();
    else LocationsMap.fitOnce();
    if (isNewLoaded) showNew(newId);
    newId = null;
  }

  // The map zooms to it and the list turns to its page
  function showNew(id) {
    LocationsList.turnTo(id);
    LocationsMap.zoomToSelected();
    LocationsList.render();
    state.saveUrl();
    LocationsMap.openSelectedName();
  }

  function loadNew(id) {
    if (id) newId = id;
    return load();
  }

  async function loadAccount() {
    try {
      const response = await fetch('/api/me');
      const {user} = await response.json();
      $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
    } catch {
      state.showError('account', 'Could not load your account (reload the page).');
    }
  }

  // ---- The URL

  // Old links: ?place=<id> (the location once opened beside the list, also with &edit=1) open the location page
  function followOldLink() {
    const id = window.viewState.integer(new URLSearchParams(location.search).get('place'), null);
    if (id) location.replace(`/locations/${id}`);
  }

  function restore(params) {
    LocationsFilter.restore(params);
    LocationsList.restore(params);
    LocationsDots.restore(params);
  }

  function save(params) {
    LocationsFilter.save(params);
    LocationsList.save(params);
    LocationsDots.save(params);
  }

  function redraw() {
    LocationsList.render();
    LocationsDots.renderIfSwitched();
  }

  // ---- Start

  loadAccount();
  followOldLink();
  window.viewState.setup(restore, save, redraw, {usesFilters: true});
  LocationsMap.start();
  if (LocationsMap.map) LocationsDraw.attach(LocationsMap.map);
  window.addEventListener('flightfilterschange', () => load());
  load();

  return {load, loadNew};
})();
