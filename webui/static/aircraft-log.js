// The Technical log tab of an aircraft: its entries, the open issues, and an entry's details under its row.
// From aircraft-log-entry.js: LogEntry. From theme.js: esc(), Times, fileLink(), viewState.
window.AircraftLog = (() => {
  const URL_PARAMS = {search: 'log_q', isOpenOnly: 'issues', entryId: 'entry', page: 'log_page', size: 'log_size'};
  const view = {search: '', isOpenOnly: false, entryId: null, page: 0, size: 20};
  let pane = null;
  let page = null;  // {id, flights(), changed()} of the aircraft page
  let log = null;  // the answer of the server

  const part = name => pane.querySelector(`[data-log-${name}]`);

  // ---- The table

  function shownEntries() {
    const words = view.search.toLowerCase();
    return log.entries.filter(entry => {
      if (view.isOpenOnly && !entry.is_open) return false;
      return `${entry.date} ${LogEntry.text(entry)} ${entry.by || ''}`.toLowerCase().includes(words);
    });
  }

  function issueCellHtml(entry) {
    if (entry.resolves_id) return `<span class="mute">Resolves ${esc(entry.resolves_date)}</span>`;
    return LogEntry.badgeHtml(entry);
  }

  const flightHtml = entry => entry.flight_id
    ? `<a href="/flight/${entry.flight_id}" title="${esc(Times.dateTime(entry.flight_utc))}">${
      esc(Times.date(entry.flight_utc))}</a>` : '';

  function rowHtml(entry) {
    const isExpanded = entry.id === view.entryId;
    const text = esc(LogEntry.text(entry));
    return `<tr data-entry="${entry.id}" tabindex="0" aria-expanded="${isExpanded}">
      <td>${esc(entry.date)}</td>
      <td title="${text}"${entry.automatic ? ' class="mute"' : ''}>${text}</td>
      <td class="log-flight">${flightHtml(entry)}</td>
      <td class="log-by" title="${esc(entry.by || '')}">${esc(entry.by || '')}</td>
      <td>${issueCellHtml(entry)}</td>
      <td class="log-files num">${entry.files.length || ''}</td>
    </tr>${isExpanded ? detailsHtml(entry) : ''}`;
  }

  // ---- The details of an entry

  const lineHtml = (label, html) => html ? `<span class="mute">${label}</span><span>${html}</span>` : '';

  const entryLink = (id, label) => `<a href="?tab=technical-log&amp;entry=${id}" data-show-entry="${id}">${label}</a>`;

  function fileHtml(file) {
    const {filename, view: viewUrl, download} = file;
    return fileLink({name: esc(filename), filename, view: viewUrl, download, viewable: Boolean(viewUrl)});
  }

  function resolutionHtml(entry) {
    const issue = `${esc(entry.resolves_date)}: ${esc(entry.resolves_text)}`;
    if (entry.resolves_id) return entryLink(entry.resolves_id, issue);
    return entry.resolved_by ? entryLink(entry.resolved_by, `entry of ${esc(entry.resolved_on)}`) : '';
  }

  function buttonsHtml(entry) {
    const resolve = entry.is_open && log.can_add
      ? '<button type="button" class="primary" data-resolve>Resolve</button>' : '';
    const edit = entry.can_edit && !entry.automatic
      ? '<button type="button" class="sec" data-edit>Edit entry</button>' : '';
    return resolve || edit ? `<div class="row">${resolve} ${edit}</div>` : '';
  }

  function detailsHtml(entry) {
    const added = `${esc(entry.by || '')} ${esc(Times.dateTime(entry.created_at))}`;
    const edited = entry.edited_at ? `${esc(entry.edited_by_name || '')} ${esc(Times.dateTime(entry.edited_at))}` : '';
    return `<tr class="log-details"><td colspan="6">
      ${entry.automatic ? '' : `<div class="log-text">${esc(entry.text)}</div>`}
      <div class="log-lines">
        ${lineHtml('Status', entry.status_to ? esc(LogEntry.statusText(entry)) : '')}
        ${lineHtml(entry.resolves_id ? 'Resolves' : 'Resolved by', resolutionHtml(entry))}
        ${lineHtml('Files', entry.files.map(fileHtml).join(' · '))}
        ${lineHtml('Flight', flightHtml(entry))}
        ${lineHtml('Added', added)}
        ${lineHtml('Edited', edited)}
      </div>
      ${buttonsHtml(entry)}</td></tr>`;
  }

  // ---- Drawing

  const PANE = `<div class="bar" style="margin-bottom:8px"><h2 style="margin:0">Technical log</h2>
      <span class="mute" data-log-count></span>
      <input type="search" placeholder="Search" aria-label="Search the technical log" data-log-search>
      <label data-log-open-box><input type="checkbox" data-log-open> Open issues only</label>
      <button type="button" class="primary" data-log-add style="margin-left:auto">Add entry</button></div>
    <table class="aircraft-table log-table">
      <colgroup><col style="width:100px"><col><col class="log-flight" style="width:100px">
        <col class="log-by" style="width:150px"><col style="width:148px"><col class="log-files" style="width:48px">
      </colgroup>
      <thead><tr><th>Date</th><th>Entry</th><th class="log-flight">Flight</th><th class="log-by">By</th><th>Issue</th>
        <th class="log-files num" title="Files">📎</th></tr></thead>
      <tbody data-log-rows></tbody></table>
    <div data-log-pager></div>`;

  function render() {
    if (!log) return;
    const shown = shownEntries();
    const total = log.entries.length;
    // the entry of a link may be on a later page
    view.page = Math.min(view.page, Math.max(0, Math.ceil(shown.length / view.size) - 1));
    const start = view.page * view.size;
    part('count').textContent = shown.length === total ? String(total) : `${shown.length} of ${total}`;
    part('open').checked = view.isOpenOnly;
    part('open-box').hidden = !log.entries.some(entry => entry.is_issue);
    part('add').hidden = !log.can_add;
    if (document.activeElement !== part('search')) part('search').value = view.search;
    part('rows').innerHTML = shown.slice(start, start + view.size).map(rowHtml).join('')
      || `<tr><td colspan="6" class="mute">${total ? 'Nothing matches the filter.' : 'No entries yet.'}</td></tr>`;
    window.viewState.rowsPager(part('pager'), view.page, view.size, shown.length,
      number => change({page: number}, true), size => change({size, page: 0}, true));
  }

  function change(values, isStep = false) {
    Object.assign(view, values);
    window.viewState.save(isStep);
    render();
  }

  function showEntry(id) {
    Object.assign(view, {search: '', isOpenOnly: false, entryId: id});
    view.page = pageOf(id);
    window.viewState.save(true);
    render();
    part('rows').querySelector(`[data-entry="${id}"]`)?.scrollIntoView({block: 'nearest'});
  }

  const pageOf = id => Math.max(0, Math.floor(shownEntries().findIndex(entry => entry.id === id) / view.size));

  // ---- Events

  function openDialog(options) {
    const issues = log.entries.filter(entry => entry.is_open);
    const flights = page.flights().filter(flight => flight.flight_id && flight.takeoff_utc);
    LogEntry.open({aircraftId: page.id, issues, flights, canEdit: log.can_edit, saved: page.changed, ...options});
  }

  function toggle(row) {
    const id = Number(row.dataset.entry);
    change({entryId: view.entryId === id ? null : id});
  }

  function onClick(event) {
    const entry = log.entries.find(candidate => candidate.id === view.entryId);
    const link = event.target.closest('[data-show-entry]');
    if (link) {
      event.preventDefault();
      showEntry(Number(link.dataset.showEntry));
    } else if (event.target.closest('[data-resolve]')) openDialog({resolves: entry});
    else if (event.target.closest('[data-edit]')) openDialog({entry});
    else if (!event.target.closest('a') && event.target.closest('[data-entry]')) {
      toggle(event.target.closest('[data-entry]'));
    }
  }

  function onKey(event) {
    if (event.key !== 'Enter' || !event.target.matches('[data-entry]')) return;
    const {entry} = event.target.dataset;
    toggle(event.target);
    part('rows').querySelector(`[data-entry="${entry}"]`)?.focus();
  }

  function setup(element, aircraftPage) {
    pane = element;
    page = aircraftPage;
    pane.innerHTML = PANE;
    part('search').oninput = event => change({search: event.target.value.trim(), page: 0});
    part('open').onchange = event => change({isOpenOnly: event.target.checked, page: 0}, true);
    part('add').onclick = () => openDialog({});
    part('rows').onclick = onClick;
    part('rows').onkeydown = onKey;
  }

  // ---- For the page

  async function load() {
    const isFirst = !log;
    log = await EditServer.read(`/api/drones/${page.id}/technical-log`);
    if (isFirst && view.entryId) view.page = pageOf(view.entryId);
    render();
  }

  // The label and count of the tab; nothing for who can only read an empty log
  function tab() {
    if (!log || !(log.entries.length || log.can_add)) return null;
    const kind = log.grounded ? 'err' : 'warn';
    const open = log.open_issues ? ` <span class="issue-tag ${kind}">${log.open_issues} open</span>` : '';
    return ['Technical log' + open];
  }

  function readUrl(params) {
    view.search = params.get(URL_PARAMS.search) || '';
    view.isOpenOnly = params.get(URL_PARAMS.isOpenOnly) === 'open';
    view.entryId = window.viewState.integer(params.get(URL_PARAMS.entryId), null);
    view.page = window.viewState.integer(params.get(URL_PARAMS.page), 1) - 1;
    view.size = window.viewState.rowSize(params.get(URL_PARAMS.size));
  }

  function writeUrl(params) {
    const {set} = window.viewState;
    set(params, URL_PARAMS.search, view.search);
    set(params, URL_PARAMS.isOpenOnly, view.isOpenOnly ? 'open' : '');
    set(params, URL_PARAMS.entryId, view.entryId || '');
    set(params, URL_PARAMS.page, view.page + 1, 1);
    set(params, URL_PARAMS.size, view.size, 20);
  }

  return {load, readUrl, render, setup, tab, writeUrl};
})();
