// The Columns menu of the fleet table. The hidden columns and the order (table-columns.js) are a preference per
// browser, like the Logbook's.
// From fleet-state.js: $. From fleet-columns.js: FleetColumns. From fleet-table.js: FleetTable. From table-columns.js:
// TableColumns.
window.FleetColumnMenu = (() => {
  const HIDDEN_KEY = 'aircraft.hiddenColumns';
  const ALWAYS_SHOWN = 'Aircraft';
  const labels = FleetColumns.COLUMNS.map(column => column.label);
  const hidden = new Set(readHidden());

  function readHidden() {
    try {
      return JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]').filter(label => labels.includes(label));
    } catch {
      return [];
    }
  }

  function saveHidden() {
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
    } catch { /* not kept in a browser without storage */ }
  }

  function setShown(label, isShown) {
    if (isShown) hidden.delete(label);
    else hidden.add(label);
    apply();
  }

  function showAll() {
    hidden.clear();
    apply();
  }

  const columns = TableColumns.create({
    columns: labels.map(label => ({key: label, label, isFixed: label === ALWAYS_SHOWN})),
    orderKey: 'aircraft.columnOrder',
    button: $('colButton'),
    form: $('colForm'),
    isShown: column => !hidden.has(column.key),
    setShown,
    showAll: {label: 'Show all', run: showAll},
    onOrder: FleetTable.fit,
  });

  function apply() {
    columns.hide('table.fleet', [...hidden]);
    $('colButton').textContent = hidden.size ? `Columns (${hidden.size} hidden)` : 'Columns';
    const isDrawn = $('droneHead').rows.length > 0;
    if (isDrawn) FleetTable.fit();  // the room of a hidden column goes to the others
    saveHidden();
  }

  apply();

  return {columns};
})();
