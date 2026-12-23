// Sending changes of this flight to the server, and reading the flight again after a change. A change is saved on
// every recording of the flight; the server checks each change again.
// From flight-*.js: D, flightId, EditFlight, FlightConfiguration, FlightNav, MoreMenu, Overview.
window.FlightChanges = (() => {
  // The flight numbers of all recordings of this flight
  function recordings() {
    return [...new Set((D.entry.sources || []).map(source => source.flight_id))];
  }

  // Whether the server took it; else its error is in errorBox
  async function send(url, method, body, errorBox, fallbackError) {
    const headers = {'Content-Type': 'application/json'};
    const response = await fetch(url, {method, headers, body: body && JSON.stringify(body)});
    if (response.ok) return true;
    const answer = await response.json().catch(() => ({}));
    errorBox.textContent = answer.error || fallbackError;
    return false;
  }

  // A PUT to /api/flights/<number>/<path> for every recording; stops at the first error
  async function sendForEach(path, body, errorBox, fallbackError) {
    for (const number of recordings()) {
      if (!await send(`/api/flights/${number}/${path}`, 'PUT', body, errorBox, fallbackError)) return false;
    }
    return true;
  }

  async function reload() {
    const response = await fetch(`/api/flights/${flightId}/detail`);
    const flight = await response.json();
    D.entry = flight.entry;
    D.technical_log = flight.technical_log;
    D.configuration = flight.configuration;
    D.previous_flight_id = flight.previous_flight_id;
    D.next_flight_id = flight.next_flight_id;
    Overview.render();
    FlightConfiguration.render();
    FlightNav.render();
    EditFlight.renderButton();
    MoreMenu.render();
  }

  return {recordings, reload, send, sendForEach};
})();
