const droneLabel = d => d.name + (d.unique_id ? ' (' + d.unique_id + ')' : '');

// Link to aircraft…: the ticked unlinked names (aliases + their boards) or shared-name boards/recordings.
function openLink(kind) {
  const keys = [...ticks[kind]];
  if (!keys.length) return;
  let preferred = '';
  if (kind === 'unlinked') {
    const cands = keys.map(k => (data.unlinked[+k].candidates || []).map(c => c.id).join(','));
    if (cands.every(c => c && c === cands[0] && !c.includes(','))) preferred = +cands[0];
  }
  const boardsOnly = kind === 'shared' && keys.every(k => k.startsWith('b:'));
  // Aircraft do not switch autopilots: with one autopilot among the ticked rows, the aircraft that fly it come first,
  // then those without logs yet, then the others (still offered: a flight controller can be replaced).
  const recs = data.ambiguous.flatMap(a => a.recordings);
  const families = new Set(keys.flatMap(k => kind === 'unlinked' ? data.unlinked[+k].autopilots || []
    : k.startsWith('b:') ? recs.filter(r => r.mcu_uid === k.slice(2)).map(r => r.autopilot)
    : recs.filter(r => `r:${r.log_id}:${r.ac_id}` === k).map(r => r.autopilot)).filter(Boolean));
  const family = families.size === 1 ? [...families][0] : null;
  const option = d => `<option value="${d.id}"${d.id === preferred ? ' selected' : ''}>${esc(droneLabel(d))}${d.status === 'Discard' ? ' · Discard' : ''}</option>`;
  // Discarded aircraft are not offered for new links (the suggested one still is)
  const sorted = data.drones.filter(d => d.status !== 'Discard' || d.id === preferred)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}));
  const groups = family ? [[`Flies ${family}`, sorted.filter(d => (d.autopilots || []).includes(family))],
    ['No logs yet', sorted.filter(d => !(d.autopilots || []).length)],
    ['Other autopilots', sorted.filter(d => (d.autopilots || []).length && !d.autopilots.includes(family))]] : null;
  const options = (kind === 'shared' && !boardsOnly ? '<option value="">Automatic / unresolved (recordings without a board)</option>' : '<option value="">Choose aircraft</option>')
    + (groups ? groups.filter(([, ds]) => ds.length).map(([label, ds]) => `<optgroup label="${esc(label)}">${ds.map(option).join('')}</optgroup>`).join('')
      : sorted.map(option).join(''));
  actDialog('Link to aircraft', `<p style="margin:0">${keys.length} ticked ${kind === 'unlinked' ? (keys.length === 1 ? 'name' : 'names') : (keys.length === 1 ? 'row' : 'rows')}.
    ${kind === 'unlinked' ? 'The names become aliases; their board IDs link to the aircraft too.' : 'A board links every recording on it, now and in later uploads.'}</p>
    <label class="field">Aircraft<select name="drone">${options}</select></label>${family ? `<p class="mute" style="margin:0">${esc(family)} logs: aircraft that fly ${esc(family)} are listed first.</p>` : ''}`, 'Link', async out => {
    const value = $('actBody').querySelector('[name=drone]').value;
    if (!value && (kind === 'unlinked' || keys.some(k => k.startsWith('b:')))) { out.textContent = 'Choose an aircraft.'; return false; }
    for (const key of keys) {
      if (kind === 'unlinked') {
        const e = data.unlinked[+key];
        for (const alias of (e.names && e.names.length) ? e.names : [e.name])
          if (!await send('POST', '/api/admin/drone-aliases', {drone_id: +value, alias}, out, false)) return finish(false);
        for (const board of e.board_ids || [])  // so the link holds even if a name is later marked ambiguous
          if (!await send('PUT', '/api/admin/drone-boards', {mcu_uid: board, drone_id: +value}, out, false)) return finish(false);
      } else if (key.startsWith('b:')) {
        if (!await send('PUT', '/api/admin/drone-boards', {mcu_uid: key.slice(2), drone_id: +value}, out, false)) return finish(false);
      } else {
        const [, logId, acId] = key.split(':');
        if (!await send('PUT', `/api/admin/logs/${logId}/aircraft/${acId}`, {drone_id: value ? +value : null}, out, false)) return finish(false);
      }
    }
    ticks[kind].clear();
    return finish(true);
  });
  async function finish(ok) { await load(); return ok; }
}
