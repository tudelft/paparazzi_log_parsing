// Setting changes, messages and software versions.

// Setting changes and messages: the shared pager, 20 rows per page by default as on every list
const listPages = {changes: 0, msgs: 0};
let listSize = window.viewState.ROW_SIZES[0];
function pageRows(rows, key) {
  listPages[key] = Math.min(listPages[key], Math.max(0, Math.ceil(rows.length / listSize) - 1));
  const start = listPages[key] * listSize;
  window.viewState.rowsPager($(key + 'Pager'), listPages[key], listSize, rows.length, n => { listPages[key] = n; renderLists(); },
    s => { listSize = s; listPages.changes = listPages.msgs = 0; renderLists(); });
  return rows.slice(start, start + listSize);
}
// Messages and setting changes merged from the flight's other recording (SD or GCS log) say where they come from.
// A setting's value: its name when the setting has named values (parser 1.21.0; the number on hover), else the number.
const settingValue = (c, k) => c[k + '_name'] != null ? `<span title="${esc(c[k + '_value'])}">${esc(c[k + '_name'])}</span>` : esc(c[k + '_value']);
const settingText = (c, k) => c[k + '_name'] ?? c[k + '_value'] ?? '';
const fromLog = x => x.log ? ` <span class="mute" title="Only in the ${esc(x.log)} of this flight">(${esc(x.log)})</span>` : '';
function renderLists() {
  const t0 = D.takeoff_time_s, t1 = D.landing_time_s ?? Infinity;
  const inFlight = t => t >= t0 && t <= t1;
  const near = t => t >= t0 - 30 && t <= t1 + 30;
  const allC = $('allChanges').checked, allM = $('allMsgs').checked;

  const reports = [...D.setting_changes, ...(D.invalid_setting_reports || []).map(r => ({...r, idx:r.index}))]
    .sort((a, b) => a.time_s - b.time_s);
  const ch = reports.filter(c => allC || inFlight(c.time_s));
  $('settingsBadge').textContent = reports.filter(c => inFlight(c.time_s)).length;
  $('changeCount').textContent = `${ch.length} of ${reports.length} changes / invalid reports`;
  $('changes').innerHTML = pageRows(ch, 'changes').map(c => `<tr class="${inFlight(c.time_s) ? '' : 'out'}"><td class="mono">${rel(c.time_s)}</td><td>${esc(c.var || 'setting')} <span class="mute">#${c.idx}</span>${fromLog(c)}</td>
    <td class="mono">${settingValue(c, 'from')}</td><td class="mono">${c.invalid_value ? 'Invalid value (' + esc(c.invalid_value) + ')' : settingValue(c, 'to')}</td><td>${inFlight(c.time_s) ? '<span class="tag">in flight</span>' : ''}</td></tr>`).join('')
    || '<tr><td colspan="5" class="mute">No setting changed during this flight.</td></tr>';

  const levels = MessageLevel.KINDS[$('msgLevel').value] || MessageLevel.KINDS.all;
  const ms = D.info_messages.filter(m => (allM || near(m.time_s)) && levels.includes(MessageLevel.of(m.text).kind));
  $('messagesBadge').textContent = D.info_messages.filter(m => near(m.time_s)).length;
  $('msgCount').textContent = `${ms.length} of ${D.info_messages.length}`;
  $('msgs').innerHTML = pageRows(ms, 'msgs').map(m => [m, MessageLevel.of(m.text)]).map(([m, l]) => `<tr class="${inFlight(m.time_s) ? '' : 'out'} ${l.kind}"><td class="mono" style="white-space:nowrap">${rel(m.time_s)}</td><td>${l.kind === 'message' ? '' : MessageLevel.tagHtml(l)}${esc(l.text)}${fromLog(m)}</td></tr>`).join('')
    || '<tr><td colspan="2" class="mute">No messages around this flight.</td></tr>';
}

