// The search, filters, sorting and page of the People table: in the URL, and the Filters menu.
// From people-state.js: PeopleState, $. From people-page.js: PeoplePage. From people-table.js: PeopleTable.
// From people-columns.js: PeopleColumns. From people-dialog.js: PeopleDialog. From people-list.js: PeopleList.
// From people-profiles.js: PeopleProfiles. From the theme: esc, viewState, typeOptions.
window.PeopleFilters = (() => {
  const state = PeopleState;
  const DEFAULT_SIZE = 20;  // rows per page
  const SEARCH_PAUSE_MS = 150;  // the search redraws once typing pauses
  const STATUSES = ['missing', 'soon', 'ended'];
  const NO_CHOICES = {role: '', dept: '', status: '', qual: '', access: ''};
  const HINT = 'Role, department, profile status, sign-in, qualification, external people and only people with flights';

  // The sign-in filter (administrators)
  const ACCESS = {
    admin: {label: 'Administrators', test: user => !!user.is_admin},
    sso: {label: 'TU Delft SSO', test: user => !user.is_external && PeopleList.usesSso(user)},
    local: {label: 'Local password', test: user => !user.is_external && PeopleList.hasLocalPassword(user)},
    never: {label: 'Never signed in', test: user => !user.is_external && !user.last_login},
    disabled: {label: 'Account disabled', test: user => !user.is_external && !user.is_active},
  };

  const filters = {
    choices: {...NO_CHOICES},
    sort: 'name',  // a column's key
    isDescending: false,
    page: 0,
    size: DEFAULT_SIZE,
  };
  let searchTimer = null;

  const isExternalShown = () => $('showExternal').checked;
  const isOnlyWithFlights = () => $('onlyWithFlights').checked;

  // ---- The URL

  function readUrl(params) {
    PeopleDialog.readUrl(params);
    const text = name => params.get(name) || '';
    $('directorySearch').value = text('search');
    $('showExternal').checked = text('external') === '1';
    $('onlyWithFlights').checked = text('flown') === '1';
    filters.choices = {
      role: text('role'),
      dept: text('dept'),
      status: STATUSES.includes(text('status')) ? text('status') : '',
      qual: text('qual'),
      access: ACCESS[text('access')] ? text('access') : '',
    };
    $('dirStatus').value = filters.choices.status;
    const [column, direction] = (text('sort') || 'name-asc').split('-');
    filters.sort = PeopleColumns.canSortBy(column) ? column : 'name';
    filters.isDescending = direction === 'desc';
    filters.page = Math.max(0, (parseInt(text('pg'), 10) || 1) - 1);
    filters.size = window.viewState.rowSize(params.get('size'));
  }

  function saveUrl(isNewStep) {
    const {choices, sort, isDescending, page, size} = filters;
    const isDefaultSort = sort === 'name' && !isDescending;
    state.saveInUrl({
      search: $('directorySearch').value.trim(),
      external: isExternalShown() ? '1' : '',
      flown: isOnlyWithFlights() ? '1' : '',
      ...choices,
      sort: isDefaultSort ? '' : `${sort}-${isDescending ? 'desc' : 'asc'}`,
      pg: page ? page + 1 : '',
      size: size === DEFAULT_SIZE ? '' : size,
    }, isNewStep);
  }

  // ---- Changes

  // Back to the first page, for other rows
  function changed() {
    filters.page = 0;
    saveUrl(true);
    PeoplePage.render();
  }

  function choose(select) {
    filters.choices[select.dataset.filter] = select.value;
    changed();
  }

  function search() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      filters.page = 0;
      saveUrl(false);
      PeopleTable.render();
    }, SEARCH_PAUSE_MS);
  }

  function clear() {
    filters.choices = {...NO_CHOICES};
    $('showExternal').checked = false;
    $('onlyWithFlights').checked = false;
    changed();
  }

  // ---- The Filters menu

  function toggleMenu() {
    const isOpening = $('filterForm').hidden;
    $('filterForm').hidden = !isOpening;
    $('filterButton').setAttribute('aria-expanded', String(isOpening));
    if (isOpening) $('filterForm').querySelector('select:not([hidden]), input')?.focus();
  }

  function activeLabels() {
    const {access, qual, role, dept, status} = filters.choices;
    return [
      access && ACCESS[access].label,
      qual,
      role,
      dept,
      status && $('dirStatus').querySelector(`[value="${status}"]`)?.textContent,
      isExternalShown() && 'Show external',
      isOnlyWithFlights() && 'Only with flights',
    ].filter(Boolean);
  }

  function paintButton() {
    const labels = activeLabels();
    $('filterButton').textContent = labels.length ? `Filters · ${labels.length}` : 'Filters';
    $('filterButton').classList.toggle('active', !!labels.length);
    $('filterButton').title = labels.join(' · ') || HINT;
  }

  // The values of the people listed, with the chosen one
  function paintValues(select, allLabel, values, compare) {
    const chosen = filters.choices[select.dataset.filter];
    const names = [...new Set([...values, chosen].filter(Boolean))].sort(compare);
    select.innerHTML = `<option value="">${allLabel}</option>`
      + names.map(name => `<option>${esc(name)}</option>`).join('');
    select.value = chosen;
  }

  function paintAccess() {
    const options = Object.entries(ACCESS).map(([key, {label}]) => `<option value="${key}">${esc(label)}</option>`);
    $('dirAccess').innerHTML = '<option value="">Any sign-in</option>' + options.join('');
    $('dirAccess').value = filters.choices.access;
  }

  // The types people hold now, in the order and groups of Qualification types
  function paintQualifications() {
    const chosen = filters.choices.qual;
    const heldNow = state.people.users
      .flatMap(user => PeopleList.currentQualifications(user).map(held => held.category));
    const names = new Set([...heldNow, chosen].filter(Boolean));
    const known = state.types.filter(type => names.has(type.name));
    const unknown = [...names]
      .filter(name => !known.some(type => type.name === name))
      .map(name => ({name, grp: ''}));
    $('dirQual').innerHTML = '<option value="">Any qualification</option>'
      + window.typeOptions([...known, ...unknown], type => `<option>${esc(type.name)}</option>`);
    $('dirQual').value = chosen;
  }

  // Role and Department for everyone, profile status only for viewers who see profiles, the rest for administrators
  function paint() {
    $('peopleFilters').hidden = !state.profileOn;
    $('dirStatusLabel').hidden = !PeopleColumns.showsProfiles();
    $('dirQualLabel').hidden = !state.isAdmin();
    $('dirAccessLabel').hidden = !state.isAdmin();
    paintButton();
    const users = PeopleList.allUsers();
    paintValues($('dirRole'), 'All roles', users.map(PeopleProfiles.roleOf), PeopleProfiles.byRole);
    paintValues($('dirDept'), 'All departments', users.map(PeopleProfiles.deptOf));
    paintAccess();
    paintQualifications();
    $('dirStatus').value = filters.choices.status;
    PeopleColumns.save();
  }

  $('filterButton').onclick = toggleMenu;
  $('filterClose').onclick = toggleMenu;
  $('filterClear').onclick = clear;
  document.addEventListener('click', event => {
    if (!$('filterForm').hidden && !event.target.closest('#filterMenu')) toggleMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || $('filterForm').hidden) return;
    toggleMenu();
    $('filterButton').focus();
  });

  readUrl(new URLSearchParams(location.search));

  return Object.assign(filters, {
    ACCESS, changed, choose, isExternalShown, isOnlyWithFlights, paint, readUrl, saveUrl, search,
  });
})();
