// The columns of the People table and the Columns menu; the choice is kept per browser, as on Aircraft.
// From people-state.js: PeopleState, $. From people-table.js: PeopleTable. From the theme: esc.
window.PeopleColumns = (() => {
  const state = PeopleState;
  const STORAGE_KEY = 'people.columns';

  // Role and Department are for everyone (shared); the other profile columns only for viewers who see profiles
  // (administrators: everyone; a supervisor: the people they supervise). Number, Current licences and Sign-in are for
  // administrators, who check who may fly; others see licences on the pilot page.
  // on: shown by default; phone: kept on a narrow screen; width: relative, before fitColumns (theme) measures the
  // rows; grow: long text that gets the width the other columns leave.
  const COLUMNS = [
    {key: 'name', label: 'Name', on: true, phone: true, width: 20},
    {key: 'role', label: 'Role', on: true, shared: true, width: 13},
    {key: 'dept', label: 'Department', on: true, shared: true, width: 15},
    {key: 'licences', label: 'Current licences', on: true, admin: true, width: 20, unsorted: true},
    {
      key: 'flights', label: 'Flights', on: true, phone: true, isNumber: true, width: 7,
      title: 'Flights as PIC, within the flight filters',
    },
    {
      key: 'hours', label: 'Hours', on: true, isNumber: true, width: 7,
      title: 'Flight hours as PIC, within the flight filters',
    },
    {
      key: 'last', label: 'Last flight', on: true, phone: true, width: 10,
      title: 'Last flight as PIC, within the flight filters',
    },
    {
      key: 'work', label: 'Research / work', profile: true, grow: 2, width: 22,
      title: 'What the person works on: projects, research, what for',
    },
    {key: 'sup', label: 'Supervisors', profile: true, grow: 1, width: 16},
    {key: 'end', label: 'Expected end', profile: true, width: 18},
    {key: 'number', label: 'Number', profile: true, admin: true, width: 10, title: 'Student / employee number'},
    {key: 'confirmed', label: 'Confirmed', profile: true, width: 10,
      title: 'When the person last confirmed the profile'},
    {key: 'account', label: 'Sign-in', on: true, admin: true, width: 13},
    {
      key: 'login', label: 'Last sign-in', on: true, admin: true, width: 11,
      title: 'When the person last signed in (password or TU Delft)',
    },
  ];

  const narrowScreen = window.matchMedia('(max-width:600px)');
  let choice = readChoice();  // {column: shown}, only the changed ones

  function readChoice() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
    } catch (error) {
      return {};
    }
  }

  // ---- Which columns

  const canSortBy = key => COLUMNS.some(column => column.key === key && !column.unsorted);
  const showsProfiles = () => state.profileOn && state.profiles.some(entry => !entry.self || state.isAdmin());

  // The columns this viewer may get
  const available = () => COLUMNS.filter(column => (!column.shared || state.profileOn)
    && (!column.profile || showsProfiles())
    && (!column.admin || state.isAdmin()));

  const isOn = column => column.key === 'name' || (choice[column.key] ?? !!column.on);

  // The chosen columns, and on a phone only the essentials
  const drawn = () => available().filter(column => isOn(column) && (!narrowScreen.matches || column.phone));

  // ---- The Columns menu

  function save() {
    const columns = available();
    const shown = columns.filter(isOn).length;
    $('colButton').textContent = shown < columns.length ? `Columns (${shown} of ${columns.length})` : 'Columns';
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(choice));
    } catch (error) {}  // not kept in a browser without storage
  }

  function choiceHtml(column) {
    const title = column.title ? ` title="${esc(column.title)}"` : '';
    const checked = isOn(column) ? ' checked' : '';
    const disabled = column.key === 'name' ? ' disabled' : '';
    const checkbox = `<input type="checkbox" value="${column.key}"${checked}${disabled}>`;
    return `<label${title}>${checkbox} ${esc(column.label)}</label>`;
  }

  const MENU_BUTTONS = `<div class="col-actions">
      <button type="button" class="sec" id="colAll">Default</button>
      <button type="button" class="sec" id="colClose">Close</button></div>`;

  function paintMenu() {
    $('colForm').innerHTML = available().map(choiceHtml).join('') + MENU_BUTTONS;
  }

  function toggleMenu() {
    const isOpening = $('colForm').hidden;
    if (isOpening) paintMenu();
    $('colForm').hidden = !isOpening;
    $('colButton').setAttribute('aria-expanded', String(isOpening));
  }

  function restoreDefault() {
    choice = {};
    save();
    paintMenu();
    PeopleTable.render();
  }

  $('colButton').onclick = toggleMenu;
  $('colForm').onchange = event => {
    choice[event.target.value] = event.target.checked;
    save();
    PeopleTable.render();
  };
  $('colForm').onclick = event => {
    if (event.target.id === 'colAll') restoreDefault();
    if (event.target.id === 'colClose') toggleMenu();
  };
  document.addEventListener('click', event => {
    if (!$('colForm').hidden && !event.target.closest('#colMenu')) toggleMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || $('colForm').hidden) return;
    toggleMenu();
    $('colButton').focus();
  });
  narrowScreen.addEventListener('change', () => PeopleTable.render());

  return {canSortBy, drawn, save, showsProfiles};
})();
