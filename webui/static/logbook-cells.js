// The cells of a flight or a day row.
const entityLink = (kind, id, name) => id != null ? `<a href="/${kind}/${id}">${esc(name)}</a>` : esc(name);
const place = (lat, lon, name, id) => id != null ? entityLink('locations', id, name) : lat == null ? (name ? esc(name) : '<span class="mute" title="No GPS fix">no GPS</span>') :
  `<a ${name ? '' : 'class="mono" '}target="_blank" rel="noopener" title="${lat.toFixed(5)}, ${lon.toFixed(5)}" href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}">${esc(name || `${lat.toFixed(5)}, ${lon.toFixed(5)}`)}</a>`;
// A location set by hand (Edit flight, Change…) or the project's default for a flight without GPS: muted, with why.
const LOCATION_SOURCE = {flight: 'Location set by hand', project: 'No GPS: the default location of the project'};
// end: the flight or day row with the lat, lon, name, short name and id of its takeoff or landing.
function placeCell(f, end) {
  const why = LOCATION_SOURCE[f.location_source];
  const html = place(end.lat, end.lon, end.short || end.name, end.id);
  const tip = [end.short ? end.name : '', why].filter(Boolean).join(' · ');  // the full name of a short one
  return tip ? `<span${why ? ' class="chosen-place"' : ''} title="${esc(tip)}">${html}</span>` : html;
}
const placeEnd = (o, end) => ({
  lat: o[end + '_lat'],
  lon: o[end + '_lon'],
  name: o[end + '_place'],
  short: o[end + '_place_short'],
  id: o[end + '_place_id'],
});
const person = (f, role) => {
  const u = f[role + '_user'], raw = f[role];
  if (u) return entityLink('people', u.id, u.display_name);
  return raw ? esc(raw) : '';
};
// The PIC, marked when they had no valid qualification for one of these flights (a day row has several); why is in the
// tooltip. The sign goes before the name: a narrow column cuts off the text after it.
function picCell(flights) {
  const name = person(flights[0], 'pic');
  const reasons = [...new Set(flights.map(flight => flight.pic_check).filter(Boolean))];
  if (!reasons.length) return name;
  return `<span title="${esc(reasons.join('\n'))}"><span class="warn">⚠</span> ${name} <span class="warn">(not qualified)</span></span>`;
}
// Operation category (#62): set on the flight is shown plainly, inferred is muted, (check) when it needs a look.
// Only the category is shown; the authorisation and where the category came from are in the tooltip.
function categoryCell(f) {
  const check = f.category_check ? ` <span class="warn" title="${esc(f.category_check)}">(check)</span>` : '';
  const title = [f.authorisation_name, CATEGORY_SOURCE[f.category_source] || 'no rule applies'].filter(Boolean).join(' · ');
  const label = f.category === 'national' ? 'National rules' : CATEGORY_LABELS[f.category] || 'Unknown';
  return `<span${f.category_source === 'flight' ? '' : ' class="mute"'} title="${esc(title)}">${esc(label)}</span>${check}`;
}

// Pre-flight inspection (#315): ✓ when recorded, – when not needed (indoor, simulation); a day row counts the missing.
function preflightCell(list) {
  const states = list.map(preflightStatus), missing = states.filter(p => !p.ok).length;
  if (list.length === 1) return `<span title="${esc(states[0].tip)}"${states[0].ok ? (states[0].short === '–' ? ' class="mute"' : ' style="color:var(--ok)"') : ' class="warn"'}>${esc(states[0].short)}</span>`;
  if (!missing) return `<span style="color:var(--ok)" title="Recorded or not needed for all ${list.length} flights">✓</span>`;
  return `<span class="warn" title="${missing} of ${list.length} flights have no recorded pre-flight inspection">${missing === list.length ? 'Not recorded' : `${missing} of ${list.length} missing`}</span>`;
}
// Operator registration (#63): a value set on the flight is shown plainly, an inferred one is muted.
function operatorCell(f) {
  const check = f.operator_check ? ' <span class="warn" title="The PIC is crew of another operator: check the operator of this flight">(check)</span>' : '';
  if (!f.operator_name) return check;
  const title = `${f.operator_registration ? f.operator_registration + ' · ' : ''}${OPERATOR_SOURCE[f.operator_source] || ''}`;
  return `<span${f.operator_source === 'flight' ? '' : ' class="mute"'} title="${esc(title)}">${esc(f.operator_name)}</span>${check}`;
}
// A day row shows its most common project; "+N" when its flights differ, with the split on hover.
function groupProject(g, first) {
  const counts = new Map();
  for (const f of g.flights) {
    const key = f.project_id ?? '';
    counts.set(key, {f, n: (counts.get(key)?.n || 0) + 1});
  }
  const ranked = [...counts.values()].sort((a, b) => (b.f.project_id != null) - (a.f.project_id != null) || b.n - a.n);
  const main = ranked[0].f;
  if (ranked.length === 1) return projectCell(main);
  const tip = ranked.map(r => `${r.f.project_name || 'No project'}: ${r.n} flight${r.n === 1 ? '' : 's'}`).join(' · ');
  return `${projectCell(main)} <span class="mute" title="${esc(tip)}">+${ranked.length - 1}</span>`;
}
const projectCell = f => entityLink('projects', f.project_id, f.project_name || '');
const srcLabel = fl => fl.some(f => f.manual_id) ? (fl[0].record_kind === 'daily' ? 'Paper daily total' : 'Paper') + (fl.some(f => f.possible_duplicates?.length) ? ' · possible duplicate' : '')
  : ['onboard_sd', 'px4_ulog', 'ardupilot', 'betaflight', 'indiflight', 'mavlink_tlog', 'gcs'].filter(t => fl.some(f => (f.sources || []).some(s => s.log_type === t))).map(t => TYPE_LABEL[t]).join(' + ')
    + (fl.some(f => f.linked_records?.length) ? ' + Paper' : '') + (fl.some(f => f.conflicts?.some(c => !c.reviewed_by)) ? ' · conflict' : '');
