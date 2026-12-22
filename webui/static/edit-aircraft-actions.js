// The rare actions of an aircraft (administrators), in the ⋯ of Edit aircraft and of a row on Aircraft: mark an alias
// as shared, stop matching a board, discard or restore, delete.
// From edit-frame.js: EditFrame.
window.EditAircraftActions = (() => {
  const {act, actionControl, sendAndNotify} = EditFrame;

  const plainOptions = values => values.map(value => `<option>${esc(value)}</option>`).join('');
  const nameHtml = aircraft =>
    `<b>${esc(aircraft.name)}</b>${aircraft.unique_id ? ` (${esc(aircraft.unique_id)})` : ''}`;
  const isDiscarded = aircraft => aircraft.status === 'Discard';

  const setStatus = (aircraft, status, options, out) =>
    sendAndNotify(options, 'saved', 'PUT', '/api/drones/' + aircraft.id, {status}, out);

  function askShareAlias(aircraft, options) {
    act('Mark an alias as shared', `<label class="field">Alias
      <select name="alias">${plainOptions(aircraft.aliases)}</select></label>
      <p class="mute" style="margin:0">A shared name does not identify one aircraft: its alias and automatic aircraft
      links are removed. Explicit per-log assignments stay.</p>`,
      'Mark as shared', out => {
        const body = {name: actionControl('alias').value};
        return sendAndNotify(options, 'saved', 'POST', '/api/admin/ambiguous-drone-names', body, out);
      });
  }

  function askStopBoard(aircraft, options) {
    const boards = aircraft.boards.map(board => board.mcu_uid);
    act('Stop matching a board', `<label class="field">Autopilot board
      <select name="board">${plainOptions(boards)}</select></label>
      <p class="mute" style="margin:0">Logs linked only by this board become unlinked. The board can be allowed again
      under Shared names.</p>`,
      'Stop matching', out => {
        const body = {mcu_uid: actionControl('board').value};
        return sendAndNotify(options, 'saved', 'DELETE', '/api/admin/drone-boards', body, out);
      });
  }

  function askRestore(aircraft, options) {
    act('Restore aircraft', `<label class="field">New status of ${nameHtml(aircraft)}
      <select name="status">${plainOptions(['Ready', 'Maintenance', 'Development'])}</select></label>`,
      'Restore', out => setStatus(aircraft, actionControl('status').value, options, out));
  }

  function askDiscard(aircraft, options) {
    act('Discard aircraft', `<p style="margin:0">Discard ${nameHtml(aircraft)}? It is hidden from the aircraft list
      (tick Discarded to see it) and no longer offered for new links. Its flights stay.</p>`,
      'Discard', out => setStatus(aircraft, 'Discard', options, out));
  }

  // An aircraft with flights stays on record: offer Discard instead
  function refuseDelete(aircraft, options, flightCount) {
    const isDone = isDiscarded(aircraft);
    const advice = isDone ? 'It is already discarded: it stays on record with its flights.'
      : 'Discard it instead: it stays on record with its flights.';
    act('Delete aircraft', `<p style="margin:0">${nameHtml(aircraft)} has <b>${flightCount} linked
      flight${flightCount === 1 ? '' : 's'}</b>, so it cannot be deleted. ${advice}</p>`,
      isDone ? 'Close' : 'Discard instead',
      async out => isDone || setStatus(aircraft, 'Discard', options, out));
  }

  function askDelete(aircraft, options) {
    const flightCount = (aircraft.log_count || 0) + (aircraft.record_count || 0);
    if (flightCount) {
      refuseDelete(aircraft, options, flightCount);
      return;
    }
    act('Delete aircraft', `<p style="margin:0">Delete ${nameHtml(aircraft)}? It has no flights. A copy with its
      aliases, boards and projects is kept in the Audit log.</p>
      <label class="field">Reason (optional)
      <input name="reason" maxlength="1000" placeholder="Aircraft deleted (no flights)"></label>`,
      'Delete', out => {
        const body = {reason: actionControl('reason').value};
        return sendAndNotify(options, 'deleted', 'DELETE', '/api/admin/drones/' + aircraft.id, body, out);
      }, true);
  }

  // [[label, run, isDanger]]
  function list(aircraft, isAdmin, options) {
    if (!isAdmin) return [];
    const items = [];
    if ((aircraft.aliases || []).length) {
      items.push(['Mark an alias as shared…', () => askShareAlias(aircraft, options)]);
    }
    if ((aircraft.boards || []).length) {
      items.push(['Stop matching a board…', () => askStopBoard(aircraft, options)]);
    }
    if (isDiscarded(aircraft)) items.push(['Restore aircraft…', () => askRestore(aircraft, options)]);
    else items.push(['Discard aircraft…', () => askDiscard(aircraft, options)]);
    items.push(['Delete aircraft…', () => askDelete(aircraft, options), true]);
    return items;
  }

  return {list};
})();
