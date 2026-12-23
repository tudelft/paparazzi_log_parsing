// The flights of a software period or version in the Configuration tab of an aircraft (aircraft-software.js), in a
// dialog. From detail-links.js: DetailLinks. From detail-format.js: DetailFormat.
// From theme.js: esc(), Times, actDialog().
window.SoftwareFlights = (() => {
  const DIALOG_WIDTH = 'min(760px, calc(100% - 32px))';

  // The takeoffs of the first and the last flight, with their times: several versions can be flown on one day
  function periodText({since, until}) {
    const start = Times.dateTime(since);
    if (since === until) return start;
    const end = Times.date(since) === Times.date(until) ? Times.time(until) : Times.dateTime(until);
    return `${start} – ${end}`;
  }

  // The number of flights, which opens them
  const countHtml = (row, label) => `<button type="button" class="text-link" data-flights="${row.flight_ids.join(' ')}"
    data-label="${esc(label)}" title="Show the flights">${row.flights}</button>`;

  const rowHtml = flight => `<tr>
    <td><a href="/flight/${flight.flight_id}">${esc(Times.dateTime(flight.takeoff_utc))}</a></td>
    <td class="num">${DetailFormat.duration(flight.duration_s)}</td>
    <td>${DetailLinks.person(flight, 'pic')}</td>
    <td title="${esc(flight.goal)}">${esc(flight.goal)}</td></tr>`;

  const tableHtml = flights => `<div class="software-flights"><table class="aircraft-table">
    <colgroup><col style="width:150px"><col style="width:84px"><col style="width:30%"><col></colgroup>
    <thead><tr><th>${Times.head('Takeoff')}</th><th class="num">Time</th><th>PIC</th><th>Goal</th></tr></thead>
    <tbody>${flights.map(rowHtml).join('')}</tbody></table></div>`;

  // flights: those of the aircraft page
  function open({flights: numbers, label}, flights) {
    const wanted = new Set(numbers.split(' ').map(Number));
    const found = flights.filter(flight => wanted.has(flight.flight_id))
      .sort((a, b) => b.takeoff_utc.localeCompare(a.takeoff_utc));
    actDialog(`Flights with ${label}`, tableHtml(found));
    document.getElementById('actDialog').style.width = DIALOG_WIDTH;
  }

  return {countHtml, open, periodText};
})();
