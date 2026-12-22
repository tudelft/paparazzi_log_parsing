// What the Logbook knows (the account, the entries, what is ticked and opened, the page shown) and small helpers.
// Shared by the other logbook-*.js files. An entry is a flight or a paper record; a log without flights has a row too.
// From theme-view-state.js: viewState.

// Also for the handlers in the page's HTML
window.$ = id => document.getElementById(id);

window.LogbookState = (() => {
  const state = {
    me: null,  // the account, from /api/me
    projects: [],
    people: [],
    flights: [],  // the entries: GET /api/logbook
    flightlessLogs: [],  // logs without flights, see logbook-logs.js

    selected: new Set(),  // keys of ticked rows: log:<flight>, paper:<record> or nolog:<log>
    openEntries: new Set(),  // record_key of the entries and logs that are open
    openDays: new Set(),  // ids of the day rows that are open

    // In the page's URL, see logbook-page.js
    page: 0,  // from 0; from 1 in the URL
    pageSize: 20,
    isOverdueOnly: false,  // only flights that are late with their pre-flight inspection
  };

  const unique = values => [...new Set(values)];

  // The flight ids of all recordings merged into a flight, its own first
  const recordingIds = flight =>
    unique([flight.flight_id, ...(flight.sources || []).map(source => source.flight_id)].filter(id => id != null));

  // The keys of an entry in `selected`: of every recording, or of the paper record
  const entryKeys = flight =>
    flight.manual_id ? [`paper:${flight.manual_id}`] : recordingIds(flight).map(id => `log:${id}`);

  const isHiddenOnly = () => $('hiddenRecords').checked;

  const saveUrl = isNewStep => window.viewState.save(isNewStep);

  // The first page with nothing ticked, after a filter changed
  function startOver() {
    state.selected.clear();
    state.page = 0;
    saveUrl(true);
  }

  // The message next to the filters
  function showMessage(text) {
    $('bulkMsg').textContent = text;
  }

  // "1 log", "3 logs"
  const counted = (count, one, many) => `${count} ${count === 1 ? one : many}`;

  // Sends JSON. When the server refuses, its reason (or `failure`) goes into the element and the answer is false.
  async function sendJson(method, url, body, errorBox, failure = 'Could not save.') {
    const response = await fetch(url, {
      method,
      headers: {'Content-Type': 'application/json'},
      body: body && JSON.stringify(body),
    });
    if (response.ok) return true;
    const answer = await response.json().catch(() => ({}));
    errorBox.textContent = answer.error || failure;
    return false;
  }

  return Object.assign(state, {
    counted, entryKeys, isHiddenOnly, recordingIds, saveUrl, sendJson, showMessage, startOver, unique,
  });
})();