function softwareVersion(raw) {
  const match = String(raw).match(/^(\d+)\s+(.+)$/);
  if (!match) return `<div class="mono">${esc(raw)}</div>`;
  const code = Number(match[1]);
  const version = `${Math.floor(code / 10000)}.${Math.floor(code / 100) % 100}.${code % 100}`;
  const description = match[2].replace(/^"(.*)"$/, '$1');
  const git = description.match(/^(.*)-(\d+|none)-g([0-9a-f]{7,40})(-dirty)?$/i);
  const dirty = description.endsWith('-dirty');
  // Parser 1.9.0+: the full hash, build time and board ID when the firmware sends them; the resolved
  // commit and repository when the GitHub lookup found it.
  const fw = ((D.timing || {}).firmware || []).find(f => f.raw === raw) || {};
  const repo = /^[\w.-]+\/[\w.-]+$/.test(fw.repository || '') ? fw.repository : 'paparazzi/paparazzi';
  const link = (path, text) => `<a href="https://github.com/${repo}/${path}" target="_blank" rel="noopener">${esc(text)}</a>`;
  const commit = fw.commit || fw.sha1 || (git && git[3]);
  const commitLink = commit && `<span title="${esc(commit)}">${link('commit/' + commit, commit.slice(0, 10))}</span>`;
  const build = [fw.build_time_utc && `Built ${esc(fmtTime(fw.build_time_utc))}`,
    fw.mcu_uid && `Board ID <span class="mono" title="Unique ID of the autopilot board">${esc(fw.mcu_uid)}</span>`].filter(Boolean);
  return `<div style="margin-bottom:12px">
    <div><strong>Paparazzi ${esc(version)}</strong>${dirty ? ' <span class="tag uncertain">Local changes (dirty)</span>' : ''}</div>
    <div class="mono">${esc(description)}</div>
    ${git ? `<div>${commitLink} · based on ${link('tree/' + encodeURIComponent(git[1]), git[1])}
      ${git[2] !== 'none' ? ` · ${esc(git[2])} commits after tag` : ' · commit distance not recorded'}</div>`
      : commitLink ? `<div>${commitLink}</div>` : ''}
    ${build.length ? `<div class="mute">${build.join(' · ')}</div>` : ''}
    ${dirty ? '<div class="mute">The working tree had local changes; the linked commit does not include those changes.</div>' : ''}
    <details><summary>Raw version message</summary><code>${esc(raw)}</code></details>
  </div>`;
}

function renderMisc() {
  // Item and answer: the airframe description when known, else the logged "key: answer" split at the first colon.
  const checks = D.preflight_checks.map(m => {
    const [key, ...rest] = m.checklist_label ? [m.checklist_label] : m.text.split(': ');
    return {m, item: key, answer: m.checklist_label ? m.checklist_value : rest.join(': ')};
  });
  $('checksBadge').textContent = checks.length || '';
  $('checksCount').textContent = checks.length ? `· ${checks.length}` : '';
  $('pfc').innerHTML = checks.map(({m, item, answer}) => `<tr><td class="mono" style="white-space:nowrap" title="${esc(m.utc ? fmtTime(m.utc) : '')}">${rel(m.time_s)}</td>
      <td title="${esc((m.checklist_help ? m.checklist_help + '\n\n' : '') + 'Logged: ' + m.text)}">${m.checklist_help
        ? `<span class="has-help">${esc(item)}</span>` : esc(item)}${m.checklist_optional
        ? ' <span class="mute" style="font-size:12px">optional</span>' : ''}</td>
      <td>${window.checklistAnswerHTML(answer, m.text, m.checklist_label ? !!m.checklist_optional : undefined)}</td></tr>`).join('')
    || '<tr><td colspan="3" class="mute">No checklist items recorded in this log.</td></tr>';
  const note = D.autopilot_versions_from_gcs
    ? '<div class="mute">The aircraft did not send AUTOPILOT_VERSION; this is the Paparazzi version from the GCS log header.</div>'
    : '';
  $('versions').innerHTML = (D.autopilot_versions.map(softwareVersion).join('') + note)
    || '<span class="mute">No autopilot version recorded in this log.</span>';
}
