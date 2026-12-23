// The Shared names tab (administrators): names that several aircraft use in their logs. One row per name; a click opens
// its boards below it (a choice there links every recording on the board) and its recordings without a board.
// From fleet-state.js: FleetState, $. From fleet-ticks.js: FleetTicks. From the theme: esc, actDialog.
window.FleetShared = (() => {
  const state = FleetState;
  const NAMES_URL = '/api/admin/ambiguous-drone-names';
  const SHOWN_BOARD_CHARACTERS = 8;

  const mute = html => `<span class="mute">${html}</span>`;
  const isUnresolved = recording => recording.drone_id == null;
  const droneIds = recordings => [...new Set(recordings.map(recording => recording.drone_id))];

  function aircraftName(id) {
    const aircraft = state.data.drones.find(drone => drone.id === id);
    return aircraft ? esc(aircraft.name) : '?';
  }

  // ---- The rows below an opened name: {board, recordings}, one per board and one per recording without a board

  function groupsOf(item) {
    const groups = [];
    const groupOfBoard = new Map();
    for (const recording of item.recordings) {
      const board = recording.mcu_uid || null;
      if (board && groupOfBoard.has(board)) {
        groupOfBoard.get(board).recordings.push(recording);
        continue;
      }
      const group = {board, recordings: [recording]};
      groups.push(group);
      if (board) groupOfBoard.set(board, group);
    }
    return groups;
  }

  // ---- The keys of the ticks: b:<board> or r:<log>:<aircraft in the log>

  const boardKey = board => `b:${board}`;
  const recordingKey = recording => `r:${recording.log_id}:${recording.ac_id}`;
  const keyOf = ({board, recordings}) => board ? boardKey(board) : recordingKey(recordings[0]);

  // The board of a key, or null
  const boardOf = key => key.startsWith('b:') ? key.slice(2) : null;

  // The log and the aircraft in it, of the key of a recording
  function logOf(key) {
    const [, logId, aircraftId] = key.split(':');
    return {logId, aircraftId};
  }

  // Of every shared name
  function recordingsOf(key) {
    const recordings = state.data.ambiguous.flatMap(item => item.recordings);
    const board = boardOf(key);
    if (board) return recordings.filter(recording => recording.mcu_uid === board);
    return recordings.filter(recording => recordingKey(recording) === key);
  }

  // ---- An opened name

  const isLinkable = ({board, recordings}) => !!board || recordings[0].ac_id != null;

  // Also of the names that are closed
  function forgetMissingTicks(items) {
    const keys = new Set(items.flatMap(groupsOf).filter(isLinkable).map(keyOf));
    FleetTicks.forgetMissing('shared', key => keys.has(key));
  }

  // Who linked the only aircraft of a group
  function linkedBy({board, recordings}) {
    if (recordings.every(recording => recording.manual)) return 'by hand';
    const isByBoard = board && recordings[0].board_drone_id === recordings[0].drone_id;
    return isByBoard ? 'by board' : '';
  }

  // One of several aircraft that share a board
  function partHtml(id, recordings) {
    if (id == null) return mute('unresolved');
    const count = recordings.filter(recording => recording.drone_id === id).length;
    return `${aircraftName(id)} ${mute(`(${count})`)}`;
  }

  function aircraftNowHtml(group) {
    const {recordings} = group;
    const ids = droneIds(recordings);
    if (ids.length > 1) return ids.map(id => partHtml(id, recordings)).join(', ');
    if (ids[0] == null) return mute('Unresolved');
    const how = linkedBy(group);
    return aircraftName(ids[0]) + (how ? ` ${mute(`· ${how}`)}` : '');
  }

  function recordingsHtml({board, recordings}) {
    const [first, ...others] = recordings;
    const otherNames = esc(others.map(recording => recording.log_name).join(', '));
    const more = others.length ? ` <span class="mute" title="${otherNames}">+${others.length}</span>` : '';
    const autopilot = !board && first.ac_id != null ? ` ${mute(`(autopilot ${esc(first.ac_id)})`)}` : '';
    const name = esc(first.log_name.replace(/\.data$/, ''));
    return `${recordings.length} · <a href="/logs#log${first.log_id}">${name}</a>${more}${autopilot}`;
  }

  function boardHtml(board) {
    if (!board) return mute('No board ID');
    return `<span class="mono" title="${esc(board)}">${esc(board.slice(0, SHOWN_BOARD_CHARACTERS))}…</span>`;
  }

  function groupHtml(group) {
    const {board, recordings} = group;
    const canLink = isLinkable(group);
    const tick = canLink ? FleetTicks.cellHtml('shared', keyOf(group), board || recordings[0].log_name)
      : '<td class="chk"></td>';
    const now = canLink ? aircraftNowHtml(group) : mute('No board or autopilot ID; cannot be assigned');
    return `<tr>${tick}
      <td>${boardHtml(board)}</td>
      <td>${recordingsHtml(group)}</td>
      <td>${now}</td></tr>`;
  }

  function actionsHtml(item) {
    if (item.default_name) {
      return mute('An autopilot\'s default name: it stays shared. Link the board of each flight controller.');
    }
    return `<button type="button" class="sec" data-name="${esc(item.name)}"
      onclick="FleetShared.openUnmark(this.dataset.name)"
      title="Normal name and folder matching resumes for this name">Remove ambiguous status…</button>`;
  }

  const detailHtml = (item, groups) => `<tr><td colspan="4" class="shared-detail">
    <div class="scroll"><table>
      <thead><tr><th class="chk"></th><th>Board</th><th>Recordings</th><th>Aircraft now</th></tr></thead>
      <tbody>${groups.map(groupHtml).join('')}</tbody>
    </table></div>
    <div class="shared-actions">${actionsHtml(item)}</div></td></tr>`;

  // ---- The list of names

  function summaryHtml(item) {
    const names = droneIds(item.recordings).filter(id => id != null).map(aircraftName).join(', ');
    const unresolvedCount = item.recordings.filter(isUnresolved).length;
    const unresolved = unresolvedCount ? mute(`${unresolvedCount} unresolved`) : '';
    return [names, unresolved].filter(Boolean).join(' · ');
  }

  function nameHtml(item) {
    const isOpen = state.openSharedName === item.name;
    const groups = groupsOf(item);
    const boardCount = groups.filter(group => group.board).length;
    return `<tr class="shared-row${isOpen ? ' open' : ''}" data-shared="${esc(item.name)}"
        title="${isOpen ? 'Close' : 'Show its boards and recordings'}">
      <td>${esc(item.name)}</td>
      <td class="num">${item.recordings.length}</td>
      <td class="num">${boardCount || mute('—')}</td>
      <td class="ellipsis">${summaryHtml(item)}</td></tr>${isOpen ? detailHtml(item, groups) : ''}`;
  }

  const listHtml = items => `<table class="shared-list">
    <thead><tr><th>Name</th><th class="num">Recordings</th><th class="num">Boards</th><th>Aircraft now</th></tr></thead>
    <tbody>${items.map(nameHtml).join('')}</tbody></table>`;

  function excludedBoardHtml({mcu_uid: board, log_count: count}) {
    return `<span class="chip"><span class="mono">${esc(board)}</span> · ${count} log${count === 1 ? '' : 's'}<button
      type="button" data-board="${esc(board)}" class="allow"
      onclick="FleetShared.allowBoard(this.dataset.board)">Allow again</button></span>`;
  }

  function render() {
    const items = state.data.ambiguous || [];
    const excluded = state.data.excluded_boards || [];
    forgetMissingTicks(items);
    $('sharedCount').textContent = String(items.length);
    $('ambiguousNames').innerHTML = items.length ? listHtml(items)
      : '<p class="mute">No shared names marked ambiguous.</p>';
    $('excludedBoards').innerHTML = excluded.length
      ? `<h3>Boards not used for matching</h3> ${excluded.map(excludedBoardHtml).join('')}` : '';
    FleetTicks.paintBars();
  }

  $('ambiguousNames').addEventListener('click', event => {
    const row = event.target.closest('tr.shared-row');
    if (!row || event.target.closest('a, button, input')) return;
    const name = row.dataset.shared;
    state.openSharedName = state.openSharedName === name ? '' : name;
    state.saveUrl(true);
    render();
  });

  // ---- Which names are shared, and which boards are used

  function openMark() {
    const fields = `<label class="field">Generic logged name<input name="name" required maxlength="80"
        autocomplete="off"></label>
      <p class="mute" style="margin:0">A shared name does not identify one aircraft: its alias and automatic aircraft
        links are removed. Explicit per-log assignments stay.</p>`;
    const nameField = () => $('actBody').querySelector('[name=name]');
    actDialog('Mark a name as shared', fields, 'Mark as shared', errorElement =>
      state.sendAndReload('POST', NAMES_URL, {name: nameField().value.trim()}, errorElement));
  }

  function openUnmark(name) {
    const question = `<p style="margin:0">Remove the ambiguous status of <b>${esc(name)}</b>? Normal name and folder
      matching resumes; a deleted alias is not restored.</p>`;
    actDialog('Remove ambiguous status', question, 'Remove status',
      errorElement => state.sendAndReload('DELETE', NAMES_URL, {name}, errorElement));
  }

  const allowBoard = board => state.sendAndReload('POST', '/api/admin/drone-boards/allow', {mcu_uid: board});

  return {allowBoard, boardOf, logOf, openMark, openUnmark, recordingsOf, render};
})();
