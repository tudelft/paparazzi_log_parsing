// The fleet table: the same for everyone. A row opens the page of the aircraft; its Edit button opens Edit aircraft
// over the list and its ⋯ (administrators) the rare actions. No Edit mode, see the UI rule in TECHNICAL.md.
// From fleet-state.js: FleetState, $. From fleet-filter.js: FleetFilter. From fleet-columns.js: FleetColumns.
// From fleet-column-menu.js: FleetColumnMenu. From fleet-page.js: FleetPage. From edit-dialogs.js: EditDialogs.
// From the theme: esc, viewState, fitColumns.
window.FleetTable = (() => {
  const state = FleetState;
  const {COLUMNS, currentProject, flightCount} = FleetColumns;
  const NOTHING = '<span class="mute">—</span>';

  // Project managers and the manager of the aircraft change its details only
  const mayEdit = aircraft => state.isAdmin() || !!aircraft.can_edit;

  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const moreHtml = count => count > 0 ? ` <span class="mute">+${count}</span>` : '';

  // ---- The header

  function headerHtml(column) {
    const label = esc(column.label);
    if (!column.sort) return `<th data-col="${label}">${label}</th>`;
    const isSorted = state.sortKey === column.sort;
    const direction = state.isDescending ? 'descending' : 'ascending';
    const ariaSort = isSorted ? ` aria-sort="${direction}"` : '';
    const arrow = state.isDescending ? ' ▼' : ' ▲';
    return `<th data-col="${label}" class="${column.isNumber ? 'num' : ''}"${ariaSort}>
      <span data-sort="${column.sort}"
        title="Sort by ${label.toLowerCase()}">${label}${isSorted ? arrow : ''}</span></th>`;
  }

  const headHtml = () => `<tr>${COLUMNS.map(headerHtml).join('')}<th><span class="sr-only">Edit</span></th></tr>`;

  // ---- A row

  function periodText({project_name: name, start_date: start, end_date: end}) {
    const project = name || '?';
    if (!start) return end ? `${project} until ${end}` : `${project} (current)`;  // no From: from the start
    return end ? `${project} ${start}–${end}` : `${project} from ${start} (current)`;
  }

  // The open issues in the technical log of an aircraft: red when one grounds it
  function openIssuesHtml({id, open_issues: count, grounded: isGrounded}) {
    if (!count) return '';
    const title = `${plural(count, 'open issue')} in the technical log${isGrounded ? '; grounded' : ''}`;
    return ` <a class="issue-tag ${isGrounded ? 'err' : 'warn'}"
      href="/aircraft/${id}?tab=technical-log&amp;issues=open" title="${title}">⚠ ${count}</a>`;
  }

  // The dot is for phones, which have no Status column
  function nameHtml(aircraft) {
    const status = esc(aircraft.status);
    const name = esc(aircraft.name);
    const dot = status ? `<span class="status-dot st-${status}" title="${status}"></span>` : '';
    return `${dot}<a href="/aircraft/${aircraft.id}"
      title="Overview of ${name}: flights, people, places">${name}</a>${openIssuesHtml(aircraft)}`;
  }

  function statusHtml(aircraft) {
    const status = esc(aircraft.status);
    return status ? `<span class="badge st-${status}">${status}</span>` : '';
  }

  function projectCell(aircraft) {
    const periods = aircraft.projects || [];
    const project = currentProject(aircraft);
    const history = periods.map(periodText).join('\n') || project || 'No project';
    const more = moreHtml(periods.length - 1);
    return `<td data-col="Project" title="${esc(history)}">${esc(project) || NOTHING}${more}</td>`;
  }

  function flightsCell(aircraft) {
    const logs = plural(aircraft.log_count, 'uploaded log');
    const records = plural(aircraft.record_count || 0, 'paper record');
    const count = flightCount(aircraft) || '<span class="mute">0</span>';
    return `<td data-col="Flights" class="num" title="${logs} · ${records}">${count}</td>`;
  }

  function aliasesCell(aircraft) {
    const aliases = aircraft.aliases || [];
    const first = aliases.length ? `<span class="chip">${esc(aliases[0])}</span>` : '';
    return `<td data-col="Aliases" title="${esc(aliases.join(', '))}">${first}${moreHtml(aliases.length - 1)}</td>`;
  }

  function rowHtml(aircraft) {
    const serial = esc(aircraft.unique_id);
    const manager = esc(aircraft.manager);
    const comments = esc(aircraft.comments);
    return `<tr data-id="${aircraft.id}" title="Open the aircraft page of ${esc(aircraft.name)}">
      <td data-col="Serial" class="serial" title="${serial}">${serial}</td>
      <td data-col="Aircraft">${nameHtml(aircraft)}</td>
      <td data-col="Status">${statusHtml(aircraft)}</td>
      <td data-col="Manager" title="${manager}">${manager}</td>
      ${projectCell(aircraft)}
      <td data-col="Comments" class="mute" title="${comments}">${comments}</td>
      ${flightsCell(aircraft)}
      ${aliasesCell(aircraft)}
      ${EditDialogs.rowButton(mayEdit(aircraft), `Edit aircraft ${aircraft.name}`, state.isAdmin())}</tr>`;
  }

  function emptyHtml() {
    const noAircraft = state.isAdmin() ? 'No aircraft yet.' : 'No aircraft on your projects yet.';
    const text = state.data.drones.length ? 'Nothing matches the filter.' : noAircraft;
    return `<tr><td colspan="${COLUMNS.length + 1}" class="mute">${text}</td></tr>`;
  }

  // ---- The table

  // With every aircraft shown the tab has the count already; "x of y" stays
  function paintCount(shownCount) {
    const total = state.data.drones.length;
    const isAll = shownCount === total;
    $('fleetCount').textContent = isAll ? String(total) : `${shownCount} of ${total}`;
    $('fleetCount').classList.toggle('tab-title', isAll);
  }

  function paintPager(total) {
    const lastPage = Math.max(0, Math.ceil(total / state.pageSize) - 1);
    state.page = Math.min(state.page, lastPage);
    const showPage = page => {
      state.page = page;
      state.saveUrl(true);
      render();
    };
    const showRows = pageSize => {
      Object.assign(state, {pageSize, page: 0, unlinkedPage: 0});
      state.saveUrl(true);
      FleetPage.render();
    };
    window.viewState.rowsPager($('fleetPages'), state.page, state.pageSize, total, showPage, showRows);
  }

  // Puts the columns in the user's order and sizes them: the name kept readable; Comments, Aircraft and Project share
  // the room the others leave; Edit keeps its width
  function fit() {
    const table = $('drones').closest('table');
    const {columns} = FleetColumnMenu;
    columns.arrange(table);
    const indexOf = label => columns.inOrder().findIndex(column => column.key === label);
    window.fitColumns(table, {
      grow: {[indexOf('Aircraft')]: 1, [indexOf('Project')]: 1, [indexOf('Comments')]: 2},
      primary: [indexOf('Aircraft')],
      keep: [COLUMNS.length],
    });
  }

  function render() {
    const shown = FleetFilter.shownAircraft();
    paintCount(shown.length);
    $('droneHead').innerHTML = headHtml();
    paintPager(shown.length);
    const start = state.page * state.pageSize;
    const rows = FleetColumns.sorted(shown).slice(start, start + state.pageSize);
    $('drones').innerHTML = rows.map(rowHtml).join('') || emptyHtml();
    fit();
    window.viewState.ready();
  }

  // ---- Clicks

  $('droneHead').onclick = event => {
    const header = event.target.closest('[data-sort]');
    if (!header) return;
    FleetColumns.sortBy(header.dataset.sort);
    state.page = 0;
    state.saveUrl(true);
    FleetPage.render();
  };

  function openPage(id, event) {
    const url = `/aircraft/${id}`;
    if (event.metaKey || event.ctrlKey) open(url, '_blank');
    else location.href = url;
  }

  $('drones').onclick = event => {
    const row = event.target.closest('tr[data-id]');
    if (!row) return;
    const id = Number(row.dataset.id);
    const afterEdit = {saved: FleetPage.load, deleted: FleetPage.load};
    const moreButton = event.target.closest('[data-row-more]');
    if (moreButton) EditDialogs.more('aircraft', id, moreButton, afterEdit);
    else if (event.target.closest('[data-row-edit]')) EditDialogs.open('aircraft', id, afterEdit);
    else if (!event.target.closest('a, button, input, select')) openPage(id, event);
  };

  return {fit, render};
})();
