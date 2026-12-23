// The Recent flights card of the Home page: logged flights and paper records.
// From home-state.js: HomeState, $. From home-format.js: HomeFormat. From the theme: esc, fitColumns, Times.
window.HomeRecent = (() => {
  const {dayAndMonth, durationText} = HomeFormat;

  // Telemetry has a UTC time, shown in the time zone in use; a paper record the date and time as written
  function whenText(flight) {
    const takeoff = !flight.paper && Times.parse(flight.takeoff_utc);
    const clock = takeoff ? Times.time(takeoff) : (flight.takeoff_utc || '').slice(11, 16);
    const day = takeoff ? Times.date(takeoff) : flight.day;
    return `${dayAndMonth(day)} ${clock}`.trim();
  }

  function paperText({paper: isPaper, flight_count: count}) {
    if (!isPaper) return '';
    return 'paper record' + (count > 1 ? `, ${count} flights` : '');
  }

  function rowHtml(flight) {
    const detail = [flight.place, flight.project, paperText(flight)].filter(Boolean).join(' · ');
    const aircraft = `<a href="${esc(flight.url)}">${esc(flight.aircraft || 'Flight')}</a>`;
    return `<tr>
      <td title="${esc(detail)}">${esc(whenText(flight))}</td>
      <td title="${esc(flight.aircraft)}">${aircraft}</td>
      <td title="${esc(flight.goal)}">${esc(flight.goal || '')}</td>
      <td class="opt" title="${esc(flight.pic)}">${esc(flight.pic || '')}</td>
      <td>${flight.duration_s ? durationText(flight.duration_s) : ''}</td></tr>`;
  }

  function paint() {
    const {recent} = HomeState.data;
    $('recentCard').hidden = !recent.length;
    $('recent').innerHTML = `<table class="flights">
      <thead><tr><th>Date</th><th>Aircraft</th><th>Goal</th><th class="opt">PIC</th><th>Time</th></tr></thead>
      <tbody>${recent.map(rowHtml).join('')}</tbody></table>`;
    // Date and Aircraft kept readable, Aircraft and Goal share the room left
    fitColumns($('recent').querySelector('table'), {grow: {1: 1, 2: 1}, primary: [0, 1]});
  }

  return {paint};
})();
