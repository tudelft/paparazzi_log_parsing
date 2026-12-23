// The entries of the flight in the technical log of its aircraft, on the Overview.
// From flight-*.js: D, flightId, kv(), FlightChanges. From aircraft-log-entry.js: LogEntry.
// From theme.js: esc().
window.FlightTechnicalLog = (() => {
  const aircraftUrl = query => `/aircraft/${D.entry.drone_id}?${query}`;

  function entryHtml(entry) {
    const text = esc(LogEntry.text(entry));
    const href = esc(aircraftUrl(`tab=technical-log&entry=${entry.id}`));
    return `<a class="log-line" href="${href}" title="${text}">${text}</a> ${LogEntry.badgeHtml(entry)}`;
  }

  const canAdd = () => Boolean(D.technical_log?.can_add);

  function rowHtml() {
    const entries = D.technical_log?.entries || [];
    return entries.length ? kv('Technical log', entries.map(entryHtml).join('<br>')) : '';
  }

  function add() {
    const flight = {flight_id: flightId, takeoff_utc: D.entry.takeoff_utc};
    LogEntry.open({aircraftId: D.entry.drone_id, flight, flights: [flight], saved: FlightChanges.reload});
  }

  return {add, canAdd, rowHtml};
})();
