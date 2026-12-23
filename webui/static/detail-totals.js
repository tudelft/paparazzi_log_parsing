// The totals of the shown flights and logs on the Overview, and on the page of a person their flights per crew role.
// From detail-state.js: DetailState, $. From detail-format.js: DetailFormat. From the theme: esc, Times.
window.DetailTotals = (() => {
  const state = DetailState;
  const {counted, distance, duration, hours, size} = DetailFormat;

  const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] || 0), 0);
  const uniqueCount = values => new Set(values).size;

  // A paper record can stand for more than one flight
  const flightCount = flights => flights.reduce((total, flight) => total + (flight.flight_count || 1), 0);

  // As [value, label]
  function tilesOf(flights) {
    const seconds = sum(flights, 'duration_s');
    const count = flightCount(flights);
    const takeoffs = flights.map(flight => flight.takeoff_utc).filter(Boolean).sort();
    const days = flights.map(flight => Times.date(flight.takeoff_utc)).filter(Boolean);
    const placeIds = flights.map(flight => flight.takeoff_place_id ?? null).filter(id => id != null);
    const projectIds = flights.map(flight => flight.project_id).filter(id => id != null);
    const hasDistance = flights.some(flight => flight.distance_m != null);
    const logs = state.shownLogs(flights);
    const isNot = kind => state.kind !== kind;
    return [
      [count, 'Flights'],
      [hours(seconds), 'Flight time'],
      [count ? duration(seconds / count) : '—', 'Average flight'],
      [hasDistance ? distance(sum(flights, 'distance_m')) : '—', 'Recorded distance flown'],
      [uniqueCount(days), 'Flying days'],
      [Times.date(takeoffs[0]) || '—', 'First flight'],
      [Times.date(takeoffs[takeoffs.length - 1]) || '—', 'Last flight'],
      isNot('aircraft') && [uniqueCount(flights.map(flight => flight.drone_id ?? flight.aircraft)), 'Aircraft'],
      isNot('projects') && [uniqueCount(projectIds), 'Projects'],
      isNot('locations') && [uniqueCount(placeIds), 'Named locations'],
      [logs.length, 'Log files'],
      [size(sum(logs, 'size_bytes')) || '0 kB', 'Log data'],
    ].filter(Boolean);
  }

  const tileHtml = ([value, label]) => `<div><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`;

  // The flights of this person in a crew role
  function roleHtml(flights, [role, label]) {
    const own = flights.filter(flight => flight[`${role}_user`]?.id === state.itemId);
    const flown = `${counted(flightCount(own), 'flight')} · ${hours(sum(own, 'duration_s'))}`;
    return `<span><strong>${esc(label)}</strong> · ${flown}</span>`;
  }

  function draw(flights) {
    const isPerson = state.kind === 'people';
    // Nothing at all yet (e.g. a project used only for GitHub): one line instead of the tiles
    const isEmpty = !state.data.flights.length && !state.data.logs.length;
    $('totals').innerHTML = tilesOf(flights).map(tileHtml).join('');
    $('totals').hidden = isEmpty;
    $('nothingYet').hidden = !isEmpty;
    $('roleSummary').innerHTML = isPerson ? state.ROLES.map(role => roleHtml(flights, role)).join('') : '';
    $('roleSummary').hidden = !isPerson || isEmpty;
  }

  return {draw};
})();
