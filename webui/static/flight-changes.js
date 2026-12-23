// Sending changes of this flight to the server, the dialog that asks to confirm one action, and reading the flight
// again after a change. A change is saved on every recording of the flight; the server checks each change again.
// From flight-*.js: D, flightId, EditFlight, FlightNav, MoreMenu, Overview.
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

  // run(errorBox) does the action; it closes the dialog itself
  function openDialog(title, html, okLabel, run) {
    $('actTitle').textContent = title;
    $('actText').innerHTML = html;
    $('actError').textContent = '';
    $('actSave').textContent = okLabel;
    $('actForm').onsubmit = async event => {
      event.preventDefault();
      $('actSave').disabled = true;
      try {
        await run($('actError'));
      } finally {
        $('actSave').disabled = false;
      }
    };
    $('actDialog').showModal();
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
    FlightNav.render();
    EditFlight.renderButton();
    MoreMenu.render();
  }

  return {openDialog, recordings, reload, send, sendForEach};
})();
