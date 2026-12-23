// The Logbook itself: loads the account and the entries, and keeps page, filters and what is open in the URL and the
// history. Last of the logbook-*.js files.
// From the theme: viewState, flightFilters. Also Preflight (preflight.js), Incomplete
// (incomplete.js) and Unregistered (unregistered.js).

(() => {
  const plainFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await plainFetch(...args);
    if (response.status === 401) location.href = '/login';
    return response;
  };
})();

window.LogbookPage = (() => {
  const state = LogbookState;
  const {viewState} = window;
  const LOGBOOK_URL = '/api/logbook?compact=1';

  // The entries are the largest answer: asked for at once, next to the account; the first load() uses it
  let earlyAnswer = fetch(LOGBOOK_URL);
  earlyAnswer.catch(() => {});
  let loadCount = 0;  // an answer to an earlier load() is not shown

  // ---- Loading

  function fetchEntries() {
    const early = earlyAnswer;
    earlyAnswer = null;
    if (state.isHiddenOnly()) return fetch(LOGBOOK_URL + '&hidden=1');
    if (LogbookMissing.value()) return fetch(LOGBOOK_URL + '&unlinked=1');
    return early || fetch(LOGBOOK_URL);
  }

  function untickMissing() {
    const keys = [...state.flights.flatMap(state.entryKeys), ...state.flightlessLogs.map(log => log.record_key)];
    const available = new Set(keys);
    for (const key of state.selected) {
      if (!available.has(key)) state.selected.delete(key);
    }
  }

  async function load() {
    const ownLoad = ++loadCount;
    LogbookMiniMap.forgetPaths();
    try {
      LogbookFilesFilter.load();
      const logsLoaded = LogbookLogs.load();
      await LogbookMissing.load();
      const response = await fetchEntries();
      const answer = await response.json();
      await logsLoaded;
      if (ownLoad !== loadCount) return;
      if (!response.ok) throw new Error(answer.error || 'Could not load the logbook');
      state.flights = answer;
      LogbookSearch.forget();
      untickMissing();
      LogbookMenus.update();
      LogbookList.render();
    } catch (error) {
      if (ownLoad === loadCount) state.showMessage(error.message);
    }
  }

  // ---- The start

  const showIncompleteNotice = () => window.Incomplete.notice($('incompleteNotice'));
  const showPreflightNotice = () => window.Preflight.notice($('preflightNotice'));

  const showUnregisteredNotice = () => window.Unregistered.notice($('unregisteredNotice'));

  // Links in emails and on Home: /?preflight=<flight> or all, /?incomplete=all, /?unregistered=<flight>, all or overdue
  function openPreflight(wanted) {
    if (wanted) window.Preflight.open(wanted === 'all' ? {all: true} : {flight: Number(wanted) || -1});
  }

  async function start() {
    const query = new URLSearchParams(location.search);  // read before the filters rewrite the address
    const getJson = async url => (await fetch(url)).json();
    const {user} = await getJson('/api/me');
    state.me = user;
    $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
    [state.projects, state.people] = await Promise.all([getJson('/api/projects'), getJson('/api/people')]);
    LogbookChange.fillMenus();
    LogbookMenus.update();
    load();
    LogbookParsing.check();
    showPreflightNotice();
    openPreflight(query.get('preflight'));
    showIncompleteNotice();
    if (query.has('incomplete')) window.Incomplete.open({all: true});
    showUnregisteredNotice();
    if (query.has('unregistered')) window.Unregistered.open(query.get('unregistered'));
  }

  start();

  // ---- Changes elsewhere on the page

  // A date set in that dialog can bring a flight under the pre-flight reminder too
  window.addEventListener('flightscompleted', () => {
    showIncompleteNotice();
    showPreflightNotice();
    showUnregisteredNotice();
    load();
  });
  window.addEventListener('aircraftregistered', () => {
    showUnregisteredNotice();
    load();
  });
  window.addEventListener('preflightconfirmed', () => {
    showPreflightNotice();
    load();
  });
  window.addEventListener('flightfilterschange', async () => {
    state.startOver();
    await LogbookLogs.loadWhenShown();
    LogbookList.render();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    state.selected.clear();
    LogbookList.render();
  });

  // ---- The URL and the history

  function replaceAll(set, values) {
    set.clear();
    (values || []).forEach(value => set.add(value));
  }

  function restore(params, extra) {
    state.page = viewState.integer(params.get('page'), 1) - 1;
    state.pageSize = viewState.rowSize(params.get('size'));
    $('q').value = params.get('q') || '';
    $('combine').checked = params.get('group') !== 'none';
    $('hiddenRecords').checked = params.get('hidden') === '1';
    LogbookFilesFilter.restore(params.get('files') || '');
    LogbookMissing.restore(params.get('missing') || '');
    state.selected.clear();
    replaceAll(state.openEntries, extra.open);
    replaceAll(state.openDays, extra.groups);
  }

  // The third value is the one that is left out of the URL
  function save(params) {
    viewState.set(params, 'page', state.page + 1, 1);
    viewState.set(params, 'size', state.pageSize, 20);
    viewState.set(params, 'q', $('q').value);
    viewState.set(params, 'group', $('combine').checked ? 'day' : 'none', 'day');
    viewState.set(params, 'hidden', state.isHiddenOnly() ? '1' : '');
    viewState.set(params, 'files', LogbookFilesFilter.urlValue());
    viewState.set(params, 'missing', LogbookMissing.value());
    return {open: [...state.openEntries], groups: [...state.openDays]};
  }

  viewState.setup(restore, save, load, {usesFilters: true});

  return {load};
})();
