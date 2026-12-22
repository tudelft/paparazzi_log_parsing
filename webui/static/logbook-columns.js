// The columns: which are shown, and their order.
// The columns: which are shown and their order (table-columns.js) are per-browser preferences, so they survive page
// changes, Back and new sessions. The names are the stored keys and the data-col of the cells.
const COLUMNS = ['No.', 'Date (UTC)', 'Takeoff', 'Landing', 'Flights', 'Duration', 'Flown', 'Source', 'Aircraft', 'Project',
  'Tags', 'Operator', 'Category', 'Pre-flight', 'Takeoff location', 'Landing location', 'PIC', 'PAC', 'GCS', 'Goal', 'Comment'];
const COLUMN_COUNT = COLUMNS.length + 2;  // with the expand arrow and the tick box
const COLUMNS_KEY = 'logbook.hiddenColumns';
// 'Date (UTC)' stays the stored column key; the header and the Columns menu name the zone in use.
const columnName = c => c === 'Date (UTC)' ? Times.head('Date') : c;
$('dateHead').textContent = columnName('Date (UTC)');
// Hidden until someone shows them; those shown are remembered separately, so the stored hidden list stays as it was.
const DEFAULT_HIDDEN = ['Pre-flight', 'Tags'], SHOWN_KEY = 'logbook.shownColumns';
let hiddenColumns = new Set(DEFAULT_HIDDEN);
try {
  const shown = JSON.parse(localStorage.getItem(SHOWN_KEY) || '[]');
  hiddenColumns = new Set([...JSON.parse(localStorage.getItem(COLUMNS_KEY) || '[]').filter(c => c === 'Select' || COLUMNS.includes(c)),
    ...DEFAULT_HIDDEN.filter(c => !shown.includes(c))]);
} catch (e) {}
const logTable = $('rows').closest('table');
const tableColumns = TableColumns.create({
  columns: [{key: 'Select', label: 'Select', title: 'The tick boxes and the selection bar', isPinned: true},
    ...COLUMNS.map(c => ({key: c, label: columnName(c), isFixed: c === 'Date (UTC)'}))],
  orderKey: 'logbook.columnOrder',
  button: $('colButton'),
  form: $('colForm'),
  isShown: column => !hiddenColumns.has(column.key),
  setShown: (key, isOn) => {
    isOn ? hiddenColumns.delete(key) : hiddenColumns.add(key);
    applyColumns();
  },
  showAll: {label: 'Show all', run: () => { hiddenColumns.clear(); applyColumns(); }},
  onOrder: () => tableColumns.arrange(logTable),
});
function applyColumns() {
  tableColumns.hide('table.log', [...hiddenColumns]);
  if (hiddenColumns.has('Select') && selected.size) { selected.clear(); if (flights.length) render(); }
  $('colButton').textContent = hiddenColumns.size ? `Columns (${hiddenColumns.size} hidden)` : 'Columns';
  try {
    localStorage.setItem(COLUMNS_KEY, JSON.stringify([...hiddenColumns].filter(c => !DEFAULT_HIDDEN.includes(c))));
    localStorage.setItem(SHOWN_KEY, JSON.stringify(DEFAULT_HIDDEN.filter(c => !hiddenColumns.has(c))));
  } catch (e) {}
}
tableColumns.arrange(logTable);  // the header; render() does the rows
applyColumns();