const verdictMark = f => (f.simulation?.detected ? ' <span class="mute">(Simulation)</span>' : '') + (f.verdict === 'ground' ? ' <span class="mute" title="Probably not a real flight">(ground)</span>'
  : f.verdict === 'uncertain' ? ' <span class="mute" title="Unsure whether this was a real flight">(?)</span>' : '')
  + (f.link_warning ? ` <span class="mute" title="Datalink: ${esc(f.link_warning)}">(link)</span>` : '')
  + (f.optitrack ? (!f.external_positioning || f.external_positioning === 'OptiTrack'
    ? ' <span class="mute" title="OptiTrack or motion-capture pose in this log">(OptiTrack)</span>'
    : ` <span class="mute" title="Motion capture / external navigation in this log: ${esc(f.external_positioning)}">(motion capture)</span>`) : '')
  + (f.indoor && !f.optitrack ? ' <span class="mute" title="Takeoff or landing is inside a named indoor place, or no good GPS fix">(indoor)</span>' : '');
function dateTd(f) {
  // who may set the date clicks the chip itself; for others it stays a plain chip
  const warn = !f.date_ok && f.can_edit_date && !f.manual_id
    ? `<button type="button" class="badge date-unknown" data-set-date="${esc(f.record_key)}" title="Click to set the date (this log has no usable calendar date, often GPS week 0, shown as 1980)">date unknown</button>`
    : '<span class="badge date-unknown" title="This log has no usable calendar date (often GPS week 0, shown as 1980)">date unknown</span>';
  const date = f.date_ok ? esc(fmtDate(f.takeoff_utc) || f.date_override || '') : warn;
  const explanation = 'Estimated from GPS time-of-week and firmware commit; calendar week uncertain.';
  const label = f.date_estimated && f.date_ok
    ? `<span class="date-estimated" tabindex="0" aria-label="${esc(fmtDate(f.takeoff_utc) || f.date_override || '')}: ${explanation}">${date}<span class="date-tip" aria-hidden="true">${explanation}</span></span>`
    : date;
  return `<td data-col="Date (UTC)">${label}</td>`;
}
const timesTip = o => o.times ? ` class="times" title="${esc(o.times)}"` : '';
// Flight number (as in /flight/<number> and pprz_fetch): the recording the flight page opens; the other recordings
// of the same flight (SD and GCS log) in the tooltip. Empty for paper records and for a day with several flights.
// A day group shows its number of flights ("4×") where a flight shows its number, with a button that copies the
// flight numbers of the group (space-separated, as pprz_fetch([...]) takes them).
function numberTd(f, o) {
  if (o.group && o.count > 1) {
    const numbers = o.flightIds.join(' ');
    return `<td data-col="No." class="num"><span class="grp-count" title="${o.count} flights in this row${numbers ? ': ' + esc(numbers) : ''}">${
      o.count}×</span>${numbers ? window.copyButton(numbers, `the ${o.flightIds.length} flight numbers of this row`) : ''}</td>`;
  }
  if (f.flight_id == null) return '<td data-col="No." class="num"></td>';
  const ids = [...new Set([f.flight_id, ...(f.sources || []).map(s => s.flight_id)])];
  const tip = ids.length > 1 ? ` title="Recordings: ${esc((f.sources || []).map(s => `${s.flight_id} (${TYPE_LABEL[s.log_type] || s.log_type})`).join(', '))}"` : '';
  return `<td data-col="No." class="num mono"><span${tip}>${f.flight_id}</span>${window.copyButton(f.flight_id, `flight number ${f.flight_id}`)}<a class="to-path" href="/flight/${f.flight_id}#path" title="Path &amp; charts" aria-label="Path and charts of flight ${f.flight_id}">📈</a></td>`;
}
// landed: whose landing location shows, the flight itself or its day row
const cells = (f, o, landed) => `<td class="exp">${o.group ? (o.open ? '▾' : '▸') : ''}</td>${chk(o.ids)}${numberTd(f, o)}${dateTd(f)}<td data-col="Takeoff"><span${timesTip(o)}>${esc(fmtHm(f.takeoff_utc))}</span></td><td data-col="Landing"><span${timesTip(o)}>${esc(fmtHm(o.landing_utc)) || '<span class="mute">–</span>'}</span></td>
    <td data-col="Flights">${o.count}</td><td data-col="Duration">${fmtDur(o.duration_s)}</td><td data-col="Flown">${fmtDist(o.distance_m)}</td><td data-col="Source">${o.sources}</td><td data-col="Aircraft"><span${f.aircraft_uid ? ` title="${esc(f.aircraft_uid)}"` : ''}>${entityLink('aircraft', f.drone_id, f.aircraft)}</span>${verdictMark(f)}</td>
    <td data-col="Project">${o.project}</td><td data-col="Tags">${o.tags}</td><td data-col="Operator">${operatorCell(f)}</td><td data-col="Category">${categoryCell(f)}</td><td data-col="Pre-flight">${o.preflight}</td>
    <td data-col="Takeoff location">${placeCell(f, placeEnd(f, 'takeoff'))}</td><td data-col="Landing location">${placeCell(f, placeEnd(landed, 'landing'))}</td>
    <td data-col="PIC">${picCell(o.flights || [f])}</td><td data-col="PAC">${person(f, 'pac')}</td><td data-col="GCS">${person(f, 'gcs')}</td><td data-col="Goal">${esc(o.goal)}</td><td data-col="Comment">${esc(o.comment)}</td>`;
