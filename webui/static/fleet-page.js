// The Aircraft page itself: loads the account and the fleet, draws the page, and keeps search, filters, order and tab
// in the URL. Last of the fleet-*.js files.
// The server checks every change; what is hidden here (see each file) only keeps the page simple.
// From the other fleet-*.js files: what they draw. From the theme: viewState.

(() => {
  const plainFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await plainFetch(...args);
    if (response.status === 401) location.href = '/login';  // the session has expired
    return response;
  };
})();

window.FleetPage = (() => {
  const state = FleetState;
  const {viewState} = window;

  const ADMIN_HELP = 'Each aircraft has a unique serial (TUDxxxxx) that stays with it if you rename it. Click a row to '
    + 'open the aircraft page. Edit (in the row, or on the aircraft page) changes its details, aliases and project '
    + 'history; ⋯ in that dialog has the rare actions. Manage ▾ → Import CSV adds the fleet from the organisation CSV; '
    + 'the Project column becomes the current period on that aircraft (from Date Bought, no end date). Add more '
    + 'periods only for airframes that moved project. Removing an aircraft keeps the logs.';
  const USER_HELP = 'Aircraft on a project you belong to, and the ones you are the responsible person of (My '
    + 'aircraft). Click a row to open the aircraft page; Edit is in the rows of the aircraft whose details '
    + 'you may change. Each aircraft has a unique serial (TUDxxxxx). Names in the logs that differ from '
    + 'the nice name are aliases.';

  // ---- Drawing

  function render() {
    FleetFilter.paintMine();
    $('addSection').hidden = !state.isAdmin();
    $('manageWrap').hidden = !state.isAdmin();
    FleetRequests.render();
    FleetTabs.render();
    FleetUnlinked.render();
    FleetShared.render();
    FleetTable.render();
  }

  // ---- Loading

  let isListLoaded = false;

  // The answer of the server; otherwise an error with the reason
  async function read(url) {
    const response = await fetch(url);
    if (response.ok) return response.json();
    const answer = await response.json().catch(() => ({}));
    throw new Error(answer.error || `server error ${response.status}`);
  }

  // When it fails, what is already on screen stays
  async function load() {
    try {
      state.data = await read('/api/drones');
    } catch (error) {
      const what = isListLoaded
        ? 'Could not load the aircraft again, the list may show old values (reload the page)'
        : 'Could not load the aircraft (reload to try again)';
      state.showError('list', `${what}: ${error.message}`);
      return;
    }
    isListLoaded = true;
    state.showError('list', '');
    FleetAddDialog.fillProjects();
    render();
  }

  // Without the account the aircraft are still shown, without what only administrators may do
  async function loadAccount() {
    try {
      const {user} = await read('/api/me');
      state.me = user;
      $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
      $('fleetHint').textContent = user.is_admin ? ADMIN_HELP : USER_HELP;
    } catch (error) {
      state.showError('account', `Could not load your account (reload the page): ${error.message}`);
    }
  }

  async function start() {
    await loadAccount();
    FleetPeople.load();
    load();
  }

  // ---- Search and filters

  const SEARCH_DELAY_MS = 150;
  let searchTimer = 0;

  // Once typing pauses; a search draws only its own table
  function afterTyping(run) {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(run, SEARCH_DELAY_MS);
  }

  $('q').oninput = () => afterTyping(() => {
    state.page = 0;
    state.saveUrl();
    FleetTable.render();
  });

  $('unlinkedQ').oninput = () => afterTyping(() => {
    state.unlinkedPage = 0;
    state.saveUrl();
    FleetUnlinked.render();
  });

  for (const id of ['statusFilter', 'mineOnly', 'showDiscarded', 'onlyWithLogs']) {
    $(id).onchange = () => {
      state.page = 0;
      state.saveUrl(true);
      render();
    };
  }

  // ---- The URL

  const TICK_BOXES = {mine: 'mineOnly', discarded: 'showDiscarded', with_logs: 'onlyWithLogs'};  // parameter -> id

  // Old links: ?open=<id> (the aircraft once opened beside the list, also with &edit=1) open the aircraft page
  function followOldLink() {
    const id = viewState.integer(new URLSearchParams(location.search).get('open'), null);
    if (id) location.replace(`/aircraft/${id}`);
  }

  function restoreStatus(status) {
    const statuses = [...$('statusFilter').options].map(option => option.value);
    $('statusFilter').value = statuses.includes(status) ? status : '';
  }

  function restore(params) {
    $('q').value = params.get('q') || '';
    restoreStatus(params.get('status'));
    for (const [param, id] of Object.entries(TICK_BOXES)) $(id).checked = params.get(param) === '1';
    FleetColumns.restore(params.get('sort'));
    state.page = viewState.integer(params.get('page'), 1) - 1;
    state.pageSize = viewState.rowSize(params.get('size'));
    FleetTabs.restore(params.get('tab'));
    $('unlinkedQ').value = params.get('uq') || '';
    state.unlinkedPage = viewState.integer(params.get('upage'), 1) - 1;
    state.openSharedName = params.get('sname') || '';
  }

  // The last value is the one that is left out of the URL
  function save(params) {
    viewState.set(params, 'q', $('q').value);
    viewState.set(params, 'status', $('statusFilter').value);
    for (const [param, id] of Object.entries(TICK_BOXES)) viewState.set(params, param, $(id).checked ? '1' : '');
    viewState.set(params, 'sort', FleetColumns.urlValue(), 'serial-desc');
    viewState.set(params, 'page', state.page + 1, 1);
    viewState.set(params, 'size', state.pageSize, 20);
    viewState.set(params, 'tab', state.tab, 'fleet');
    viewState.set(params, 'uq', $('unlinkedQ').value);
    viewState.set(params, 'upage', state.unlinkedPage + 1, 1);
    viewState.set(params, 'sname', state.tab === 'shared' ? state.openSharedName : '');
  }

  followOldLink();
  viewState.setup(restore, save, render);
  start();

  return {load, render};
})();
