// The columns of the fleet table and its order. Default: serial, newest TUD number first; other serials after, by name.
// From fleet-state.js: FleetState.
window.FleetColumns = (() => {
  const state = FleetState;

  // label is also the key in the browsers' saved choices: do not rename. The widths: fitColumns in fleet-table.js.
  const COLUMNS = [
    {label: 'Serial', sort: 'serial'},
    {label: 'Aircraft', sort: 'name'},
    {label: 'Status', sort: 'status'},
    {label: 'Manager', sort: 'manager'},
    {label: 'Project', sort: 'project'},
    {label: 'Comments'},
    {label: 'Flights', sort: 'flights', isNumber: true},
    {label: 'Aliases'},
  ];
  const DESCENDING_FIRST = ['flights', 'serial'];

  // The one without an end date, else the last one
  function currentProject(aircraft) {
    const periods = aircraft.projects || [];
    const period = periods.find(each => !each.end_date) || periods[periods.length - 1];
    const name = period ? period.project_name : aircraft.default_project_name || aircraft.inventory_project;
    return name || '';
  }

  // Uploaded logs and paper records
  const flightCount = aircraft => (aircraft.log_count || 0) + (aircraft.record_count || 0);

  // ---- The order

  // The number of a TUDxxxxx serial, else null
  function tudNumber(aircraft) {
    const digits = (aircraft.unique_id || '').trim().match(/^TUD(\d{5})$/i)?.[1];
    return digits ? Number(digits) : null;
  }

  const byName = (a, b) => a.name.localeCompare(b.name, undefined, {numeric: true, sensitivity: 'base'});

  const byText = textOf => (a, b) =>
    (textOf(a) || '').localeCompare(textOf(b) || '', undefined, {sensitivity: 'base'}) || byName(a, b);

  // TUD numbers always come first, the others by name after them
  function bySerial(a, b) {
    const numberA = tudNumber(a);
    const numberB = tudNumber(b);
    if (numberA === null && numberB === null) return byName(a, b);
    if (numberA === null) return 1;
    if (numberB === null) return -1;
    return state.isDescending ? numberB - numberA : numberA - numberB;
  }

  const COMPARE = {
    name: byName,
    status: byText(aircraft => aircraft.status),
    manager: byText(aircraft => aircraft.manager),
    project: byText(currentProject),
    flights: (a, b) => flightCount(a) - flightCount(b) || byName(a, b),
  };

  function sorted(list) {
    const compare = COMPARE[state.sortKey];
    if (!compare) return [...list].sort(bySerial);
    return [...list].sort((a, b) => state.isDescending ? compare(b, a) : compare(a, b));
  }

  // A click on a header: the other direction, or that column
  function sortBy(key) {
    if (state.sortKey === key) {
      state.isDescending = !state.isDescending;
      return;
    }
    state.sortKey = key;
    state.isDescending = DESCENDING_FIRST.includes(key);
  }

  // ---- The order in the URL: "name-asc"

  const urlValue = () => `${state.sortKey}-${state.isDescending ? 'desc' : 'asc'}`;

  function restore(value) {
    const [key, direction] = (value || 'serial-desc').split('-');
    const isKnown = COLUMNS.some(column => column.sort === key);
    state.sortKey = isKnown ? key : 'serial';
    state.isDescending = isKnown ? direction === 'desc' : true;
  }

  return {COLUMNS, currentProject, flightCount, restore, sortBy, sorted, urlValue};
})();
