// An opened flight or paper record.
const coord = (p, name) => p ? `${name ? esc(name) + ' · ' : ''}${p.lat.toFixed(6)}, ${p.lon.toFixed(6)} · ${p.alt_m} m` : '';
const windTxt = w => w ? `${w.speed_ms} m/s from ${w.from_deg}°${w.temperature_c != null ? ', ' + w.temperature_c + ' °C' : ''}` : '';
const ned = v => v ? `N ${v.north}, E ${v.east}, D ${v.down}` : '';
const kv = (k, v) => v == null || v === '' ? '' : `<span class="mute">${k}</span><span>${v}</span>`;

function detail(f) {
  if (f.manual_id) return `<h4>Paper ${f.record_kind === 'daily' ? 'daily summary' : 'flight record'}</h4>
    <p>${f.flight_count} flight(s) · ${fmtDur(f.duration_s)} total. ${f.takeoff_utc.length === 10 ? 'Takeoff time not recorded.'
      : f.record_kind === 'daily' ? 'Takeoff is the first takeoff of the session.' : ''}</p>
    ${f.reference ? `<p>Reference: ${esc(f.reference)}</p>` : ''}
    ${f.comment ? `<p class="note">${esc(f.comment)}</p>` : ''}
    <div class="lb-files" data-paper="${f.manual_id}"></div>
    <p class="mute">No telemetry, flight path, distance or software version recorded.</p>
    ${(f.possible_duplicates || []).length ? `<h4>Possible duplicate</h4><p class="mute">Logged flights of this aircraft near this takeoff time. If one is the same flight, link it: it then counts once, as the log.</p><ul>
      ${f.possible_duplicates.map(d => `<li>${esc(fmtTime(d.takeoff_utc))} · ${fmtDur(d.duration_s)} · ${esc(d.aircraft)} <a href="/flight/${d.flight_ids[0]}">open</a>
        ${f.can_edit_record ? `<button type="button" data-link="${f.manual_id}" data-flights="${d.flight_ids.join(',')}" data-same="1">Same flight</button>
        <button type="button" class="sec" data-link="${f.manual_id}" data-flights="${d.flight_ids.join(',')}" data-same="0">Not the same</button>` : ''}</li>`).join('')}</ul>` : ''}
    <a class="btn" href="/historical/${f.manual_id}">${f.can_edit_record ? 'View / edit paper record' : 'View paper record'}</a>`;
  return `<div class="flight-detail">
    <div class="map-wrap"><div class="minimap" data-fid="${f.flight_id}" role="status" title="Click to open Path &amp; charts">Loading path...</div>
      <a class="map-go" href="/flight/${f.flight_id}#path">Path &amp; charts ↗</a></div>
    <div class="detail-info">
      <div class="actions"><a class="btn" href="/flight/${f.flight_id}#path">📈 Path &amp; charts</a>
        <a class="btn sec" href="/flight/${f.flight_id}">Flight page</a>
        ${logDownloadButtons(f.sources)}${IndiflightOpen.button(f.sources)}${MatlabExport.button(f.sources)}${moreMenu(f)}</div>
      ${f.comment ? `<div class="note clamp">${esc(f.comment)}</div>` : ''}
      <div class="facts">${sourcesInfo(f)}${linkedInfo(f)}
        <div class="lb-files" data-flights="${[...new Set([f.flight_id, ...(f.sources || []).map(s => s.flight_id)].filter(id => id != null))].join(',')}"></div></div>
      ${conflictsInfo(f)}${classInfo(f)}
    </div>
  </div>`;
}

// Paper records linked to this logged flight (#35): they count once, as the log; differences are listed.
function linkedInfo(f) {
  if (!(f.linked_records || []).length) return '';
  return `<span class="k">Paper record</span><span class="fact-row">${f.linked_records.map(r => `<span class="fchip"><a href="/historical/${r.id}">${
    esc(r.reference || 'Paper record ' + r.id)}</a></span><span class="mute">${r.origin === 'auto' ? 'linked automatically' : 'linked by hand'}</span>`).join('')}</span>`;
}
function conflictsInfo(f) {
  return `${(f.conflicts || []).length ? `<p class="warn">The paper record differs from the log; the log value is shown:</p><ul>${f.conflicts.map(c =>
      `<li>${esc(c.field)}: log ${esc(c.log || '-')}, ${esc(c.record)} ${esc(c.paper || '-')}${c.reviewed_by
        ? ` <span class="mute">(log value accepted by ${esc(c.reviewed_by)})</span>` : ''}</li>`).join('')}</ul>
    ${f.conflicts.some(c => !c.reviewed_by) ? '<p><a href="/review">Resolve on the review page</a></p>' : ''}` : ''}`;
}
// Whether this is a real flight: the parser's estimate, or a classification set by hand (✎ at Classification on the
// flight page, all recordings of the entry). A hand-set one survives re-parsing and counts everywhere the estimate would.
const VERDICT_LABEL = {flight: 'Flight', uncertain: 'Uncertain', ground: 'Not a flight'};
function classInfo(f) {
  const auto = VERDICT_LABEL[f.verdict_auto] || 'unknown';
  return f.verdict_override ? `<p class="mute">Classified as ${esc(VERDICT_LABEL[f.verdict_override].toLowerCase())} by hand (parser: ${esc(auto.toLowerCase())}).</p>` : '';
}
// Recordings merged into this entry; who may change the entry can split one off when the automatic merge is wrong.
function sourcesInfo(f) {
  if ((f.sources || []).length < 2) return '';
  return `<span class="k">Recordings</span><span class="fact-row">${f.sources.map(s => `<span class="fchip">${esc(TYPE_LABEL[s.log_type] || s.log_type)}
    <a href="/flight/${s.flight_id}" title="Open flight ${s.flight_id}">#${s.flight_id}</a></span>`).join('')}</span>`;
}
