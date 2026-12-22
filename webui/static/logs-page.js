// The Logs page itself: loads the account and the list, keeps the list up to date, and keeps page, filters and what is
// open in the URL and the history. Last of the logs-*.js files.
// From logs-state.js: LogsState, $. From logs-list.js: LogsList. From logs-menus.js: LogsMenus. From logs-status.js:
// LogsStatus. From the theme: api, viewState.

(() => {
  const plainFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await plainFetch(...args);
    if (response.status === 401) location.href = '/login';  // the session has expired
    return response;
  };
})();

(() => {
  const state = LogsState;
  const {viewState} = window;

  // ---- The start

  async function loadAccount() {
    const {user} = await api('/api/me');
    state.me = user;
    LogsMenus.update();
    $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
    state.projects = await api('/api/projects');
  }

  async function start() {
    try {
      await loadAccount();
    } catch (error) {
      state.startFailure = `Could not load your account and projects (reload the page): ${error.message}`;
    }
    LogsList.refresh();
  }

  start();

  // ---- Search and status

  const SEARCH_DELAY_MS = 250;
  let searchTimer = null;

  $('logSearch').oninput = () => {
    clearTimeout(searchTimer);
    state.forgetOnlyLog();
    state.page = 0;
    state.saveUrl(false);
    searchTimer = setTimeout(LogsList.refresh, SEARCH_DELAY_MS);
  };

  function onStatusChange() {
    state.startOver();
    LogsList.refresh();
  }

  function filterStatus(status) {
    $('logStatus').value = status;
    onStatusChange();
  }

  $('logStatus').onchange = onStatusChange;
  $('outdatedBadge').onclick = () => filterStatus('outdated');
  $('unknownBadge').onclick = () => filterStatus('date_unknown');

  // ---- Up to date: uploads and parsing change the list

  const CHECK_EVERY_MS = 3000;  // while logs are being read
  const IDLE_CHECK_EVERY_MS = 30000;
  let lastCheck = Date.now();

  const isInUse = () => document.hidden || document.querySelector('.detail:hover, dialog[open]');

  setInterval(() => {
    if (isInUse()) return;
    if (!LogsStatus.isBusy() && Date.now() - lastCheck < IDLE_CHECK_EVERY_MS) return;
    lastCheck = Date.now();
    LogsList.refresh();
  }, CHECK_EVERY_MS);

  window.addEventListener('logsuploaded', () => LogsList.refresh());  // from the header's Upload logs (upload.js)
  window.addEventListener('flightfilterschange', () => state.saveUrl(true));

  // ---- The URL and the history

  // The log of a link: /logs#log12
  const linkedLog = () => Number(location.hash.match(/^#log(\d+)$/)?.[1]) || null;

  function restoreStatus(status) {
    const options = [...$('logStatus').options].map(option => option.value);
    $('logStatus').value = options.includes(status) ? status : 'all';
  }

  function restore(params, extra) {
    state.pageSize = viewState.rowSize(params.get('size'));
    state.page = viewState.integer(params.get('page'), 1) - 1;
    $('logSearch').value = params.get('q') || '';
    restoreStatus(params.get('status'));
    state.onlyLog = viewState.integer(params.get('log'), linkedLog());
    state.openLogs.clear();
    for (const id of extra.expanded || []) state.openLogs.add(id);
    if (state.onlyLog) state.openLogs.add(state.onlyLog);
  }

  // The third value is the one that is left out of the URL
  function save(params) {
    viewState.set(params, 'page', state.page + 1, 1);
    viewState.set(params, 'size', state.pageSize, 20);
    viewState.set(params, 'q', $('logSearch').value);
    viewState.set(params, 'status', $('logStatus').value, 'all');
    viewState.set(params, 'log', state.onlyLog || '');
    return {expanded: [...state.openLogs]};
  }

  viewState.setup(restore, save, LogsList.refresh, {usesFilters: true});
})();
