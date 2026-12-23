// One table per shared name: a row per board (a choice links every recording on it) and per recording without one.
let sharedOpen = '';  // the shared name opened below its row (?sname=)
function renderShared() {
  $('sharedCount').textContent = String((data.ambiguous || []).length);
  const items = data.ambiguous || [];
  $('ambiguousNames').innerHTML = items.length ? `<table class="shared-list"><thead><tr><th>Name</th><th class="num">Recordings</th>
    <th class="num">Boards</th><th>Aircraft now</th></tr></thead><tbody>${items.map((item, i) => ambiguousHTML(item, i)).join('')}</tbody></table>`
    : '<p class="mute">No shared names marked ambiguous.</p>';
  $('excludedBoards').innerHTML = (data.excluded_boards || []).length ? `<h3>Boards not used for matching</h3>
    ${data.excluded_boards.map(b => `<span class="chip"><span class="mono">${esc(b.mcu_uid)}</span> · ${b.log_count} log${b.log_count === 1 ? '' : 's'}<button type="button" data-board="${esc(b.mcu_uid)}" class="allow" onclick="allowBoard(this.dataset.board)">Allow again</button></span>`).join('')}` : '';
  paintBars();
}
$('ambiguousNames').addEventListener('click', e => {
  const row = e.target.closest('tr.shared-row');
  if (!row || e.target.closest('a, button, input')) return;
  sharedOpen = sharedOpen === row.dataset.shared ? '' : row.dataset.shared;
  window.viewState.save(true);
  renderShared();
});
function sharedGroups(item) {
  const groups = [], byBoard = new Map();
  for (const r of item.recordings) {
    if (!r.mcu_uid) { groups.push({board: null, recs: [r]}); continue; }
    if (!byBoard.has(r.mcu_uid)) { const g = {board: r.mcu_uid, recs: []}; byBoard.set(r.mcu_uid, g); groups.push(g); }
    byBoard.get(r.mcu_uid).recs.push(r);
  }
  return groups;
}
const groupKey = g => g.board ? 'b:' + g.board : `r:${g.recs[0].log_id}:${g.recs[0].ac_id}`;
function ambiguousHTML(item, i) {
  const groups = sharedGroups(item), boards = groups.filter(g => g.board).length;
  const name = id => { const d = data.drones.find(x => x.id === id); return d ? esc(d.name) : '?'; };
  const now = g => {
    const ids = [...new Set(g.recs.map(r => r.drone_id))];
    if (ids.length > 1) return ids.map(id => id == null ? '<span class="mute">unresolved</span>'
      : `${name(id)} <span class="mute">(${g.recs.filter(r => r.drone_id === id).length})</span>`).join(', ');
    const id = ids[0];
    if (id == null) return '<span class="mute">Unresolved</span>';
    const how = g.recs.every(r => r.manual) ? 'by hand' : g.board && g.recs[0].board_drone_id === id ? 'by board' : '';
    return name(id) + (how ? ` <span class="mute">· ${how}</span>` : '');
  };
  const recs = g => {
    const r = g.recs[0];
    const more = g.recs.slice(1).map(x => x.log_name).join(', ');
    return `${g.recs.length} · <a href="/logs#log${r.log_id}">${esc(r.log_name.replace(/\.data$/, ''))}</a>${more ? ` <span class="mute" title="${esc(more)}">+${g.recs.length - 1}</span>` : ''}${!g.board && r.ac_id != null ? ` <span class="mute">(autopilot ${esc(r.ac_id)})</span>` : ''}`;
  };
  const linkable = g => g.board || g.recs[0].ac_id != null;
  const drones = [...new Set(item.recordings.map(r => r.drone_id))];
  const unresolved = item.recordings.filter(r => r.drone_id == null).length;
  const summary = [drones.filter(id => id != null).map(name).join(', '), unresolved ? `<span class="mute">${unresolved} unresolved</span>` : '']
    .filter(Boolean).join(' · ');
  const open = sharedOpen === item.name;
  return `<tr class="shared-row${open ? ' open' : ''}" data-shared="${esc(item.name)}" title="${open ? 'Close' : 'Show its boards and recordings'}">
    <td>${esc(item.name)}</td><td class="num">${item.recordings.length}</td><td class="num">${boards || '<span class="mute">—</span>'}</td>
    <td class="ellipsis">${summary}</td></tr>${open ? `<tr><td colspan="4" class="shared-detail">
    <div class="scroll"><table><thead><tr><th class="chk"></th><th>Board</th><th>Recordings</th><th>Aircraft now</th></tr></thead><tbody>
    ${groups.map(g => `<tr>${linkable(g) ? tickBox('shared', groupKey(g), g.board || g.recs[0].log_name) : '<td class="chk"></td>'}
      <td>${g.board ? `<span class="mono" title="${esc(g.board)}">${esc(g.board.slice(0, 8))}…</span>` : '<span class="mute">No board ID</span>'}</td>
      <td>${recs(g)}</td><td>${linkable(g) ? now(g) : '<span class="mute">No board or autopilot ID; cannot be assigned</span>'}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="shared-actions">${item.default_name
      ? '<span class="mute">An autopilot\'s default name: it stays shared. Link the board of each flight controller.</span>'
      : `<button type="button" class="sec" data-name="${esc(item.name)}" onclick="clearAmbiguous(this.dataset.name)"
      title="Normal name and folder matching resumes for this name">Remove ambiguous status…</button>`}</div></td></tr>` : ''}`;
}
function openMarkShared() {
  actDialog('Mark a name as shared', `<label class="field">Generic logged name<input name="name" required maxlength="80" autocomplete="off"></label>
    <p class="mute" style="margin:0">A shared name does not identify one aircraft: its alias and automatic aircraft links are removed. Explicit per-log assignments stay.</p>`,
    'Mark as shared', out => send('POST', '/api/admin/ambiguous-drone-names', {name: $('actBody').querySelector('[name=name]').value.trim()}, out));
}
function clearAmbiguous(name) {
  actDialog('Remove ambiguous status', `<p style="margin:0">Remove the ambiguous status of <b>${esc(name)}</b>? Normal name and folder matching resumes; a deleted alias is not restored.</p>`,
    'Remove status', out => send('DELETE', '/api/admin/ambiguous-drone-names', {name}, out));
}
function allowBoard(board) { send('POST', '/api/admin/drone-boards/allow', {mcu_uid: board}); }
