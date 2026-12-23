// Link to aircraft…: links what is ticked under Unlinked names (the names become aliases, their boards are linked too)
// or Shared names (boards, and recordings without one).
// From fleet-state.js: FleetState, $. From fleet-ticks.js: FleetTicks. From fleet-unlinked.js: FleetUnlinked.
// From fleet-shared.js: FleetShared. From fleet-aircraft-picker.js: FleetAircraftPicker. From fleet-page.js: FleetPage.
// From the theme: esc, actDialog.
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

  function toOption(aircraft) {
    const serial = aircraft.unique_id ? ` (${aircraft.unique_id})` : '';
    const discarded = aircraft.status === 'Discard' ? ' · Discard' : '';
    return {id: aircraft.id, text: aircraft.name + serial + discarded};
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

  // The groups of the picker; a recording without a board can also go back to automatic (id null)
  function optionGroups(suggested, autopilot, isChoiceNeeded) {
    const offered = offeredAircraft(suggested);
    const grouped = autopilot ? groupedByAutopilot(offered, autopilot) : [['', offered]];
    const groups = grouped.map(([label, group]) => ({label, options: group.map(toOption)}));
    if (isChoiceNeeded) return groups;
    return [{label: '', options: [{id: null, text: 'Automatic / unresolved (recordings without a board)'}]}, ...groups];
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
    const orderNote = autopilot ? `<p class="mute" style="margin:0">${esc(autopilot)} logs: aircraft that fly
      ${esc(autopilot)} are listed first.</p>` : '';
    return `<p style="margin:0">${keys.length} ticked ${word}. ${effect}</p>
      <div class="field"><span>Aircraft</span><div id="linkAircraft"></div></div>
      ${orderNote}
      <div id="linkProgress" class="link-progress" role="status" hidden><progress></progress>
        <span class="mute"></span></div>`;
  }

  // ---- The requests that link a ticked row: {method, url, body}, still without the aircraft

  const boardLink = board => ({method: 'PUT', url: '/api/admin/drone-boards', body: {mcu_uid: board}});

  function unlinkedLinks(key) {
    const entry = FleetUnlinked.entryOf(key);
    const names = entry.names?.length ? entry.names : [entry.name];
    return [
      ...names.map(alias => ({method: 'POST', url: '/api/admin/drone-aliases', body: {alias}})),
      ...(entry.board_ids || []).map(boardLink),  // so the link holds even if a name is later marked ambiguous
    ];
  }

  function sharedLink(key) {
    const board = FleetShared.boardOf(key);
    if (board) return boardLink(board);
    const {logId, aircraftId: idInLog} = FleetShared.logOf(key);
    return {method: 'PUT', url: `/api/admin/logs/${logId}/aircraft/${idInLog}`, body: {}};
  }

  // doneCount of total requests are done; one request has no steps to show, so its bar only moves
  function showProgress(text, doneCount, total) {
    const box = $('linkProgress');
    const bar = box.querySelector('progress');
    box.hidden = false;
    box.querySelector('span').textContent = text;
    if (total > 1) Object.assign(bar, {max: total, value: doneCount});
    else bar.removeAttribute('value');
  }

  // One after the other; the first refusal stops. What is linked leaves the list, so Link again does only the rest.
  async function linkAll(links, aircraftId, errorElement) {
    const total = links.length;
    while (links.length) {
      const doneCount = total - links.length;
      showProgress(total > 1 ? `Linking ${doneCount + 1} of ${total}…` : 'Linking…', doneCount, total);
      const {method, url, body} = links[0];
      if (!await state.send(method, url, {drone_id: aircraftId, ...body}, errorElement)) return false;
      links.shift();
    }
    return true;
  }

  function open(kind) {
    const keys = FleetTicks.keys(kind);
    if (!keys.length) return;
    // Made now: the dialog links what was ticked when it opened, also when the list changes behind it
    const links = keys.flatMap(kind === 'unlinked' ? unlinkedLinks : sharedLink);
    const isChoiceNeeded = keys.some(key => needsAircraft(kind, key));
    let picker = null;

    async function link(errorElement) {
      const aircraftId = picker.value();
      if (aircraftId === undefined || (aircraftId === null && isChoiceNeeded)) {
        errorElement.textContent = 'Choose an aircraft.';
        return false;
      }
      errorElement.textContent = '';
      picker.setDisabled(true);
      const isLinked = await linkAll(links, aircraftId, errorElement);
      if (isLinked) FleetTicks.forget(kind);
      showProgress('Updating the list…');
      await FleetPage.load();
      $('linkProgress').hidden = true;
      picker.setDisabled(false);
      return isLinked;
    }

    actDialog('Link to aircraft', dialogHtml(kind, keys), 'Link', link);
    const suggested = suggestedId(kind, keys);
    picker = FleetAircraftPicker.create($('linkAircraft'), {
      groups: optionGroups(suggested, commonAutopilot(kind, keys), isChoiceNeeded),
      chosenId: suggested ?? (isChoiceNeeded ? undefined : null),
      placeholder: 'Search name or serial…',
    });
    $('linkAircraft').querySelector('input').focus();
  }

  return {open};
})();
