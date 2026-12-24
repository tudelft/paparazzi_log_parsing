// The columns of the People table and their Columns menu; the choice and the order are kept per browser, as on Aircraft.
// From people-state.js: PeopleState, $. From people-table.js: PeopleTable. From table-columns.js: TableColumns.
window.PeopleColumns = (() => {
  const state = PeopleState;
  const STORAGE_KEY = 'people.columns';

  // Role and Department are for everyone (shared); the other profile columns only for viewers who see profiles
  // (administrators: everyone; a supervisor: the people they supervise). Number, Current licences and Sign-in are for
  // administrators, who check who may fly; others see licences on the pilot page.
  // on: shown by default (onForAdmin: for administrators, when that differs); phone: kept on a narrow screen;
  // width: relative, before fitColumns (theme) measures the rows; grow: long text that gets the width the other
  // columns leave.
  const COLUMNS = [
    {key: 'name', label: 'Name', on: true, phone: true, width: 20},
    {key: 'role', label: 'Role', on: true, shared: true, width: 13},
    {
      key: 'work', label: 'Research / work', onForAdmin: true, profile: true, grow: 2, width: 22,
      title: 'What the person works on: projects, research, what for',
    },
    {key: 'licences', label: 'Current licences', on: true, admin: true, width: 20, unsorted: true},
    {
      key: 'used', label: 'Last used', on: true, admin: true, phone: true, width: 11,
      title: 'When the person last used the website in a browser (to the hour)',
    },
    {key: 'dept', label: 'Department', on: true, onForAdmin: false, shared: true, width: 15},
    {
      key: 'flights', label: 'Flights', on: true, onForAdmin: false, phone: true, isNumber: true, width: 7,
      title: 'Flights as PIC, within the flight filters',
    },
    {
      key: 'hours', label: 'Hours', on: true, onForAdmin: false, isNumber: true, width: 7,
      title: 'Flight hours as PIC, within the flight filters',
    },
    {
      key: 'last', label: 'Last flight', on: true, onForAdmin: false, phone: true, width: 10,
      title: 'Last flight as PIC, within the flight filters',
    },
    {key: 'sup', label: 'Supervisors', profile: true, grow: 1, width: 16},
    {key: 'end', label: 'Expected end', profile: true, width: 18},
    {key: 'number', label: 'Number', profile: true, admin: true, width: 10, title: 'Student / employee number'},
    {key: 'confirmed', label: 'Confirmed', profile: true, width: 10,
      title: 'When the person last confirmed the profile'},
    {key: 'account', label: 'Sign-in', admin: true, width: 13},
    {
      key: 'login', label: 'Last sign-in', admin: true, width: 11,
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

  // Whether this viewer may get the column
  const isAvailable = column => (!column.shared || state.profileOn)
    && (!column.profile || showsProfiles())
    && (!column.admin || state.isAdmin());

  const isOnByDefault = column => !!(state.isAdmin() ? column.onForAdmin ?? column.on : column.on);
  const isOn = column => column.key === 'name' || (choice[column.key] ?? isOnByDefault(column));

  // The chosen columns, and on a phone only the essentials
  const drawn = () => menu.inOrder()
    .filter(column => isAvailable(column) && isOn(column) && (!narrowScreen.matches || column.phone));

  // ---- The Columns menu

  function save() {
    const columns = COLUMNS.filter(isAvailable);
    const shown = columns.filter(isOn).length;
    $('colButton').textContent = shown < columns.length ? `Columns (${shown} of ${columns.length})` : 'Columns';
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(choice));
    } catch (error) {}  // not kept in a browser without storage
  }

  const menu = TableColumns.create({
    columns: COLUMNS.map(column => ({...column, isFixed: column.key === 'name'})),
    isAvailable,
    orderKey: 'people.columnOrder',
    button: $('colButton'),
    form: $('colForm'),
    isShown: isOn,
    setShown: (key, isShown) => {
      choice[key] = isShown;
      save();
      PeopleTable.render();
    },
    showAll: {
      label: 'Default columns',
      run: () => {
        choice = {};
        save();
        PeopleTable.render();
      },
    },
    onOrder: () => PeopleTable.render(),
  });
  narrowScreen.addEventListener('change', () => PeopleTable.render());

  return {canSortBy, drawn, save, showsProfiles};
})();
