// The Unlinked names tab (administrators): names in logs that belong to no aircraft yet. The key of a tick is
// the board of the entry, as the server has one entry per board; else its name.
// From fleet-state.js: FleetState, $. From fleet-ticks.js: FleetTicks. From the theme: esc.
window.FleetUnlinked = (() => {
  const state = FleetState;
  const HEADERS = ['Name in log', 'Board id', 'Seen', 'Upload folder', 'Folder hint'];

  // The names of a board may change while it is ticked, for example when only some could be linked
  function keyOf({name, board_ids: boards}) {
    return boards?.length === 1 ? `b:${boards[0]}` : `n:${name.toLowerCase()}`;
  }

  const entryOf = key => state.data.unlinked.find(entry => keyOf(entry) === key);

  function matches({name, names, board_ids: boards}, search) {
    return !search || [name, ...(names || []), ...(boards || [])].join(' ').toLowerCase().includes(search);
  }

  function hintHtml(candidates) {
    const names = esc(candidates.map(aircraft => aircraft.name).join(', '));
    return candidates.length > 1 ? `${names} — pick one` : names;
  }

  function rowHtml(entry) {
    const otherNames = (entry.names || []).filter(name => name !== entry.name);
    const also = otherNames.length ? `<div class="mute">also ${esc(otherNames.join(', '))}</div>` : '';
    const folders = esc((entry.folders || []).join(', '));
    return `<tr>${FleetTicks.cellHtml('unlinked', keyOf(entry), entry.name)}
      <td>${esc(entry.name)}${also}</td>
      <td class="mono">${esc((entry.board_ids || []).join(', '))}</td>
      <td>${entry.count}×</td>
      <td><span class="folder-list" title="${folders}">${folders}</span></td>
      <td class="mute">${hintHtml(entry.candidates || [])}</td></tr>`;
  }

  function render() {
    const entries = state.data.unlinked;
    const search = $('unlinkedQ').value.trim().toLowerCase();
    FleetTicks.forgetMissing('unlinked', entryOf);
    const rows = entries.filter(entry => matches(entry, search)).map(rowHtml).join('');
    $('unlinkedCount').textContent = String(entries.length);
    $('unlinkedHead').innerHTML =
      `<tr><th class="chk"></th>${HEADERS.map(header => `<th>${header}</th>`).join('')}</tr>`;
    $('unlinked').innerHTML = rows
      || `<tr><td colspan="${HEADERS.length + 1}" class="mute">Nothing matches the filter.</td></tr>`;
    FleetTicks.paintBars();
  }

  return {entryOf, render};
})();
