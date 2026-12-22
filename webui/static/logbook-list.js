// The list: which entries and logs without flights are shown, in which order and on which page, and the totals below.
// From logbook-state.js: LogbookState, $. From logbook-format.js: LogbookFormat. From the other logbook-*.js files:
// what a part of the page does with a new list, see render(). From the theme: viewState, flightFilters.
window.LogbookList = (() => {
  const state = LogbookState;
  const DAY_MS = 24 * 3600 * 1000;
  const OVERDUE_FROM_DAYS = 14;
  const OVERDUE_TO_DAYS = 30;

  const isByDay = () => $('combine').checked;

  // ---- What is shown

  // /?preflight_overdue=1 (Home, administrators): logged flights of 14 to 30 days ago without pre-flight inspection
  function isOverdue(flight) {
    const ageDays = (Date.now() - Date.parse(flight.takeoff_utc || '')) / DAY_MS;
    const hasNone = flight.source_type === 'telemetry' && flight.preflight == null;
    return hasNone && ageDays >= OVERDUE_FROM_DAYS && ageDays <= OVERDUE_TO_DAYS;
  }

  const shownFlights = search => state.flights.filter(flight => (!state.isOverdueOnly || isOverdue(flight))
    && window.flightFilters.includes(flight)
    && LogbookFilesFilter.matches(flight)
    && search.flight(flight));

  // Not among hidden records or with a files filter, nor in the lists of flights that need something (no pre-flight
  // inspection, a category to check)
  function shownLogs(search) {
    const filters = window.flightFilters;
    const isForFlights = state.isOverdueOnly || filters.state.category === 'check'
      || LogbookFilesFilter.value() || state.isHiddenOnly();
    if (!filters.state.nologs || isForFlights) return [];
    return state.flightlessLogs.filter(log =>
      filters.includesDate(log) && filters.includesTags(log) && search.log(log));
  }

  // ---- The rows: {flights} or {logs}, with one or, by day, several

  // By takeoff, else by the start of the log
  const timeOf = item => item.takeoff_utc || item.log_start_utc || '';
  const timeOfRow = row => timeOf(row.logs ? row.logs[0] : row.flights[0]);

  function flightRows(flights) {
    if (isByDay()) return LogbookDays.group(flights);
    const newestFirst = (a, b) => timeOf(b).localeCompare(timeOf(a)) || LogbookDays.byName(b, a);
    return [...flights].sort(newestFirst).map(flight => ({flights: [flight], id: flight.record_key}));
  }

  function logRows(logs) {
    if (isByDay()) return LogbookDays.groupLogs(logs);
    return logs.map(log => ({logs: [log], id: log.record_key}));
  }

  function rowsOf(flights, logs) {
    if (!logs.length) return flightRows(flights);
    return [...flightRows(flights), ...logRows(logs)].sort((a, b) => timeOfRow(b).localeCompare(timeOfRow(a)));
  }

  const rowHtml = row => row.logs ? LogbookLogRows.dayHtml(row) : LogbookRows.dayHtml(row);

  // The keys that ticking a row selects
  const keysOf = row => row.logs ? row.logs.map(log => log.record_key) : row.flights.flatMap(state.entryKeys);

  // ---- The pages and the totals

  function paintPager(rowCount) {
    const show = changes => {
      Object.assign(state, changes);
      state.saveUrl(true);
      render();
    };
    window.viewState.rowsPager($('logbookPages'), state.page, state.pageSize, rowCount,
      page => show({page}), pageSize => show({pageSize, page: 0}));
  }

  function paintTotals(flights, logs, rowCount) {
    const sum = valueOf => flights.reduce((total, flight) => total + valueOf(flight), 0);
    const flightCount = sum(flight => flight.flight_count || 1);
    const hasDistance = flights.some(flight => flight.distance_m != null);
    const distance = LogbookFormat.distance(sum(flight => flight.distance_m || 0));
    const totals = [
      `${flightCount} flights`,
      isByDay() && `${rowCount} rows`,
      LogbookFormat.duration(sum(flight => flight.duration_s || 0)),
      hasDistance ? `${distance} recorded distance` : 'No recorded distance',
      logs.length && `${state.counted(logs.length, 'log', 'logs')} without flights`,
    ];
    $('logbookCount').textContent = flightCount.toLocaleString();
    $('summary').textContent = totals.filter(Boolean).join(' · ');
  }

  // Draws the list again; gives the flights and paper records in it, of all pages
  function render() {
    const search = LogbookSearch.matcher();
    const flights = shownFlights(search);
    const logs = shownLogs(search);
    const rows = rowsOf(flights, logs);
    const {pageSize} = state;
    const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
    state.page = Math.min(state.page, lastPage);
    const visibleRows = rows.slice(state.page * pageSize, (state.page + 1) * pageSize);

    $('overdueNotice').hidden = !state.isOverdueOnly;
    paintPager(rows.length);
    $('rows').innerHTML = visibleRows.map(rowHtml).join('');
    LogbookColumns.arrange();
    LogbookSelection.paintSelectAll(state.unique(visibleRows.flatMap(keysOf)));
    LogbookSelection.paintBar();
    paintTotals(flights, logs, rows.length);
    LogbookDetail.shortenComments();
    LogbookMiniMap.drawAll();
    LogbookRowFiles.showAll();
    window.viewState.ready();
    return flights;
  }

  // ---- Clicks

  function toggleOpen(open, id) {
    if (open.has(id)) open.delete(id);
    else open.add(id);
    render();
  }

  $('rows').onclick = event => {
    if (event.target.closest('a, button, select, input, textarea')) return;
    const day = event.target.closest('tr.group');
    const entry = event.target.closest('tr.flight');
    if (day) toggleOpen(state.openDays, day.dataset.gid);
    else if (entry) toggleOpen(state.openEntries, entry.dataset.id);
  };

  function renderFirstPage() {
    state.page = 0;
    state.saveUrl(true);
    render();
  }

  $('combine').onchange = renderFirstPage;
  $('overdueOff').onclick = () => {
    state.isOverdueOnly = false;
    renderFirstPage();
  };

  return {render};
})();
