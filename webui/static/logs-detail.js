// Full hash, build time and board ID from AUTOPILOT_VERSION (parser 1.9.0+, when the firmware sends them).
function firmwareBuildHTML(timing, acId) {
  const builds = ((timing || {}).firmware || []).filter(f => f.ac_id === acId && (f.sha1 || f.build_time_utc || f.mcu_uid));
  return builds.length ? `<span class="mute">Firmware build</span><span>${builds.map(f => [
    f.sha1 && `<span class="mono" title="${esc(f.sha1)}">${esc(f.sha1.slice(0, 10))}</span>`,
    f.build_time_utc && 'built ' + esc(Times.dateTime(f.build_time_utc, {seconds: true, label: true})),
    f.mcu_uid && `board <span class="mono">${esc(f.mcu_uid)}</span>`].filter(Boolean).join(' · ')).join('<br>')}</span>` : '';
}
async function loadDetail(id) {
  const l = await fetch('/api/logs/' + id).then(r => r.json());
  l.can_edit_project = !!me?.is_admin;  // PUT /api/logs/<id>/project is admin-only
  logDetails.set(id, l);
  const projectName = (projects.find(p => p.id === l.project_id) || {}).name || l.project_name || '';
  const projectValue = projectName ? esc(projectName) : '<span class="mute">No project</span>';
  let h = `<div class="kv"><span class="mute">SHA-256</span><span class="mono">${l.sha256}</span>
    ${l.can_edit_project ? `<span class="mute edit-key" data-edit-log="${id}" data-edit-field="project" title="Click to change">Project</span><span class="edit-val" data-edit-log="${id}" data-edit-field="project" title="Click to change">${projectValue}</span>`
      : `<span class="mute">Project</span><span>${projectValue}</span>`}
    <span class="mute">Log period</span><span>${esc(Times.dateTime(l.first_data_utc, {seconds: true, label: true}))} → ${esc(Times.dateTime(l.end_utc, {seconds: true, label: true}))} (${fmtDur(l.duration_s)})</span>
    ${l.timing ? `<span class="mute">Timing</span><span>${esc(l.timing.source)} · original start: ${esc(Times.dateTime(l.timing.original_start_utc, {seconds: true, label: true}) || 'unknown')}
      · effective start: ${esc(Times.dateTime(l.timing.effective_start_utc, {seconds: true, label: true}) || 'unknown')}
      ${l.timing.correction_s != null ? ' · parser correction: ' + esc(l.timing.correction_s) + ' s' : ''}
      ${l.timing.warning ? '<br>' + esc(l.timing.warning) : ''}${timingEvidenceHTML(l.timing)}</span>` : ''}
    ${dateField(l)}
    <span class="mute">Uploaded</span><span>${esc(Times.dateTime(l.uploaded_at, {seconds: true, label: true}))}${l.uploaded_by_name ? ' by ' + esc(l.uploaded_by_name) : ''}${(l.co_uploaders || []).map(c =>
      `<br>also uploaded by ${esc(c.name)} · ${esc(Times.dateTime(c.uploaded_at, {seconds: true, label: true}))}`).join('')}</span>
    <span class="mute">Parsed</span><span>${esc(Times.dateTime(l.parsed_at, {seconds: true, label: true}) || '-')} with ${esc(l.parser_name || '')} ${esc(l.parser_version || '-')} (${l.parse_seconds ?? '-'} s)</span></div>`;
  for (const a of l.aircraft) {
    h += `<h4>${esc(a.drone_name || a.name)} ${a.simulation?.detected ? '<span class="badge">Simulation</span>' : ''}<span class="mute">${a.drone_uid ? esc(a.drone_uid) + ' · ' : ''}AC ${a.ac_id}${a.drone_name && a.drone_name !== a.name ? ' · logged as ' + esc(a.name) : ''}</span></h4>
      <div class="kv"><span class="mute">PIC / PAC / GCS</span><span>${esc(a.pic)} / ${esc(a.pac)} / ${esc(a.gcs)}</span>
      <span class="mute">Goal</span><span>${esc(a.goal)}</span>
      <span class="mute">Autopilot</span><span class="mono">${esc((a.autopilot_versions || []).join(', '))}${a.autopilot_versions_from_gcs ? '</span> <span class="mute">from GCS log' : ''}</span>${firmwareBuildHTML(l.timing, a.ac_id)}</div>
      <table><thead><tr><th>Flight</th><th>${Times.head('Takeoff')}</th><th>Duration</th><th>Flown</th><th>Project</th><th>Takeoff location</th><th>Landing location</th><th>Battery</th><th>Path</th></tr></thead><tbody>
      ${a.flights.map(f => `<tr><td><a href="/flight/${f.id}" onclick="event.stopPropagation()" title="Open the flight page (flight number ${f.id})">Flight ${f.idx}</a>${window.copyButton(f.id, `flight number ${f.id}`)}</td><td>${esc(Times.dateTime(f.takeoff_utc, {seconds: true}))}</td><td>${fmtDur(f.duration_s)}</td><td>${fmtDist(f.distance_m)}</td>
        <td>${esc(f.project_name || '')}</td>
        <td class="mono">${f.takeoff_lat != null ? f.takeoff_lat.toFixed(5) + ', ' + f.takeoff_lon.toFixed(5) : ''}</td>
        <td class="mono">${f.landing_lat != null ? f.landing_lat.toFixed(5) + ', ' + f.landing_lon.toFixed(5) : ''}</td>
        <td>${f.takeoff_voltage_v != null ? f.takeoff_voltage_v.toFixed(1) : '?'} → ${f.landing_voltage_v != null ? f.landing_voltage_v.toFixed(1) : '?'} V</td>
        <td><a href="/api/flights/${f.id}/path" target="_blank" onclick="event.stopPropagation()">${f.num_points} pts</a></td></tr>`).join('')}
      </tbody></table>`;
    if (a.setting_changes.length) {
      // Collapsed: a log can hold thousands (the parameter dump at start); 50 rows when opened, then Show all
      const changes = a.setting_changes, inFlight = changes.filter(c => c.in_flight).length, LIMIT = 50;
      h += `<details class="settings-changes" onclick="event.stopPropagation()"><summary>Settings changed from default <span class="mute">(${changes.length}${inFlight ? `, ${inFlight} in flight` : ''})</span></summary>
        <table><thead><tr><th>${Times.head('Time')}</th><th>Setting</th><th>From</th><th>To</th><th>In flight</th></tr></thead><tbody>
        ${changes.map((c, i) => `<tr${i >= LIMIT ? ' class="more" hidden' : ''}><td>${esc(Times.dateTime(c.utc, {seconds: true}))}</td><td>${esc(c.var || 'setting')} <span class="mute">#${c.idx}</span></td><td${c.from_name != null ? ` title="${esc(c.from_value)}"` : ''}>${esc(c.from_name ?? c.from_value)}</td><td${c.to_name != null ? ` title="${esc(c.to_value)}"` : ''}>${esc(c.to_name ?? c.to_value)}</td><td>${c.in_flight ? 'yes' : ''}</td></tr>`).join('')}</tbody></table>
        ${changes.length > LIMIT ? `<button type="button" class="sec" onclick="event.stopPropagation(); this.previousElementSibling.querySelectorAll('tr.more').forEach(r => { r.hidden = false; }); this.remove()">Show all ${changes.length}</button>` : ''}
        <p class="mute" style="font-size:12px;margin:6px 0 0">The flight page's Settings tab shows the changes of one flight.</p></details>`;
    }
    const pfc = a.preflight_checks || [];
    if (pfc.length) h += `<h4>Pre-flight checks</h4><table><tbody>${pfc.map(m =>
      `<tr><td class="mono" style="white-space:nowrap">${esc(m.utc || (m.time_s == null ? '' : m.time_s + ' s'))}</td><td>${window.preflightCheckHTML(m)}</td></tr>`).join('')}</tbody></table>`;
    h += `<div class="actions"><a href="/api/aircraft/${a.id}/config" target="_blank" onclick="event.stopPropagation()">Flight plan / settings / airframe JSON</a></div>`;
  }
  h += `<div class="actions">
    <button type="button" class="sec" onclick="event.stopPropagation(); openLogFiles(${id})">Additional files</button>
    <a class="btn sec" href="/api/logs/${id}/download" onclick="event.stopPropagation()">Download ${downloadLabel(l.log_type)}</a>
    <span data-zip-log="${id}" style="display:contents"></span>
    ${l.has_log ? window.MatlabExport.button([{log_id: id, log_type: l.log_type, log_name: l.name,
      flights: l.aircraft.reduce((n, a) => n + a.flights.length, 0)}], 'sec') : ''}
    <span style="flex:1"></span>
    ${l.can_edit_project || (l.can_edit_date && (!l.date_ok || l.date_override || l.date_estimated)) ? `<button type="button" class="sec" onclick="event.stopPropagation(); openEditLog(${id})">Edit log</button>` : ''}
    <span class="menu-wrap" onclick="event.stopPropagation()"><button type="button" class="sec" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for log ${id}" title="Rare actions">⋯</button>
      <div class="menu-pop" role="menu" hidden>
        <button type="button" class="ext-item" role="menuitem" onclick="reparse(${id})">Re-parse</button>
        ${!l.can_delete ? '' : l.kept_until && !me?.is_admin
          ? `<button type="button" class="ext-item" role="menuitem" disabled title="Kept until ${esc(l.kept_until)}. Flight records are kept for the retention period (EU 2019/947: 3 years); an administrator can hide its flights in the Logbook, or delete it with a reason">Delete log…</button>`
          : `<button type="button" class="ext-item danger-item" role="menuitem" onclick="del(${id}, ${l.kept_until ? `'${esc(l.kept_until)}'` : 'null'})">Delete log…</button>`}
      </div></span></div>`;
  const el = $('d' + id);
  if (el && detailHtml.get(id) !== h) el.innerHTML = h;  // unchanged details stay as they are (no flicker)
  if (el) zipDownload.button(el.querySelector(`[data-zip-log="${id}"]`), {logs: [id]}, !!l.has_log && MatlabExport.available([{log_type: l.log_type}]));
  detailHtml.set(id, h);
}
