// The page of an item itself: loads the account and the item, draws the parts, and keeps tab, table pages and chart
// step in the URL and the history. Last of the detail-*.js files.
// From detail-state.js: DetailState, $. From the other detail-*.js files: the parts. From aircraft-tabs.js:
// AircraftTabs. From the theme: viewState.

(() => {
  const plainFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await plainFetch(...args);
    if (response.status === 401) location.href = '/login';  // the session has expired
    return response;
  };
})();

(() => {
  const state = DetailState;
  const {viewState} = window;

  // ---- Drawing

  function draw() {
    if (!state.data) return;
    const flights = state.shownFlights();
    // Without flights (in the flight filters) the chart, breakdowns and takeoff map would be empty: left out
    $('timeCard').hidden = !flights.length;
    $('breakdowns').hidden = !flights.length;
    document.querySelector('.mapCard').hidden = !flights.length && state.kind !== 'locations';
    DetailTotals.draw(flights);
    DetailChart.draw(flights);
    DetailBreakdowns.draw(flights);
    DetailTables.renderFlights(flights);
    DetailTables.renderLogs();
    DetailMap.draw(flights);
    DetailTabs.draw();
    viewState.ready();
  }

  // ---- Loading

  const errors = new Map();  // what could not be loaded: its text

  // '' when it is loaded after all
  function showError(source, text) {
    errors.set(source, text);
    $('err').textContent = [...errors.values()].filter(Boolean).join(' · ');
  }

  // The answer of the server; otherwise an error with the status, if there was an answer
  async function read(url) {
    const response = await fetch(url);
    if (response.ok) return response.json();
    const answer = await response.json().catch(() => ({}));
    throw Object.assign(new Error(answer.error || `server error ${response.status}`), {status: response.status});
  }

  async function loadAccount() {
    let hasProfiles = true;  // without the account: the server knows
    try {
      const {user, person_profile: isOn} = await read('/api/me');
      $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
      hasProfiles = !!isOn;
    } catch (error) {
      showError('account', `Could not load your account (reload the page): ${error.message}`);
    }
    DetailProfile.setAvailable(hasProfiles);
    if (state.data) DetailProfile.load();
  }

  // When it fails, the names from before stay
  async function loadList(name) {
    const answer = await read(`/api/${name}`).catch(() => ({}));
    if (answer[name]) state[name] = answer[name];
  }

  // The names of operators and authorisations, for the details of a location
  async function loadNames() {
    if (state.kind !== 'locations') return;
    await Promise.all([loadList('operators'), loadList('authorisations')]);
  }

  // The server answers 404 both for no such item and for no access
  function showMissing() {
    showError('item', '');
    $('page').hidden = true;
    $('missing').style.display = 'block';
    document.title = 'Not found';
  }

  // What is already on screen stays
  function showFailure({status, message}) {
    if (status === 404) {
      showMissing();
      return;
    }
    const what = state.data
      ? 'Could not load the page again, it may show old values (reload the page)'
      : 'Could not load this page (reload to try again)';
    showError('item', `${what}: ${message}`);
  }

  // The technical log, configuration and documents
  function addAircraftTabs() {
    AircraftTabs.setup({
      id: state.itemId,
      flights: () => state.data.flights,
      reload: loadItem,
      drawTabs: DetailTabs.draw,
    });
  }

  // Also after Edit <item> saved a change: the details, chips and map follow
  async function loadItem() {
    let data;
    try {
      [data] = await Promise.all([read(`/api/detail/${state.kind}/${state.itemId}`), loadNames()]);
    } catch (error) {
      showFailure(error);
      return;
    }
    const isFirst = !state.data;
    state.data = data;
    showError('item', '');
    $('page').hidden = false;
    DetailHeader.draw(loadItem);
    DetailInfo.draw();
    DetailProfile.load();
    if (isFirst) {
      DetailModuleCards.add();
      DetailPersonTabs.add(loadItem);
      if (state.kind === 'aircraft') addAircraftTabs();
    }
    draw();
  }

  loadAccount();
  loadItem();

  // ---- The URL and the history

  window.addEventListener('flightfilterschange', () => {
    state.pages.flights.page = 0;
    state.pages.logs.page = 0;
    state.saveUrl(true);
    draw();
  });

  $('step').onchange = () => {
    state.saveUrl(true);
    DetailChart.draw(state.shownFlights());
  };

  const DEFAULT_STEP = 'month';

  function restoreStep(step) {
    const options = [...$('step').options].map(option => option.value);
    $('step').value = options.includes(step) ? step : DEFAULT_STEP;
  }

  function restore(params, extra) {
    for (const [name, table] of Object.entries(state.pages)) {
      table.page = viewState.integer(params.get(`${name}_page`), 1) - 1;
      table.size = viewState.rowSize(params.get(`${name}_size`));
    }
    restoreStep(params.get('step'));
    const tab = params.get('tab') || '';
    state.tab = /^[a-z][a-z0-9_-]*$/.test(tab) ? tab : 'overview';
    state.openBreakdowns.clear();
    for (const title of extra.breakdowns || []) state.openBreakdowns.add(title);
    AircraftTabs.readUrl(params);
  }

  // The last value is the one that is left out of the URL
  function save(params) {
    for (const [name, table] of Object.entries(state.pages)) {
      viewState.set(params, `${name}_page`, table.page + 1, 1);
      viewState.set(params, `${name}_size`, table.size, 20);
    }
    viewState.set(params, 'step', $('step').value, DEFAULT_STEP);
    viewState.set(params, 'tab', state.tab, 'overview');
    if (state.kind === 'aircraft') AircraftTabs.writeUrl(params);
    return {breakdowns: [...state.openBreakdowns]};
  }

  function drawAll() {
    draw();
    AircraftTabs.render();
  }

  viewState.setup(restore, save, drawAll, {usesFilters: true});
})();
