// The columns: which are shown and in which order, kept per browser, so it survives page changes, Back and new
// sessions.
// From logbook-state.js: LogbookState, $. From logbook-list.js: LogbookList. From table-columns.js: TableColumns.
// From the theme: Times.
window.LogbookColumns = (() => {
  // The names are the stored keys and the data-col of the cells
  const COLUMNS = ['No.', 'Date (UTC)', 'Takeoff', 'Landing', 'Flights', 'Duration', 'Flown', 'Source', 'Aircraft',
    'Project', 'Tags', 'Operator', 'Category', 'Pre-flight', 'Takeoff location', 'Landing location', 'PIC', 'PAC',
    'GCS', 'Goal', 'Comment'];
  const COUNT = COLUMNS.length + 2;  // with the expand arrow and the tick box
  const TICK_BOXES = 'Select';
  const DATE = 'Date (UTC)';
  const HIDDEN_KEY = 'logbook.hiddenColumns';
  // Hidden until someone shows them; those shown are stored separately, so the stored hidden list stays as it was
  const HIDDEN_AT_FIRST = ['Pre-flight', 'Tags'];
  const SHOWN_KEY = 'logbook.shownColumns';

  const table = $('rows').closest('table');
  const hidden = stored();

  // The header and the Columns menu name the zone in use
  const label = column => column === DATE ? Times.head('Date') : column;

  function stored() {
    const read = key => JSON.parse(localStorage.getItem(key) || '[]');
    try {
      const shown = read(SHOWN_KEY);
      const isKnown = column => column === TICK_BOXES || COLUMNS.includes(column);
      return new Set([
        ...read(HIDDEN_KEY).filter(isKnown),
        ...HIDDEN_AT_FIRST.filter(column => !shown.includes(column)),
      ]);
    } catch (error) {
      return new Set(HIDDEN_AT_FIRST);
    }
  }

  function store() {
    const save = (key, columns) => localStorage.setItem(key, JSON.stringify(columns));
    try {
      save(HIDDEN_KEY, [...hidden].filter(column => !HIDDEN_AT_FIRST.includes(column)));
      save(SHOWN_KEY, HIDDEN_AT_FIRST.filter(column => !hidden.has(column)));
    } catch (error) {}
  }

  const hasTickBoxes = () => !hidden.has(TICK_BOXES);

  function untickAll() {
    LogbookState.selected.clear();
    if (LogbookState.flights.length) LogbookList.render();
  }

  function apply() {
    tableColumns.hide('table.log', [...hidden]);
    if (!hasTickBoxes() && LogbookState.selected.size) untickAll();
    $('colButton').textContent = hidden.size ? `Columns (${hidden.size} hidden)` : 'Columns';
    store();
  }

  function setShown(column, isShown) {
    if (isShown) hidden.delete(column);
    else hidden.add(column);
    apply();
  }

  function showAll() {
    hidden.clear();
    apply();
  }

  const tableColumns = TableColumns.create({
    columns: [
      {key: TICK_BOXES, label: 'Select', title: 'The tick boxes and the selection bar', isPinned: true},
      ...COLUMNS.map(column => ({key: column, label: label(column), isFixed: column === DATE})),
    ],
    orderKey: 'logbook.columnOrder',
    button: $('colButton'),
    form: $('colForm'),
    isShown: column => !hidden.has(column.key),
    setShown,
    showAll: {label: 'Show all', run: showAll},
    onOrder: () => arrange(),
  });

  // Puts the cells of the header and of all rows in the chosen order
  function arrange() {
    tableColumns.arrange(table);
  }

  // The cells of a row: contents holds the HTML of each column by its name, or {html, className}. A column that is
  // not in contents stays empty.
  function cellsHtml(contents) {
    const cellHtml = column => {
      const content = contents[column] ?? '';
      const {html, className} = typeof content === 'object' ? content : {html: content};
      return `<td data-col="${column}"${className ? ` class="${className}"` : ''}>${html}</td>`;
    };
    return COLUMNS.map(cellHtml).join('');
  }

  $('dateHead').textContent = label(DATE);
  arrange();
  apply();

  return {COUNT, arrange, cellsHtml, hasTickBoxes};
})();
