// Changes to entries: hiding and restoring them, and marking the ticked entries as one flight.
// From logbook-state.js: LogbookState. From logbook-selection.js: LogbookSelection. From logbook-page.js: LogbookPage.
window.LogbookRecords = (() => {
  const state = LogbookState;
  const HIDE_QUESTION = 'Hide the selected entries from the logbook and totals? Source logs and attachments are kept. '
    + 'You can restore these entries using Hidden records only.';
  const RESTORE_QUESTION = 'Restore the selected entries to the logbook and totals?';
  const ONE_FLIGHT_QUESTION = 'Mark the ticked entries as one flight? It then counts once. '
    + 'This can be undone from the expanded entry.';

  // Changes the entries with these keys; false with the reason in the element when that fails
  async function update(keys, changes, errorBox = $('bulkMsg')) {
    try {
      const response = await fetch('/api/logbook/records', {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({record_keys: keys, ...changes}),
      });
      const answer = await response.json();
      if (!response.ok) throw new Error(answer.error || 'Could not save');
      return true;
    } catch (error) {
      errorBox.textContent = error.message;
      return false;
    }
  }

  function showDone(message) {
    state.selected.clear();
    state.showMessage(message);
    LogbookPage.load();
  }

  async function setHidden(isHidden) {
    const keys = [...state.selected];
    if (!keys.length) {
      state.showMessage('Tick the records you want to change.');
      return;
    }
    if (!confirm(isHidden ? HIDE_QUESTION : RESTORE_QUESTION)) return;
    if (!await update(keys, {hidden: isHidden})) return;
    showDone(isHidden ? 'Selected entries hidden.' : 'Selected entries restored.');
  }

  // The numbers in the ticked keys of one kind: "paper" or "log"
  const tickedIds = kind =>
    [...state.selected].filter(key => key.startsWith(kind + ':')).map(key => Number(key.slice(kind.length + 1)));

  // Same flight: joins the ticked recordings, and links the ticked paper record (at most one) to them
  async function joinTicked() {
    const paperIds = tickedIds('paper');
    const flightIds = tickedIds('log');
    const entryCount = new Set(LogbookSelection.flights().map(flight => flight.record_key)).size;
    if (paperIds.length > 1 || !flightIds.length || entryCount < 2) {
      state.showMessage('Tick two or more entries of one flight: logged flights and at most one paper record.');
      return;
    }
    if (!confirm(ONE_FLIGHT_QUESTION)) return;
    const joinLogs = errorBox =>
      state.sendJson('POST', '/api/sources/links', {flight_ids: flightIds, same: true}, errorBox);
    if (!paperIds.length) {
      if (!await joinLogs($('bulkMsg'))) return;
    } else {
      const link = {record_id: paperIds[0], flight_ids: flightIds, same: true};
      if (!await state.sendJson('POST', '/api/links', link, $('bulkMsg'))) return;
      const hasMoreLogs = entryCount > 2;
      const failure = {textContent: ''};
      if (hasMoreLogs && !await joinLogs(failure)) {
        showDone(`The paper record is linked, but the logged flights are not joined: ${failure.textContent}`);
        return;
      }
    }
    showDone('Marked as one flight.');
  }

  return {joinTicked, setHidden, update};
})();
