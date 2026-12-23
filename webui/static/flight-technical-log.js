// The flight on the Overview: its entries in the technical log of the aircraft, and the hardware and software it flew
// with (from the aircraft's Configuration tab).
// From flight-*.js: D, flightId, kv(), EditFlight, FlightChanges. From aircraft-log-entry.js: LogEntry.
// From aircraft-part-value.js: PartValue. From theme.js: esc().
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

  const SOURCES = {hand: 'by hand', checklist: 'from the checklist'};

  // The named configuration and where it came from; '' when never set
  function namedHtml({named, source, unknown}) {
    if (!source) return '';
    let name = 'Not set';
    if (named) name = named.description ? `${named.name}: ${named.description}` : named.name;
    if (unknown) name = `Unknown configuration: ${unknown}`;
    return `${esc(name)} <span class="mute">(${SOURCES[source]})</span>`;
  }

  function configurationHtml() {
    const {hardware = [], software = [], unknown, choices = []} = D.configuration || {};
    const hasNamed = choices.length > 0 || Boolean(unknown);
    if (!hardware.length && !software.length && !hasNamed) return '';
    const heading = D.entry.drone_id
      ? `<a href="${esc(aircraftUrl('tab=configuration'))}" title="All changes of this aircraft">Configuration</a>`
      : 'Configuration';
    const rows = [...hardware.map(row => [row.part, PartValue.text(row)]),
      ...software.map(({item, value}) => [item, value])];
    const namedRow = hasNamed
      ? EditFlight.rowHtml('configuration', 'Configuration', namedHtml(D.configuration)) : '';
    return `<div><h3>${heading}</h3><div class="kv">${namedRow}
      ${rows.map(([name, value]) => kv(esc(name), esc(value))).join('')}</div></div>`;
  }

  function add() {
    const flight = {flight_id: flightId, takeoff_utc: D.entry.takeoff_utc};
    LogEntry.open({aircraftId: D.entry.drone_id, flight, flights: [flight], saved: FlightChanges.reload});
  }

  return {add, canAdd, configurationHtml, rowHtml};
})();
