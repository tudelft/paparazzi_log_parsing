// Hidden overview columns and the order (table-columns.js) are a per-browser preference, like the logbook's.
const COLUMNS_KEY = 'aircraft.hiddenColumns';
let hiddenColumns = new Set();
try { hiddenColumns = new Set(JSON.parse(localStorage.getItem(COLUMNS_KEY) || '[]').filter(c => FLEET_COLUMNS.some(x => x.label === c))); } catch (e) {}
const tableColumns = TableColumns.create({
  columns: FLEET_COLUMNS.map(c => ({key: c.label, label: c.label, isFixed: c.label === 'Aircraft'})),
  orderKey: 'aircraft.columnOrder',
  button: $('colButton'),
  form: $('colForm'),
  isShown: column => !hiddenColumns.has(column.key),
  setShown: (key, isOn) => {
    isOn ? hiddenColumns.delete(key) : hiddenColumns.add(key);
    applyColumns();
  },
  showAll: {label: 'Show all', run: () => { hiddenColumns.clear(); applyColumns(); }},
  onOrder: fitFleet,
});
function applyColumns() {
  tableColumns.hide('table.fleet', [...hiddenColumns]);
  $('colButton').textContent = hiddenColumns.size ? `Columns (${hiddenColumns.size} hidden)` : 'Columns';
  if ($('droneHead').rows.length) fitFleet();  // the room of a hidden column goes to the others
  try { localStorage.setItem(COLUMNS_KEY, JSON.stringify([...hiddenColumns])); } catch (e) {}
}
applyColumns();
