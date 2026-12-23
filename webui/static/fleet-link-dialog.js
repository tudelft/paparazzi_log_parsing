// Link to aircraft…: links what is ticked under Unlinked names (the names become aliases, their boards are linked too)
// or Shared names (boards, and recordings without one).
// From fleet-state.js: FleetState, $. From fleet-ticks.js: FleetTicks. From fleet-unlinked.js: FleetUnlinked.
// From fleet-shared.js: FleetShared. From fleet-page.js: FleetPage. From the theme: esc, actDialog.
window.FleetLinkDialog = (() => {
  const state = FleetState;

  // ---- What is offered

  // The only aircraft the folders of every ticked name point to, or null
  function suggestedId(kind, keys) {
    if (kind !== 'unlinked') return null;
    const candidates = keys.map(key => FleetUnlinked.entryOf(key).candidates || []);
    const suggested = candidates[0][0]?.id;
    const isAgreed = candidates.every(list => list.length === 1 && list[0].id === suggested);
    return isAgreed ? suggested : null;
  }

  // The autopilot of the ticked rows when they all have the same one, else null
  function commonAutopilot(kind, keys) {
    const autopilotsOf = key => kind === 'unlinked' ? FleetUnlinked.entryOf(key).autopilots || []
      : FleetShared.recordingsOf(key).map(recording => recording.autopilot);
    const autopilots = new Set(keys.flatMap(autopilotsOf).filter(Boolean));
    return autopilots.size === 1 ? [...autopilots][0] : null;
  }

  // Discarded aircraft are not offered for new links (the suggested one still is)
  function offeredAircraft(suggested) {
    return state.data.drones.filter(aircraft => aircraft.status !== 'Discard' || aircraft.id === suggested)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}));
  }

  function optionHtml(aircraft, suggested) {
    const serial = aircraft.unique_id ? ` (${aircraft.unique_id})` : '';
    const discarded = aircraft.status === 'Discard' ? ' · Discard' : '';
    const selected = aircraft.id === suggested ? ' selected' : '';
    return `<option value="${aircraft.id}"${selected}>${esc(aircraft.name + serial)}${discarded}</option>`;
  }

  // Aircraft do not switch autopilots: those that fly this one come first, then those without logs yet, then the others
  // (still offered: a flight controller can be replaced)
  function groupedByAutopilot(offered, autopilot) {
    const flown = aircraft => aircraft.autopilots || [];
    return [
      [`Flies ${autopilot}`, offered.filter(aircraft => flown(aircraft).includes(autopilot))],
      ['No logs yet', offered.filter(aircraft => !flown(aircraft).length)],
      ['Other autopilots', offered.filter(aircraft => flown(aircraft).length && !flown(aircraft).includes(autopilot))],
    ].filter(([, group]) => group.length);
  }

  function aircraftOptionsHtml(suggested, autopilot) {
    const optionsHtml = list => list.map(aircraft => optionHtml(aircraft, suggested)).join('');
    const offered = offeredAircraft(suggested);
    if (!autopilot) return optionsHtml(offered);
    const groupHtml = ([label, group]) => `<optgroup label="${esc(label)}">${optionsHtml(group)}</optgroup>`;
    return groupedByAutopilot(offered, autopilot).map(groupHtml).join('');
  }

  // ---- The dialog

  // A name needs an aircraft, a board too; only a recording can go back to automatic
  const needsAircraft = (kind, key) => kind === 'unlinked' || !!FleetShared.boardOf(key);

  function dialogHtml(kind, keys) {
    const isUnlinked = kind === 'unlinked';
    const word = (isUnlinked ? 'name' : 'row') + (keys.length === 1 ? '' : 's');
    const effect = isUnlinked ? 'The names become aliases; their board IDs link to the aircraft too.'
      : 'A board links every recording on it, now and in later uploads.';
    const autopilot = commonAutopilot(kind, keys);
    const isChoiceNeeded = keys.every(key => needsAircraft(kind, key));
    const noAircraft = isChoiceNeeded ? 'Choose aircraft' : 'Automatic / unresolved (recordings without a board)';
    const options = aircraftOptionsHtml(suggestedId(kind, keys), autopilot);
    const orderNote = autopilot ? `<p class="mute" style="margin:0">${esc(autopilot)} logs: aircraft that fly
      ${esc(autopilot)} are listed first.</p>` : '';
    return `<p style="margin:0">${keys.length} ticked ${word}. ${effect}</p>
      <label class="field">Aircraft<select name="drone">
        <option value="">${noAircraft}</option>${options}</select></label>
      ${orderNote}`;
  }

  // ---- Linking: one request after the other; the first refusal stops

  async function linkUnlinked(key, aircraftId, errorElement) {
    const entry = FleetUnlinked.entryOf(key);
    const names = entry.names?.length ? entry.names : [entry.name];
    for (const alias of names) {
      const body = {drone_id: aircraftId, alias};
      if (!await state.send('POST', '/api/admin/drone-aliases', body, errorElement)) return false;
    }
    for (const board of entry.board_ids || []) {  // so the link holds even if a name is later marked ambiguous
      if (!await linkBoard(board, aircraftId, errorElement)) return false;
    }
    return true;
  }

  const linkBoard = (board, aircraftId, errorElement) =>
    state.send('PUT', '/api/admin/drone-boards', {mcu_uid: board, drone_id: aircraftId}, errorElement);

  function linkShared(key, aircraftId, errorElement) {
    const board = FleetShared.boardOf(key);
    if (board) return linkBoard(board, aircraftId, errorElement);
    const {logId, aircraftId: idInLog} = FleetShared.logOf(key);
    return state.send('PUT', `/api/admin/logs/${logId}/aircraft/${idInLog}`, {drone_id: aircraftId}, errorElement);
  }

  async function linkAll(kind, keys, aircraftId, errorElement) {
    const link = kind === 'unlinked' ? linkUnlinked : linkShared;
    for (const key of keys) {
      if (!await link(key, aircraftId, errorElement)) return false;
    }
    return true;
  }

  function open(kind) {
    const keys = FleetTicks.keys(kind);
    if (!keys.length) return;
    actDialog('Link to aircraft', dialogHtml(kind, keys), 'Link', async errorElement => {
      const chosen = $('actBody').querySelector('[name=drone]').value;
      if (!chosen && keys.some(key => needsAircraft(kind, key))) {
        errorElement.textContent = 'Choose an aircraft.';
        return false;
      }
      const isLinked = await linkAll(kind, keys, chosen ? Number(chosen) : null, errorElement);
      if (isLinked) FleetTicks.forget(kind);
      await FleetPage.load();
      return isLinked;
    });
  }

  return {open};
})();
