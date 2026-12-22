// Logs without flights: parsed logs that gave no flight, as rows of their own unless "Hide logs without flights" is
// ticked (GET /api/logbook/logs-without-flights, for the same people as the Logs page).
// From logbook-state.js: LogbookState. From the theme: flightFilters.
window.LogbookLogs = (() => {
  const state = LogbookState;
  let isLoaded = false;

  // With the fields a flight has too, so both can be ticked, sorted and dated in the same way
  const asRow = log => ({
    ...log,
    nolog: true,
    record_key: 'nolog:' + log.id,
    log_id: log.id,
    aircraft: log.aircraft_names || log.name,
    takeoff_utc: log.date_ok ? log.start_utc : null,
    log_start_utc: log.start_utc,
  });

  // The log as a source of a flight, as the MATLAB export takes them
  const asSource = log => ({log_id: log.id, flight_id: null, log_type: log.log_type, log_name: log.name, flights: 0});

  async function load() {
    if (!window.flightFilters.state.nologs) return;
    try {
      const response = await fetch('/api/logbook/logs-without-flights');
      const answer = await response.json();
      if (!response.ok) throw new Error(answer.error || 'Could not load the logs without flights');
      state.flightlessLogs = answer.logs.map(asRow);
      isLoaded = true;
    } catch (error) {
      state.showMessage(error.message);
    }
  }

  // After the filter changed: loads them when they are shown for the first time
  async function loadWhenShown() {
    if (window.flightFilters.state.nologs && !isLoaded) await load();
  }

  return {asSource, load, loadWhenShown};
})();
