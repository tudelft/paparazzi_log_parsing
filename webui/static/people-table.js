// The People table: which rows the filters leave, their order, and the cells of each column.
// From people-state.js: PeopleState, $. From people-columns.js: PeopleColumns. From people-filters.js: PeopleFilters.
// From people-list.js: PeopleList. From people-profiles.js: PeopleProfiles. From people-flights.js: PeopleFlights.
// From edit-dialogs.js: EditDialogs. From the theme: esc, Times, fitColumns, viewState.
window.PeopleTable = (() => {
  const {nameOf} = PeopleState;
  const {profileOf} = PeopleProfiles;
  const filters = PeopleFilters;
  const NO_FLIGHTS = {count: 0, seconds: 0, last: ''};
  const NEWEST_FIRST = ['flights', 'hours', 'last'];  // columns that sort descending at the first click
  const EDIT_WIDTH_PX = 96;
  const NONE = '<span class="mute">—</span>';
  let sortedRows = [];  // of all pages; Download profiles writes these
  let totals = new Map();  // the flights per person id, of this drawing

  const totalsOf = user => totals.get(user.id) || NO_FLIGHTS;

  // ---- The filters

  function hasStatus(user, status) {
    const entry = profileOf(user);
    if (!entry) return false;
    if (status === 'missing') return PeopleProfiles.profileStatus(entry) === 'missing';
    return PeopleProfiles.endStatus(entry) === status;
  }

  function passesFilters(user) {
    const {access, dept, qual, role, status} = filters.choices;
    if (qual && !PeopleList.currentQualifications(user).some(held => held.category === qual)) return false;
    if (access && !filters.ACCESS[access].test(user)) return false;
    if (role && PeopleProfiles.roleOf(user) !== role) return false;
    if (dept && PeopleProfiles.deptOf(user) !== dept) return false;
    return !status || hasStatus(user, status);
  }

  // ---- The order: each compares two people, ascending

  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), undefined, {sensitivity: 'base'});

  // By a text of the person, empty ones last
  const byText = (textOf, compare = (a, b) => String(a).localeCompare(String(b))) => (a, b) => {
    const textA = textOf(a);
    const textB = textOf(b);
    return textA && textB ? compare(textA, textB, a, b) : !textA - !textB;
  };

  // Within a role the furthest expected end first, whichever way the roles go
  function compareRoles(roleA, roleB, a, b) {
    const direction = filters.isDescending ? -1 : 1;
    return PeopleProfiles.byRole(roleA, roleB)
      || direction * PeopleProfiles.byEndDesc(profileOf(a)?.profile, profileOf(b)?.profile);
  }

  const COMPARE = {
    name: byName,
    role: byText(PeopleProfiles.roleOf, compareRoles),
    flights: (a, b) => totalsOf(a).count - totalsOf(b).count,
    hours: (a, b) => totalsOf(a).seconds - totalsOf(b).seconds,
    last: (a, b) => totalsOf(a).last.localeCompare(totalsOf(b).last),
    account: byText(PeopleList.signInText),
    used: (a, b) => (a.last_used || '').localeCompare(b.last_used || ''),  // never used counts as the oldest
    login: (a, b) => (a.last_login || '').localeCompare(b.last_login || ''),  // never signed in counts as the oldest
  };

  function sorted(users) {
    const compare = COMPARE[filters.sort] || byText(user => PeopleProfiles.profileValue(filters.sort, user));
    const query = $('directorySearch').value;
    const named = new Set(users.filter(user => PeopleList.nameMatches(user, query)));
    return users.sort((a, b) => named.has(b) - named.has(a)
      || (filters.isDescending ? compare(b, a) : compare(a, b))
      || byName(a, b));
  }

  // ---- The cells: {html, title} of a column for a person

  const muted = text => `<span class="mute">${text}</span>`;
  const textCell = text => ({html: esc(text), title: text});

  // A value from the flights, or … while there are none
  function flightCell(html) {
    if (PeopleFlights.flights !== null) return {html};
    return {html: `<span class="mute" title="${esc(PeopleFlights.error || 'Loading PIC totals…')}">…</span>`};
  }

  function nameCell(user) {
    const external = user.is_external ? ' <span class="mute">· external</span>' : '';
    const username = PeopleState.isAdmin() ? ' · @' + user.username : '';
    return {html: esc(nameOf(user)) + external, title: nameOf(user) + username};
  }

  function licencesCell(user) {
    const held = PeopleList.currentQualifications(user);
    return {html: held.map(PeopleList.licenceChip).join(''), title: held.map(item => item.category).join(', ')};
  }

  function usedCell(user) {
    const signIn = user.last_login
      ? 'Last sign-in: ' + Times.dateTime(user.last_login, {seconds: true, label: true})
      : 'Never signed in';
    if (!user.last_used) return {html: muted('never'), title: signIn};
    const used = 'Last used: ' + Times.dateTime(user.last_used, {label: true});
    return {html: muted(esc(Times.date(user.last_used))), title: used + '\n' + signIn};
  }

  function loginCell(user) {
    if (!user.last_login) return {html: muted('never'), title: 'Never signed in'};
    return {
      html: muted(esc(Times.date(user.last_login))),
      title: Times.dateTime(user.last_login, {seconds: true, label: true}),
    };
  }

  function roleCell(user) {
    const role = PeopleProfiles.roleOf(user);
    if (role) return textCell(role);
    const entry = profileOf(user);
    return {html: entry && !entry.profile ? '<span class="mute missing">not filled in</span>' : ''};
  }

  function departmentCell(user) {
    const department = PeopleProfiles.deptOf(user);
    const group = (profileOf(user)?.profile || user).department_group;
    return {html: esc(department), title: [department, group].filter(Boolean).join(' · ')};
  }

  function supervisorHtml(supervisor) {
    if (!supervisor.id) return `${esc(supervisor.name)} <span class="mute">(ext.)</span>`;
    return `<a href="/people/${supervisor.id}">${esc(supervisor.name)}</a>`;
  }

  function supervisorsCell(profile) {
    return {
      html: (profile.supervisors || []).map(supervisorHtml).join(', ') || NONE,
      title: PeopleProfiles.supervisorsText(profile),
    };
  }

  const STATUS_CHIPS = {
    missing: ' <span class="chip pending">incomplete</span>',
    ended: ' <span class="chip warn">ended</span>',
    soon: ' <span class="chip pending">ends soon</span>',
  };
  const CONFIRM_CHIP = ' <span class="chip pending" title="Filled in by an administrator or an import; '
    + 'the person checks it at the next sign-in">to confirm</span>';

  function endCell(profile, user) {
    const end = profile.indefinite ? 'Indefinite' : esc(profile.end_date || '');
    const statusChip = STATUS_CHIPS[PeopleProfiles.profileStatus(profileOf(user))] || '';
    return {html: end + statusChip + (profile.to_confirm ? CONFIRM_CHIP : '')};
  }

  // A profile column is empty without a profile: not signed in since profiles were turned on, or external crew
  const ofProfile = cell => user => {
    const profile = profileOf(user)?.profile;
    return profile ? cell(profile, user) : {html: ''};
  };

  const CELLS = {
    name: nameCell,
    role: roleCell,
    dept: departmentCell,
    licences: licencesCell,
    flights: user => flightCell(totalsOf(user).count || muted(0)),
    hours: user => flightCell(totalsOf(user).seconds ? (totalsOf(user).seconds / 3600).toFixed(1) : muted(0)),
    last: user => flightCell(esc(totalsOf(user).last) || NONE),
    work: ofProfile(profile => textCell(profile.work || '')),
    sup: ofProfile(supervisorsCell),
    end: ofProfile(endCell),
    number: ofProfile(profile => textCell(profile.number || '')),
    confirmed: ofProfile(profile => ({html: muted(esc(Times.date(profile.updated_at)))})),
    account: user => ({html: muted(esc(PeopleList.signInText(user))), title: PeopleList.signInText(user)}),
    used: usedCell,
    login: loginCell,
  };

  // ---- Drawing

  const cellClass = column => `c-${column.key}${column.isNumber ? ' num' : ''}`;
  const titleAttribute = title => title ? ` title="${esc(title)}"` : '';

  function cellHtml(column, user) {
    const {html, title} = CELLS[column.key](user);
    return `<td class="${cellClass(column)}"${titleAttribute(title)}>${html}</td>`;
  }

  function rowHtml(user, columns) {
    const name = nameOf(user);
    const editCell = PeopleState.isAdmin() ? EditDialogs.rowButton(true, `Edit person ${name}`, true) : '';
    return `<tr data-id="${user.id}" title="Open the page of ${esc(name)}">
      ${columns.map(column => cellHtml(column, user)).join('')}${editCell}</tr>`;
  }

  function headCellHtml(column) {
    const attributes = `class="${cellClass(column)}"`;
    const title = titleAttribute(column.title);
    if (column.unsorted) return `<th ${attributes}${title}>${esc(column.label)}</th>`;
    if (filters.sort !== column.key) {
      return `<th ${attributes}${title}><span data-sort="${column.key}">${esc(column.label)}</span></th>`;
    }
    const [direction, arrow] = filters.isDescending ? ['descending', '▼'] : ['ascending', '▲'];
    return `<th ${attributes} aria-sort="${direction}"${title}>`
      + `<span data-sort="${column.key}">${esc(column.label)} ${arrow}</span></th>`;
  }

  function paintHead(columns) {
    const isAdmin = PeopleState.isAdmin();
    const sum = columns.reduce((total, column) => total + column.width, 0);
    const percent = column => (100 * column.width / sum).toFixed(2);
    const colHtml = column => `<col class="c-${column.key}" style="width:${percent(column)}%">`;
    $('peopleCols').innerHTML = columns.map(colHtml).join('')
      + (isAdmin ? `<col style="width:${EDIT_WIDTH_PX}px">` : '');
    $('peopleHead').innerHTML = `<tr>${columns.map(headCellHtml).join('')}`
      + `${isAdmin ? '<th><span class="sr-only">Edit</span></th>' : ''}</tr>`;
  }

  function paintCount(count, total) {
    $('directoryCount').textContent = count === total ? String(count) : `${count} of ${total}`;
    $('directoryCount').classList.toggle('tab-title', count === total);  // the tab has the total; "x of y" stays
    $('picError').hidden = !PeopleFlights.error;
    $('picError').textContent = PeopleFlights.error;
  }

  function showPage(page) {
    filters.page = page;
    filters.saveUrl(true);
    render();
  }

  // Gives the page to show: the last one when there are fewer. filters.page keeps the page of the URL, because the
  // table is also drawn while the people are still loading.
  function paintPager(count) {
    const lastPage = Math.max(0, Math.ceil(count / filters.size) - 1);
    const page = Math.min(filters.page, lastPage);
    window.viewState.rowsPager($('peoplePages'), page, filters.size, count, showPage, size => {
      filters.size = size;
      showPage(0);
    });
    return page;
  }

  // Short columns get the size of their content, Research / work and Supervisors (2:1) the rest
  function fitWidths(columns) {
    const growing = columns.flatMap((column, index) => column.grow ? [[index, column.grow]] : []);
    window.fitColumns($('peopleCols').closest('table'), {
      grow: Object.fromEntries(growing),
      keep: PeopleState.isAdmin() ? [columns.length] : [],  // the Edit buttons
      primary: columns.flatMap((column, index) => column.key === 'name' ? [index] : []),
    });
  }

  function render() {
    const columns = PeopleColumns.drawn();
    totals = PeopleFlights.totals();
    sortedRows = sorted(PeopleList.matching($('directorySearch').value).filter(passesFilters));
    paintCount(sortedRows.length, PeopleList.allUsers().length);
    const page = paintPager(sortedRows.length);
    paintHead(columns);
    const first = page * filters.size;
    const cellCount = columns.length + (PeopleState.isAdmin() ? 1 : 0);
    const shown = sortedRows.slice(first, first + filters.size);
    $('directoryPeople').innerHTML = shown.map(user => rowHtml(user, columns)).join('')
      || `<tr><td colspan="${cellCount}" class="mute">No matching people.</td></tr>`;
    fitWidths(columns);
  }

  $('peopleHead').onclick = event => {
    const column = event.target.closest('[data-sort]')?.dataset.sort;
    if (!column) return;
    filters.isDescending = filters.sort === column ? !filters.isDescending : NEWEST_FIRST.includes(column);
    filters.sort = column;
    showPage(0);
  };

  return {render, rows: () => sortedRows};
})();
