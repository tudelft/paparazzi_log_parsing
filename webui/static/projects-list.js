// The table of projects: search, Active / Archived / All, order and pages. A row opens the project page
// (/projects/<id>), where Edit project is too.
// From projects-state.js: ProjectsState, $. From projects-columns.js: ProjectsColumns. From projects-page.js, once the
// page runs: ProjectsPage. From the theme: esc, fitColumns, viewState. From edit-dialogs.js: EditDialogs.
window.ProjectsList = (() => {
  const state = ProjectsState;

  const DEFAULT_ROWS = 20;
  const HIGHEST_FIRST = ['logs', 'members', 'last'];  // on the first click on their header

  let page = 0;  // from 0; from 1 in the URL
  let pageSize = DEFAULT_ROWS;
  let sortKey = 'name';  // of ProjectsColumns
  let isDescending = false;

  // ---- Which projects

  // Active (default), Archived or All
  function listedProjects() {
    const show = $('projectShow').value;
    if (show === 'all') return [...state.projects];
    return state.projects.filter(project => !!project.archived === (show === 'archived'));
  }

  function matchesSearch(project) {
    const searched = $('projectSearch').value.trim().toLocaleLowerCase();
    if (!searched) return true;
    return [project.name, project.description, ...ProjectsColumns.memberNames(project)]
      .some(text => text && text.toLocaleLowerCase().includes(searched));
  }

  // ---- Order

  function compareValues(a, b) {
    const direction = isDescending ? -1 : 1;
    if (typeof a === 'number') return direction * (a - b);
    if (a && b) return direction * a.localeCompare(b);
    return !a - !b;  // none after the others, in both directions
  }

  function sorted(projects) {
    const valueOf = ProjectsColumns.find(sortKey).sortValue;
    return [...projects].sort((a, b) => compareValues(valueOf(a), valueOf(b)) || a.name.localeCompare(b.name));
  }

  // A click on a header: the other way round, or by that column
  function sortBy(key) {
    isDescending = sortKey === key ? !isDescending : HIGHEST_FIRST.includes(key);
    sortKey = key;
    showPage(0);
  }

  // ---- Pages

  function showPage(newPage, isNewStep = true) {
    page = newPage;
    state.saveUrl(isNewStep);
    render();
  }

  function setPageSize(size) {
    pageSize = size;
    showPage(0);
  }

  // ---- HTML

  function headCellHtml({key, label, isNumber, sortValue}) {
    if (!sortValue) return `<th><span class="sr-only">${label}</span></th>`;
    const isSorted = sortKey === key;
    const order = isDescending ? 'descending' : 'ascending';
    const arrow = isDescending ? ' ▼' : ' ▲';
    return `<th class="${isNumber ? 'num' : ''}"${isSorted ? ` aria-sort="${order}"` : ''}>
      <span data-sort="${key}">${label}${isSorted ? arrow : ''}</span></th>`;
  }

  function rowHtml(project, columns) {
    return `<tr data-id="${project.id}" title="Open the project page of ${esc(project.name)}">
      ${columns.map(column => column.cellHtml(project)).join('')}
    </tr>`;
  }

  function emptyText(isListEmpty) {
    if (!isListEmpty) return 'No matching projects.';
    return $('projectShow').value === 'archived' ? 'No archived projects.' : 'No projects yet.';
  }

  // ---- Drawing

  // The choice is offered once a project is archived
  function paintShowChoice() {
    const select = $('projectShow');
    const archivedCount = state.projects.filter(project => project.archived).length;
    select.hidden = !archivedCount && !select.value;
    select.options[1].textContent = `Archived (${archivedCount})`;
  }

  function paintCount(shownCount, listedCount) {
    const isAll = shownCount === listedCount;
    $('projectCount').textContent = isAll ? String(listedCount) : `${shownCount} of ${listedCount}`;
    // the tab or Archived (n) has the total; "x of y" stays
    $('projectCount').classList.toggle('tab-title', isAll);
  }

  // Members as wide as its names, up to a limit; Description takes the rest and gives way first
  function fitWidths(columns) {
    const MEMBERS_MAX_PX = 520;
    const indexOf = key => columns.findIndex(column => column.key === key);
    const forColumn = (key, value) => indexOf(key) < 0 ? {} : {[indexOf(key)]: value};
    window.fitColumns($('projectTable'), {
      grow: forColumn('description', 1),
      caps: forColumn('members', MEMBERS_MAX_PX),
      primary: [indexOf('name')],
      keep: [indexOf('edit')],
    });
  }

  function render() {
    if (!state.hasProjects) return;
    const listed = listedProjects();
    const found = sorted(listed.filter(matchesSearch));
    const columns = ProjectsColumns.shown();
    const lastPage = Math.max(0, Math.ceil(found.length / pageSize) - 1);
    page = Math.min(page, lastPage);
    paintShowChoice();
    paintCount(found.length, listed.length);
    $('projectHead').innerHTML = `<tr>${columns.map(headCellHtml).join('')}</tr>`;
    $('projectRows').innerHTML = found.slice(page * pageSize, (page + 1) * pageSize)
      .map(project => rowHtml(project, columns))
      .join('') || `<tr><td colspan="${columns.length}" class="mute">${emptyText(!listed.length)}</td></tr>`;
    window.viewState.rowsPager($('projectPages'), page, pageSize, found.length,
      newPage => showPage(newPage), setPageSize);
    fitWidths(columns);
    window.viewState.ready();
  }

  // ---- Clicks

  const MIDDLE_BUTTON = 1;
  const isMiddleClick = event => event.button === MIDDLE_BUTTON;

  // In a new tab with Cmd, Ctrl or the middle button
  function openProject(id, event) {
    const url = `/projects/${id}`;
    if (event.metaKey || event.ctrlKey || isMiddleClick(event)) open(url, '_blank');
    else location.href = url;
  }

  $('projectHead').onclick = event => {
    const header = event.target.closest('[data-sort]');
    if (header) sortBy(header.dataset.sort);
  };

  $('projectRows').onclick = event => {
    const row = event.target.closest('tr[data-id]');
    if (!row) return;
    const id = Number(row.dataset.id);
    const moreButton = event.target.closest('[data-row-more]');
    if (moreButton) EditDialogs.more('project', id, moreButton, {saved: ProjectsPage.load});
    else if (event.target.closest('[data-row-edit]')) ProjectsPage.editProject(id);
    else if (!event.target.closest('a, button, input')) openProject(id, event);
  };

  // The row of a middle click, unless it is on the name (the browser opens the link itself) or a button
  const middleClickedRow = event =>
    isMiddleClick(event) && !event.target.closest('a, button') ? event.target.closest('tr[data-id]') : null;

  $('projectRows').onmousedown = event => {
    if (middleClickedRow(event)) event.preventDefault();  // no automatic scrolling (Windows)
  };

  $('projectRows').onauxclick = event => {
    const row = middleClickedRow(event);
    if (row) openProject(Number(row.dataset.id), event);
  };

  $('projectSearch').oninput = () => showPage(0, false);
  $('projectShow').onchange = () => showPage(0);

  // ---- The URL

  function restore(params) {
    const show = params.get('show');
    $('projectSearch').value = params.get('q') || '';
    $('projectShow').value = ['archived', 'all'].includes(show) ? show : '';
    const [key, direction] = (params.get('sort') || 'name-asc').split('-');
    sortKey = ProjectsColumns.find(key)?.sortValue ? key : 'name';
    isDescending = direction === 'desc';
    page = window.viewState.integer(params.get('page'), 1) - 1;
    pageSize = window.viewState.rowSize(params.get('size'));
  }

  function save(params) {
    const {set} = window.viewState;
    set(params, 'q', $('projectSearch').value.trim());
    set(params, 'show', $('projectShow').value);
    set(params, 'sort', `${sortKey}-${isDescending ? 'desc' : 'asc'}`, 'name-asc');
    set(params, 'page', page + 1, 1);
    set(params, 'size', pageSize, DEFAULT_ROWS);
  }

  return {render, restore, save};
})();
