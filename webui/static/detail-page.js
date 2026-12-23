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

  async function loadAccount() {
    const response = await fetch('/api/me');
    const answer = await response.json();
    state.me = answer.user;
    $('who').textContent = state.me.display_name + (state.me.is_admin ? ' (admin)' : '');
    DetailProfile.setAvailable(!!answer.person_profile);
    if (state.data) DetailProfile.load();
  }

  async function loadList(name) {
    const response = await fetch(`/api/${name}`);
    const answer = response.ok ? await response.json() : {};
    state[name] = answer[name] || [];
  }

  // The names of operators and authorisations, for the details of a location
  async function loadNames() {
    if (state.kind !== 'locations') return;
    await Promise.all([loadList('operators'), loadList('authorisations')]).catch(() => {});
  }

  function showMissing() {
    $('page').hidden = true;
    $('missing').style.display = 'block';
    document.title = 'Not found';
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
    const response = await fetch(`/api/detail/${state.kind}/${state.itemId}`);
    if (!response.ok) {
      showMissing();
      return;
    }
    const isFirst = !state.data;
    state.data = await response.json();
    await namesLoaded;
    $('page').hidden = false;
    DetailHeader.draw(loadItem);
    DetailInfo.draw();
    if (isFirst) {
      DetailModuleCards.add();
      DetailProfile.load();
      DetailPersonTabs.add(loadItem);
      if (state.kind === 'aircraft') addAircraftTabs();
    }
    draw();
  }

  loadAccount();
  const namesLoaded = loadNames();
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
