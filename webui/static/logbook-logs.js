// Logs without flights.
// Logs without flights (shown unless "Hide logs without flights"): parsed logs that produced no flight, as
// rows of their own (GET /api/logbook/logs-without-flights, the Logs page's scope); key "nolog:<log id>".
let noFlightLogs = [], noFlightLoaded = false;
const asLogRow = l => ({...l, nolog: true, record_key: 'nolog:' + l.id, log_id: l.id, aircraft: l.aircraft_names || l.name,
  takeoff_utc: l.date_ok ? l.start_utc : null, log_start_utc: l.start_utc});
async function loadNoFlightLogs() {
  if (!window.flightFilters.state.nologs) return;
  try {
    const r = await fetch('/api/logbook/logs-without-flights');
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Could not load the logs without flights');
    noFlightLogs = d.logs.map(asLogRow);
    noFlightLoaded = true;
  } catch (error) { $('bulkMsg').textContent = error.message; }
}
const logSource = l => ({log_id: l.id, flight_id: null, log_type: l.log_type, log_name: l.name, flights: 0});
