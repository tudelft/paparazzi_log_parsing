// The rows of flights, paper records and days: a day row shows the totals of its flights, which are listed below it
// when it is open. An open flight shows its details.
// From logbook-state.js: LogbookState. From logbook-format.js: LogbookFormat. From logbook-columns.js:
// LogbookColumns. From logbook-cells.js: LogbookCells. From logbook-selection.js: LogbookSelection. From
// logbook-detail.js: LogbookDetail. From the theme: esc, tagChips, copyButton.
window.LogbookRows = (() => {
  const state = LogbookState;
  const {clock, date, distance, duration, logType, sources} = LogbookFormat;
  const NO_TIME = '<span class="mute">–</span>';
  const ESTIMATED = 'Estimated from GPS time-of-week and firmware commit; calendar week uncertain.';

  // ---- The parts of a row, also for logs without flights

  // The row itself: name is data-id (opens the details) or data-gid (opens the day)
  function rowHtml({classes, name, id, keys, arrow, contents}) {
    const allClasses = [...classes, LogbookSelection.isTicked(keys) && 'ticked'].filter(Boolean).join(' ');
    return `<tr class="${allClasses}" ${name}="${esc(id)}">
      <td class="exp">${arrow}</td>
      ${LogbookSelection.tickCell(keys)}
      ${LogbookColumns.cellsHtml(contents)}
    </tr>`;
  }

  const detailRowHtml = html => `<tr><td colspan="${LogbookColumns.COUNT}" class="detail">${html}</td></tr>`;

  const arrow = isOpen => isOpen ? '▾' : '▸';

  // tip: the times of all flights in a day row
  function timeHtml(time, tip) {
    const attributes = tip ? ` class="times" title="${esc(tip)}"` : '';
    return `<span${attributes}>${time}</span>`;
  }

  // "09:12–09:31, 10:02–?"
  const timesOf = (items, start, end) =>
    items.map(item => `${clock(item[start])}–${clock(item[end]) || '?'}`).join(', ');

  // ---- Cells

  // The number as in /flight/<number>, of the recording that the flight page opens; those of other recordings of the
  // same flight are in the tooltip. A paper record has none.
  function numberCell(flight) {
    const id = flight.flight_id;
    if (id == null) return {className: 'num', html: ''};
    const recordings = (flight.sources || []).map(source => `${source.flight_id} (${logType(source.log_type)})`);
    const tip = state.recordingIds(flight).length > 1 ? ` title="Recordings: ${esc(recordings.join(', '))}"` : '';
    const copy = copyButton(id, `flight number ${id}`);
    const pathLink = `<a class="to-path" href="/flight/${id}#path" title="Path &amp; charts"
      aria-label="Path and charts of flight ${id}">📈</a>`;
    return {className: 'num mono', html: `<span${tip}>${id}</span>${copy}${pathLink}`};
  }

  // A day shows its number of flights ("4×"), with a button that copies their numbers as pprz_fetch([...]) takes them
  function dayNumberCell(flights) {
    const ids = flights.map(flight => flight.flight_id).filter(id => id != null);
    const numbers = ids.join(' ');
    const tip = `${flights.length} flights in this row${numbers && ': ' + numbers}`;
    const copy = numbers ? copyButton(numbers, `the ${ids.length} flight numbers of this row`) : '';
    return {className: 'num', html: `<span class="grp-count" title="${esc(tip)}">${flights.length}×</span>${copy}`};
  }

  function dateHtml(flight) {
    if (!flight.date_ok) return LogbookCells.dateUnknown(flight);
    const day = esc(date(flight.takeoff_utc) || flight.date_override || '');
    if (!flight.date_estimated) return day;
    return `<span class="date-estimated" tabindex="0" aria-label="${day}: ${ESTIMATED}">${day}<span
      class="date-tip" aria-hidden="true">${ESTIMATED}</span></span>`;
  }

  function aircraftHtml(flight) {
    const tip = flight.aircraft_uid ? ` title="${esc(flight.aircraft_uid)}"` : '';
    const name = LogbookCells.link('aircraft', flight.drone_id, flight.aircraft);
    return `<span${tip}>${name}</span>${LogbookCells.marks(flight)}`;
  }

  // The cells that a flight and a day fill in the same way. flight: the flight, or the first of the day; total: whose
  // landing, duration and distance it shows, the flight itself or its day; flights: all flights of the row; times:
  // the tooltip of a day's takeoff and landing.
  const contentsOf = (flight, total, flights, times) => ({
    'Date (UTC)': dateHtml(flight),
    'Takeoff': timeHtml(esc(clock(flight.takeoff_utc)), times),
    'Landing': timeHtml(esc(clock(total.landing_utc)) || NO_TIME, times),
    'Duration': duration(total.duration_s),
    'Flown': distance(total.distance_m),
    'Source': sources(flights),
    'Aircraft': aircraftHtml(flight),
    'Operator': LogbookCells.operator(flight),
    'Category': LogbookCells.category(flight),
    'Pre-flight': LogbookCells.preflight(flights),
    'Takeoff location': LogbookCells.place(flight, flight, 'takeoff'),
    'Landing location': LogbookCells.place(flight, total, 'landing'),
    'PIC': LogbookCells.pic(flights),
    'PAC': LogbookCells.person(flight, 'pac'),
    'GCS': LogbookCells.person(flight, 'gcs'),
  });

  // ---- Rows

  function flightHtml(flight, isInDay = false) {
    const isOpen = state.openEntries.has(flight.record_key);
    const contents = {
      ...contentsOf(flight, flight, [flight]),
      'No.': numberCell(flight),
      'Flights': isInDay ? '' : flight.flight_count || 1,
      'Project': LogbookCells.project(flight),
      'Tags': tagChips(flight.tags, flight.tags_hidden),
      'Goal': esc(flight.goal),
      'Comment': esc(flight.comment),
    };
    const row = rowHtml({
      classes: ['flight', isInDay && 'sub', isOpen && 'open'],
      name: 'data-id',
      id: flight.record_key,
      keys: state.entryKeys(flight),
      arrow: '',
      contents,
    });
    return row + (isOpen ? detailRowHtml(LogbookDetail.html(flight)) : '');
  }

  // The first flight, with the PAC and GCS of the first flight that names them
  function firstWithCrew(flights) {
    const first = {...flights[0]};
    for (const role of ['pac', 'gcs']) {
      const user = role + '_user';
      const named = flights.find(flight => flight[role] || flight[user]);
      if (first[role] || first[user] || !named) continue;
      first[role] = named[role];
      first[user] = named[user];
    }
    return first;
  }

  function dayHtml(day) {
    const {flights} = day;
    if (flights.length === 1) return flightHtml(flights[0]);
    const isOpen = state.openDays.has(day.id);
    const all = field => flights.flatMap(flight => flight[field] || []);
    const times = 'Flights: ' + timesOf(flights, 'takeoff_utc', 'landing_utc');
    const contents = {
      ...contentsOf(firstWithCrew(flights), day, flights, times),
      'No.': dayNumberCell(flights),
      'Flights': flights.length,
      'Project': LogbookCells.projectOfDay(flights),
      'Tags': tagChips(state.unique(all('tags')), all('tags_hidden')),
      'Goal': esc(day.goals.join(', ')),
      'Comment': esc(day.comments.join(' · ')),
    };
    const row = rowHtml({
      classes: ['group'],
      name: 'data-gid',
      id: day.id,
      keys: state.unique(flights.flatMap(state.entryKeys)),
      arrow: arrow(isOpen),
      contents,
    });
    return row + (isOpen ? flights.map(flight => flightHtml(flight, true)).join('') : '');
  }

  return {NO_TIME, arrow, dayHtml, detailRowHtml, rowHtml, timeHtml, timesOf};
})();
