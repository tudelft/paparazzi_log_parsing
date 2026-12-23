// The list: loads a page of logs and draws it. It is loaded again and again (see logs-page.js), so the same rows are
// left alone and an opened log keeps its details while they load: the page does not flicker.
// From logs-state.js: LogsState, $. From logs-rows.js: LogsRows. From logs-detail.js: LogsDetail. From logs-status.js:
// LogsStatus. From the theme: api, viewState, fitColumns.
window.LogsList = (() => {
  const state = LogsState;
  let isLoading = false;
  let isOutOfDate = false;  // something changed while loading: load once more
  let drawnRows = '';  // what the table shows, to compare with

  function query() {
    const params = new URLSearchParams({
      limit: state.pageSize,
      offset: state.page * state.pageSize,
      status: $('logStatus').value,
    });
    const search = $('logSearch').value.trim();
    if (search) params.set('q', search);
    if (state.onlyLog) params.set('log', state.onlyLog);
    return '?' + params;
  }

  // ---- Around the table

  function paintPager(total) {
    const show = changes => {
      Object.assign(state, changes);
      state.saveUrl(true);
      refresh();
    };
    window.viewState.rowsPager($('uploadPages'), state.page, state.pageSize, total,
      page => show({page}), pageSize => show({pageSize, page: 0}));
  }

  function paintNotice(total) {
    if (state.onlyLog) {
      $('pageInfo').innerHTML = `Showing log ${state.onlyLog} only · <a href="/logs">Show all logs</a>`;
    } else $('pageInfo').textContent = total ? '' : 'No matching results.';
    if (state.startFailure) $('pageInfo').prepend(state.startFailure + ' ');
  }

  function showFailure(message) {
    $('pageInfo').textContent = message || 'Could not load logs';
    $('logs').innerHTML = '';
    drawnRows = '';
  }

  // ---- The rows

  const isOpenLog = row => !LogsRows.isReceipt(row) && state.openLogs.has(row.id);

  function drawRows(rows) {
    const columnCount = LogsRows.columnCount();
    const html = row => LogsRows.html(row) + (isOpenLog(row) ? LogsDetail.rowHtml(row.id, columnCount) : '');
    $('logs').innerHTML = rows.map(html).join('');
    window.fitColumns($('logs').closest('table'), LogsRows.WIDTHS);
  }

  const loadDetails = rows => Promise.all(rows.filter(isOpenLog).map(row => LogsDetail.load(row.id)));

  // False when other rows were asked for in the meantime
  async function showRows(rows, shownQuery) {
    const newRows = JSON.stringify([rows, [...state.openLogs], state.isAdmin()]);
    if (newRows === drawnRows) {
      const isMenuOpen = document.querySelector('#logs .menu-pop:not([hidden])');
      if (!isMenuOpen) await loadDetails(rows);
      return true;
    }
    drawnRows = newRows;
    drawRows(rows);
    await loadDetails(rows);
    const isCurrent = shownQuery === query();
    if (!isCurrent) isOutOfDate = true;
    return isCurrent;
  }

  // ---- Loading

  async function load() {
    const ownQuery = query();
    const [status, response] = await Promise.all([
      api('/api/status').catch(error => ({error: error.message})),
      fetch('/api/logs' + ownQuery),
    ]);
    const answer = await response.json();
    if (ownQuery !== query()) {
      isOutOfDate = true;
      return;
    }
    if (!response.ok) {
      showFailure(answer.error);
      return;
    }
    LogsStatus.paint(status);
    const lastPage = Math.max(0, Math.ceil(answer.total / state.pageSize) - 1);
    if (state.page > lastPage) {
      state.page = lastPage;
      isOutOfDate = true;
      return;
    }
    $('logCount').textContent = answer.total.toLocaleString();
    $('logHead').innerHTML = LogsRows.headHtml();
    paintNotice(answer.total);
    paintPager(answer.total);
    if (await showRows(answer.logs, ownQuery)) window.viewState.ready();
  }

  async function refresh() {
    if (isLoading) {
      isOutOfDate = true;
      return;
    }
    isLoading = true;
    try {
      await load();
    } catch (error) {
      $('pageInfo').textContent = `Could not load logs: ${error.message}`;  // the rows on screen stay
    } finally {
      isLoading = false;
      if (isOutOfDate) {
        isOutOfDate = false;
        refresh();
      }
    }
  }

  // ---- What is shown

  function toggle(id) {
    if (state.openLogs.has(id)) state.openLogs.delete(id);
    else state.openLogs.add(id);
    refresh();
  }

  function open(id) {
    state.openLogs.add(id);
    refresh();
  }

  // Only this log, opened
  function showOnly(id) {
    state.onlyLog = id;
    state.openLogs.add(id);
    state.startOver();
    refresh();
  }

  $('pageInfo').onclick = event => {
    if (!event.target.closest('a')) return;
    event.preventDefault();
    state.forgetOnlyLog();
    state.startOver();
    refresh();
  };

  return {open, refresh, showOnly, toggle};
})();
