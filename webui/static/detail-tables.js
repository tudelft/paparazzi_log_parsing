// The Flights and Log files tables of an item's page (detail.html), each with its Columns menu. Hidden columns and the
// order are kept per browser, one choice for the pages of people, aircraft, projects and locations. The column of the
// page's own item is left out.
// From detail.html: KIND, ITEM_ID, ROLES, TYPE, pager, shown, shownLogs, the fmt… and …Link functions. From
// table-columns.js: TableColumns. From the theme: esc, Times, fitColumns, logLabel, estimatedDateBadge.
window.DetailTables = (() => {
  // A column: key (in the browsers' saved choices: do not rename), label, cell(row) => HTML; and if it needs them:
  // head: () => the header, when it is not the label; title(row): tooltip; isNumber; isNowrap
  // from: the narrowest window that shows it, 'mid' (over 1100 px) or 'wide' (over 600 px, so not on a phone)
  // isAvailable: () => whether this page has it; isFixed: always shown
  // grow: its share of the room that is left; isPrimary, isKept: see fitColumns (theme-columns.js)
  const isNot = kind => () => KIND !== kind;
  const unknownClock = '<span class="mute" title="The log clock was not set">?</span>';

  function takeoffCell(flight) {
    const url = flight.manual_id ? `/historical/${flight.manual_id}` : `/flight/${flight.flight_id}`;
    const isOtherVerdict = flight.verdict && flight.verdict !== 'flight';
    return `<a href="${url}">${esc(fmtTime(flight.takeoff_utc)) || 'Unknown date'}</a>${estimatedDateBadge(flight)}`
      + (flight.manual_id ? ' <span class="mute">(paper)</span>' : '')
      + (flight.date_ok ? '' : ` ${unknownClock}`)
      + (flight.simulation?.detected ? ' <span class="tag">Simulation</span>' : '')
      + (isOtherVerdict ? ` <span class="tag ${esc(flight.verdict)}">${esc(flight.verdict)}</span>` : '');
  }

  const rolesOf = flight => ROLES.filter(([role]) => flight[`${role}_user`]?.id === ITEM_ID)
    .map(([, label]) => label).join(', ');

  const FLIGHT_COLUMNS = [
    {key: 'takeoff', label: 'Takeoff', head: () => Times.head('Takeoff'), isFixed: true, isPrimary: true,
      isNowrap: true, cell: takeoffCell},
    {key: 'aircraft', label: 'Aircraft', isAvailable: isNot('aircraft'), isPrimary: true, grow: 1,
      cell: f => aircraftLink(f)},
    // A phone keeps the aircraft, or on an aircraft page the project
    {key: 'project', label: 'Project', isAvailable: isNot('projects'), from: () => KIND === 'aircraft' ? '' : 'wide',
      isPrimary: () => KIND === 'aircraft', grow: () => KIND === 'aircraft' ? 1 : 0, cell: f => projectLink(f)},
    {key: 'from', label: 'From', from: 'wide',
      cell: f => placeLink(f.takeoff_place, f.takeoff_place_short, f.takeoff_place_id, f.takeoff_lat, f.takeoff_lon)},
    {key: 'to', label: 'To', from: 'mid',
      cell: f => placeLink(f.landing_place, f.landing_place_short, f.landing_place_id)},
    {key: 'flights', label: 'Flights', from: 'mid', isNumber: true, cell: f => f.flight_count || 1},
    {key: 'duration', label: 'Duration', from: 'wide', isNumber: true, cell: f => fmtDur(f.duration_s)},
    {key: 'flown', label: 'Flown', from: 'mid', isNumber: true, cell: f => fmtDist(f.distance_m)},
    {key: 'role', label: 'Role', isAvailable: () => KIND === 'people', from: 'wide', cell: f => esc(rolesOf(f))},
    {key: 'pic', label: 'PIC', from: 'wide', cell: f => personLink(f, 'pic')},
    {key: 'pac', label: 'PAC', from: 'mid', cell: f => personLink(f, 'pac')},
    {key: 'goal', label: 'Goal', from: 'wide', grow: 2, title: f => f.goal, cell: f => esc(f.goal)},
    {key: 'comment', label: 'Comment', head: () => '', from: 'wide', isKept: true,
      cell: f => f.comment ? `<span class="mute" title="${esc(f.comment)}">💬</span>` : ''},
  ];

  function fileCell(log) {
    const status = log.status !== 'done' ? ` <span class="tag">${esc(log.status)}</span>` : '';
    return `<a href="/logs#log${log.id}" title="Log details on the Logs page">${esc(log.name)}</a>${status}`;
  }

  const downloadCell = log => `<a href="/api/logs/${log.id}/download" title="Download ${logLabel(log.log_type)}"
    aria-label="Download ${esc(log.name)}"><span class="wide-only">Download</span><span class="phone-only"
    aria-hidden="true">⤓</span></a>`;

  const LOG_COLUMNS = [
    {key: 'file', label: 'File', isFixed: true, isPrimary: true, grow: 2, title: l => l.name, cell: fileCell},
    {key: 'type', label: 'Type', from: 'mid', cell: l => esc(TYPE[l.log_type] || l.log_type || '')},
    {key: 'date', label: 'Date', head: () => Times.head('Date'), isPrimary: true,
      cell: l => esc(fmtTime(l.start_utc)) + estimatedDateBadge(l)
        + (l.date_ok || !l.start_utc ? '' : ` ${unknownClock}`)},
    {key: 'size', label: 'Size', from: 'mid', isNumber: true, cell: l => fmtSize(l.size_bytes)},
    {key: 'flights', label: 'Flights', from: 'mid', isNumber: true, cell: l => l.num_flights ?? ''},
    {key: 'aircraft', label: 'Aircraft', isAvailable: isNot('aircraft'), from: 'wide', grow: 1,
      title: l => l.aircraft_names, cell: l => esc(l.aircraft_names)},
    {key: 'project', label: 'Project', isAvailable: isNot('projects'), from: 'wide', grow: 1,
      cell: l => projectLink(l)},
    {key: 'uploader', label: 'Uploaded by', from: 'wide',
      title: l => l.uploaded_at ? `Uploaded ${Times.dateTime(l.uploaded_at, {label: true})}` : '',
      cell: l => esc(l.uploaded_by_name)},
    {key: 'download', label: 'Download', head: () => '', isKept: true, cell: downloadCell},
  ];

  // ---- A table: which columns, and drawing the rows

  const valueOf = value => typeof value === 'function' ? value() : value;

  function classOf(column) {
    const from = valueOf(column.from);
    const names = [column.isNumber && 'num', column.isNowrap && 'nowrap', from && `${from}-only`].filter(Boolean);
    return names.length ? ` class="${names.join(' ')}"` : '';
  }

  function rowHtml(columns, row) {
    const cells = columns.map(column => {
      const title = column.title?.(row);
      return `<td${classOf(column)}${title ? ` title="${esc(title)}"` : ''}>${column.cell(row)}</td>`;
    });
    return `<tr>${cells.join('')}</tr>`;
  }

  function readHidden(storageKey) {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return new Set(Array.isArray(saved) ? saved : []);
    } catch (error) {
      return new Set();
    }
  }

  // name: of the table's elements (<name>Table, <name>Columns) and of the saved choices; draw(): draws the table again
  function create(name, columns, emptyText, draw) {
    const hiddenKey = `detail.${name}.hiddenColumns`;
    const hidden = readHidden(hiddenKey);
    const table = document.getElementById(`${name}Table`);
    const menuBox = document.getElementById(`${name}Columns`);
    const button = menuBox.querySelector('button');
    const isAvailable = column => !column.isAvailable || column.isAvailable();
    const isShown = column => column.isFixed || !hidden.has(column.key);

    function paintButton() {
      const count = columns.filter(column => isAvailable(column) && !isShown(column)).length;
      button.textContent = count ? `Columns (${count} hidden)` : 'Columns';
    }

    function changed() {
      try {
        localStorage.setItem(hiddenKey, JSON.stringify([...hidden]));
      } catch (error) {}  // not kept in a browser without storage
      draw();
    }

    const menu = TableColumns.create({
      columns: columns.map(column => ({...column, title: column.from ? 'Left out in a narrow window' : ''})),
      isAvailable,
      orderKey: `detail.${name}.columnOrder`,
      button,
      form: menuBox.querySelector('form'),
      isShown,
      setShown: (key, isOn) => {
        if (isOn) hidden.delete(key); else hidden.add(key);
        changed();
      },
      showAll: {label: 'Show all', run: () => { hidden.clear(); changed(); }},
      onOrder: draw,
    });
    const byKey = new Map(columns.map(column => [column.key, column]));

    return rows => {
      const drawn = menu.inOrder().map(column => byKey.get(column.key))
        .filter(column => isAvailable(column) && isShown(column));
      const headers = drawn.map(column => `<th${classOf(column)}>${column.head ? column.head() : column.label}</th>`);
      const indexes = property => drawn.flatMap((column, index) => valueOf(column[property]) ? [index] : []);
      table.tHead.innerHTML = `<tr>${headers.join('')}</tr>`;
      table.tBodies[0].innerHTML = rows.map(row => rowHtml(drawn, row)).join('')
        || `<tr><td colspan="${drawn.length}" class="mute">${emptyText}</td></tr>`;
      fitColumns(table, {
        grow: Object.fromEntries(indexes('grow').map(index => [index, valueOf(drawn[index].grow)])),
        primary: indexes('isPrimary'),
        keep: indexes('isKept'),
      });
      paintButton();
    };
  }

  const drawFlights = create('flights', FLIGHT_COLUMNS, 'No flights.', () => renderFlights());
  const drawLogs = create('logs', LOG_COLUMNS, 'No log files.', () => renderLogs());

  // "1–20 of 85", or only the number when all are on this page
  const countText = (from, to, total) => total > to - from ? `${from + 1}–${to} of ${total}` : `${total}`;

  function renderFlights(list = shown()) {
    const [from, to] = pager('flightPager', 'flights', list.length, () => renderFlights());
    drawFlights(list.slice(from, to));
    document.getElementById('flightCount').textContent = `${countText(from, to, list.length)} records`;
  }

  function renderLogs(logs = shownLogs()) {
    const [from, to] = pager('logPager', 'logs', logs.length, () => renderLogs());
    drawLogs(logs.slice(from, to));
    document.getElementById('logCount').textContent = countText(from, to, logs.length);
  }

  return {renderFlights, renderLogs};
})();
