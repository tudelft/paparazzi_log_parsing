// The flight on the Overview: its entries in the technical log of the aircraft, and the hardware and software it flew
// with (from the aircraft's Configuration tab).
// From flight-*.js: D, flightId, kv(), EditFlight, FlightChanges. From aircraft-log-entry.js: LogEntry. From theme.js: esc().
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

  function configurationHtml() {
    const {hardware = [], software = [], named, choices = []} = D.configuration || {};
    if (!hardware.length && !software.length && !choices.length) return '';
    const heading = D.entry.drone_id
      ? `<a href="${esc(aircraftUrl('tab=configuration'))}" title="All changes of this aircraft">Configuration</a>`
      : 'Configuration';
    const rows = [...hardware.map(({part, value}) => [part, value]), ...software.map(({item, value}) => [item, value])];
    const name = named && esc(named.description ? `${named.name}: ${named.description}` : named.name);
    const namedRow = choices.length ? EditFlight.rowHtml('configuration', 'Configuration', name) : '';
    return `<div><h3>${heading}</h3><div class="kv">${namedRow}
      ${rows.map(([name, value]) => kv(esc(name), esc(value))).join('')}</div></div>`;
  }

  function add() {
    const flight = {flight_id: flightId, takeoff_utc: D.entry.takeoff_utc};
    LogEntry.open({aircraftId: D.entry.drone_id, flight, flights: [flight], saved: FlightChanges.reload});
  }

  return {add, canAdd, configurationHtml, rowHtml};
})();
