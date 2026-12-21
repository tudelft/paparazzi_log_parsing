// Overview tab: the summary, weather, pre-flight check and the small map.

const person = (f, role) => {
  const raw = f[role], u = f[role + '_user'];
  if (u) return `<a href="/people/${u.id}">${esc(u.display_name)}</a>`;
  return raw ? esc(raw) : '';
};
// A summary row; for a value the user may change, its label and value open Edit flight at that field.
const ekv = (key, label, value) => mayEdit(key)
  ? `<span class="mute edit-key" data-edit-field="${key}" title="Click to change">${label}</span><span class="edit-val" data-edit-field="${key}" title="Click to change">${value || '<span class="mute">—</span>'}</span>`
  : kv(label, value);
// A location set on the flight (Edit flight) replaces the GPS one; without GPS the project's default location applies.
const LOCATION_HELP = 'Where this flight took off and landed in the logbook, on the location pages and for the weather. '
  + 'Empty: from GPS, or without GPS the project\'s default location. The GPS track, distance and charts stay as logged; '
  + 'a local position without GPS (motion capture, simulation) is drawn from the centre of this location, without rotation.';
const locationDefault = e => e.location_gps ? 'From GPS'
  : D.location?.project_place ? `Project default: ${D.location.project_place.name}` : 'None (no GPS)';
const LOCATION_SOURCE = {flight: 'Location set by hand (Edit flight)', project: 'No GPS: the default location of the project'};
const chosenPlace = (e, html) => `<span class="chosen-place" title="${LOCATION_SOURCE[e.location_source]}">${html}</span>`;
const projectLink = e => e.project_id != null ? `<a href="/projects/${e.project_id}">${esc(e.project_name || '')}</a>` : '';
const coord = (p, name) => p ? `${name ? esc(name) + ' · ' : ''}${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}${p.alt_m != null ? ' · ' + p.alt_m + ' m' : ''}` : '';
const windTxt = w => w ? `${w.speed_ms} m/s from ${w.from_deg}°${w.temperature_c != null ? ', ' + w.temperature_c + ' °C' : ''}` : '';
async function loadWeather(fetchRemote = false) {
  const btn = $('fetchWeather');
  btn.disabled = true;
  $('weatherMsg').textContent = fetchRemote ? 'Fetching historical weather…' : 'Checking saved weather…';
  try {
    const r = await fetch(`/api/flights/${flightId}/weather`, {method: fetchRemote ? 'POST' : 'GET'});
    if (!(r.headers.get('Content-Type') || '').includes('application/json')) {
      throw new Error(`The server returned HTTP ${r.status} instead of weather data. Please check the server logs.`);
    }
    const d = await r.json();
    if (!r.ok) {
      $('weatherMsg').textContent = d.error || 'Could not load weather.';
      btn.disabled = r.status === 400 || r.status === 404;
      return;
    }
    const w = d.weather;
    btn.hidden = !!w;
    btn.disabled = false;
    $('weatherMsg').textContent = w ? 'Saved historical estimate · ' + fmtTime(w.hour_utc)
      : 'No weather fetched yet. Historical data is available for flights at least six days old.';
    const value = (v, unit) => v == null ? 'Unavailable' : esc(v) + unit;
    $('historicalWeather').innerHTML = w ? [
      kv('Location used', `${esc(w.latitude)}, ${esc(w.longitude)}`),
      kv('Wind (10 m)', value(w.wind_speed_ms, ' m/s') + ' from ' + value(w.wind_from_deg, '°')),
      kv('Gusts (10 m)', value(w.wind_gusts_ms, ' m/s')),
      kv('Temperature (2 m)', value(w.temperature_c, ' °C')),
      kv('Humidity (2 m)', value(w.humidity_percent, '%')),
      kv('Hourly precipitation', value(w.precipitation_mm, ' mm')),
      kv('Cloud cover', value(w.cloud_cover_percent, '%')),
      kv('Sea-level pressure', value(w.pressure_hpa, ' hPa')),
    ].join('') : '';
  } catch (err) {
    $('weatherMsg').textContent = 'Could not load weather: ' + err.message;
    btn.disabled = false;
  }
}
$('fetchWeather').onclick = () => loadWeather(true);
const ned = v => v ? `N ${v.north}, E ${v.east}, D ${v.down}` : '';

// Small read-only path on the Overview; clicking it opens Path & charts.
let overviewMap = null;
function drawOverviewMap() {
  if (overviewMap) { overviewMap.remove(); overviewMap = null; }
  const el = $('overviewMap'), segments = pathSegments();
  if (!el || !window.L || !segments.length) { if (el) el.parentElement.hidden = true; return; }
  overviewMap = L.map(el, {zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false,
    doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false});
  L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {maxNativeZoom: 19, maxZoom: 22}).addTo(overviewMap);
  const group = L.featureGroup().addTo(overviewMap);
  for (const points of segments) {
    if (points.length > 1) L.polyline(points, {color: layerColor('path'), weight: 3}).addTo(group);
    else L.circleMarker(points[0], {radius: 3, color: layerColor('path'), fillOpacity: 1}).addTo(group);
  }
  addGapLines(group, 2);
  overviewMap.fitBounds(group.getBounds().pad(0.15), {maxZoom: pathSource() === 'ins' ? 21 : 18});
}
// Takeoff → landing value for one measurement, e.g. battery "16.70 V → 14.90 V".
const pair = (e, value) => {
  const [t, l] = [value(e.takeoff), value(e.landing)];
  return t && l ? `${t} → ${l}` : t ? `${t} at takeoff` : l ? `${l} at landing` : '';
};
const volts = x => x?.voltage_v != null ? x.voltage_v.toFixed(2) + ' V' : '';
// Datalink summary of the flight (GCS link reports and node signal); the logbook marks the same warning with "(link)".
const linkSummary = e => {
  const l = e.link;
  if (!l) return '';
  const parts = [];
  if (l.mean_ping_ms != null) parts.push(`ping ${Math.round(l.mean_ping_ms)} ms avg, ${Math.round(l.max_ping_ms)} max`);
  if (l.longest_gap_s != null) parts.push(`longest gap ${l.longest_gap_s.toFixed(1)} s`);
  if (l.error_pct != null && l.error_pct > 0) parts.push(`${l.error_pct.toFixed(1)}% bad frames`);
  if (l.min_rssi_dbm != null) parts.push(`weakest signal ${l.min_rssi_dbm} dBm`);
  if (l.min_rssi_ac_dbm != null) parts.push(`${l.min_rssi_ac_dbm} dBm aircraft side`);
  if (l.longest_uplink_gap_s != null) parts.push(`longest uplink gap ${l.longest_uplink_gap_s} s`);
  if (l.uplink_error_pct != null && l.uplink_error_pct > 0) parts.push(`${l.uplink_error_pct.toFixed(1)}% bad uplink frames`);
  return parts.join(' · ');
};
// One short datalink line (mean ping · longest gap, ground or uplink · weakest signal); the full summary on hover.
const linkShort = e => {
  const l = e.link;
  if (!l) return '';
  const gaps = [l.longest_gap_s, l.longest_uplink_gap_s].filter(g => g != null);
  const parts = [l.mean_ping_ms != null ? `${Math.round(l.mean_ping_ms)} ms` : '',
    gaps.length ? `gap ${Math.max(...gaps).toFixed(1)} s` : '',
    l.min_rssi_dbm != null ? `${l.min_rssi_dbm} dBm` : ''].filter(Boolean);
  if (!parts.length) return '';
  const tip = linkSummary(e) + (e.link_warning ? ` (${e.link_warning})` : '');
  return `<span title="${esc(tip)}"${e.link_warning ? ' style="color:var(--warn)"' : ''}>${esc(parts.join(' · '))}</span>`;
};
const wind = x => windTxt(x?.wind);
// INS state is engineering detail: listed under Log sources, not in the summary.
const insRows = (label, x) => x ? kv(label + ' INS position (NED, m)', ned(x.ins?.position_ned_m))
  + kv(label + ' INS speed (NED, m/s)', ned(x.ins?.velocity_ned_ms)) + kv(label + ' INS accel (NED, m/s²)', ned(x.ins?.acceleration_ned_ms2)) : '';
// The number in /flight/<number> and for pprz_fetch in MATLAB; the other recordings of the same flight in the tooltip.
function flightNumberTip() {
  const others = (D.entry?.sources || []).filter(s => s.flight_id !== flightId);
  return 'Flight number, for pprz_fetch in MATLAB' + (others.length
    ? '. Other recordings: ' + others.map(s => `${s.flight_id} (${TYPE[s.log_type] || s.log_type})`).join(', ') : '');
}
function renderSummary() {
  const e = D.entry, a = e.assessment;
  $('loggedWind').innerHTML = kv('Logged wind at takeoff', windTxt(e.takeoff?.wind) || 'Not available')
    + kv('Logged wind at landing', windTxt(e.landing?.wind) || 'Not available');
  document.title = `${e.aircraft} ${fmtTime(e.takeoff_utc)}`;
  // Coordinates and altitude appear on hover over the place name.
  const place = (p, lat, lon, id, x) => {
    const tip = x?.location ? ` title="${esc(coord(x.location))}"` : lat != null ? ` title="${lat.toFixed(6)}, ${lon.toFixed(6)}"` : '';
    return p ? (id != null ? `<a href="/locations/${id}"${tip}>${esc(p)}</a>` : `<span${tip}>${esc(p)}</span>`)
      : (lat != null ? `${lat.toFixed(5)}, ${lon.toFixed(5)}` : '');
  };
  const day = t => Times.date(t), clock = t => Times.time(t, {seconds: true});
  const landingTime = e.landing_utc ? (day(e.landing_utc) === day(e.takeoff_utc) ? clock(e.landing_utc)
    : Times.dateTime(e.landing_utc, {seconds: true})) : '';
  const status = [
    a ? `<span class="tag ${esc(a.verdict)}">${esc(a.verdict)}</span> ${esc(a.reasons.join(', '))}` : '',
    e.simulation == null ? 'Simulation not assessed; reparse with the current parser'
      : e.simulation.detected ? '<span class="tag">Simulation</span> ' + esc(e.simulation.evidence.join(', ')) : '',
    e.optitrack || e.indoor ? (e.optitrack ? (!e.external_positioning || e.external_positioning === 'OptiTrack' ? 'Indoor (OptiTrack)' : 'Indoor: motion capture (' + esc(e.external_positioning) + ')') : e.indoor_no_gps ? 'Indoor / no GPS (inferred: no good GPS fix at takeoff or landing; a partial path may exist)' : 'Indoor') : '',
  ].filter(Boolean).join(' · ');
  $('summary').innerHTML = `<div class="flight-focus">
      <div><span class="label">Aircraft</span><div class="value">${editVal('aircraft', e.drone_id != null ? `<a href="/aircraft/${e.drone_id}">${esc(e.aircraft)}</a>` : esc(e.aircraft))}</div>${e.aircraft_uid ? `<span class="mute">${esc(e.aircraft_uid)}</span>` : ''}${e.aircraft_identity_inferred ? '<div class="mute">Identity inferred from matching GCS recording; SD name is shared.</div>' : (e.aircraft_ambiguous && e.drone_id == null ? '<div class="mute">Shared aircraft name; fleet identity unresolved.</div>' : '')}</div>
      <div class="goal"><span class="label">Flight goal</span><div class="value">${editVal('goal', e.goal ? esc(e.goal) : '<span class="mute">Not recorded</span>')}</div></div>
      <div title="${esc(flightNumberTip())}"><span class="label">Flight no.</span><div class="value">${flightId}${window.copyButton(flightId, `flight number ${flightId}`)}</div></div>
      <div><span class="label">Flight time</span><div class="value">${fmtDur(e.duration_s) || '–'}</div></div>
    </div>
    <div class="summary-body"><div class="summary-main"><div class="summary-groups">
      <div><h3>When and where</h3><div class="kv">
        ${ekv('date', Times.head('Date'), esc(day(e.takeoff_utc)) + estimatedDateBadge(e))}
        ${ekv('location', 'Takeoff', esc(clock(e.takeoff_utc)) + localTime(e.takeoff_utc) + ' · ' + (LOCATION_SOURCE[e.location_source] ? chosenPlace(e, place(e.takeoff_place, null, null, e.takeoff_place_id)) : place(e.takeoff_place, e.takeoff_lat, e.takeoff_lon, e.takeoff_place_id, e.takeoff))
          + (e.takeoff_location_inferred ? ' <span class="mute">(location inferred from landing)</span>' : ''))}
        ${kv('Landing', (landingTime ? esc(landingTime) + localTime(e.landing_utc) + ' · ' : '') + (LOCATION_SOURCE[e.location_source] ? chosenPlace(e, place(e.landing_place, null, null, e.landing_place_id)) : place(e.landing_place, e.landing_lat, e.landing_lon, e.landing_place_id, e.landing))
          + (e.landing_location_inferred ? ' <span class="mute">(location inferred from takeoff)</span>' : ''))}
        ${kv('Distance flown', fmtDist(e.distance_m))}${kv('Max from takeoff', fmtDist(e.max_from_takeoff_m))}${kv('At landing', fmtDist(e.from_takeoff_m))}
        ${kv('Battery', [pair(e, volts), batteryOverview()].filter(Boolean).join(' · '))}${kv('Wind (logged)', pair(e, wind))}${kv('Datalink', linkShort(e))}
      </div></div>
      <div><h3>Crew</h3><div class="kv">${ekv('pic', 'PIC', person(e, 'pic')
        + (e.pic_check ? ` <span style="color:var(--err)" title="${esc(e.pic_check)}">⚠ (not qualified)</span>` : ''))}${ekv('pac', 'PAC', person(e, 'pac'))}${ekv('gcs', 'GCS operator', person(e, 'gcs'))}</div></div>
      <div><h3>Operation</h3><div class="kv">
        ${ekv('project', 'Project', projectLink(e))}
        ${ekv('operator', 'Operator', e.operator_name ? esc(operatorLabel({name: e.operator_name, registration: e.operator_registration}))
          + (e.operator_source === 'flight' ? '' : ` <span class="mute">${OPERATOR_SOURCE[e.operator_source]}</span>`) : '')}
        ${ekv('category', 'Category', esc(categoryText(e)) + (e.category_source === 'flight' ? '' : ` <span class="mute">${CATEGORY_SOURCE[e.category_source] || 'no rule applies'}</span>`)
          + (e.category_check ? ` <span style="color:var(--err)">${esc(e.category_check)}</span>` : ''))}
        ${ekv('verdict', 'Classification', esc(VERDICT_LABEL[e.verdict] || 'Unknown') + ` <span class="mute">${e.verdict_override ? 'set by hand' : 'automatic'}</span>`)}
        ${ekv('tags', 'Tags', tagChips(e.tags, e.tags_hidden))}
        ${ekv('preflight', 'Pre-flight', preflightHTML(e))}
        ${lmraRow(e)}
        ${Modules.html('flight.operation', D, kv)}
      </div></div>
    </div>
    <div class="comment-block"><h3>Comment</h3>${editVal('comment', e.comment ? `<span class="note">${esc(e.comment)}</span>` : '<span class="mute">No comment</span>')}</div></div>
    <div class="summary-map"><a href="#path" title="Open Path &amp; charts"><div id="overviewMap" role="img" aria-label="Flight path"></div></a></div></div>
    ${status ? `<div class="status-line">${status}</div>` : ''}
    <details style="margin-top:12px"><summary>Log sources and upload details</summary><div class="kv src">
      ${e.source_selection_reason ? kv('Default source', esc(e.source_selection_reason)
        + ` <a href="/flight/${e.flight_id}">Open selected GCS recording</a>`
        + (e.flight_id !== flightId ? ' The summary describes that recording; the path and measurements below show the explicitly opened source.' : '')) : ''}
      ${D.timing ? kv('Timing (shown source)', esc(D.timing.source) + ' · original start: ' + esc(D.timing.original_start_utc || 'unknown')
        + ' · effective start: ' + esc(D.timing.effective_start_utc || 'unknown')
        + (D.timing.correction_s != null ? ' · parser correction: ' + esc(D.timing.correction_s) + ' s' : '')
        + (D.timing.warning ? '<br>' + esc(D.timing.warning) : '') + timingEvidenceHTML(D.timing)) : ''}
      ${e.sources.map(s => kv(TYPE[s.log_type] || s.log_type, `<a href="/flight/${s.flight_id}" class="${s.flight_id === flightId ? 'cur' : ''}">${esc(s.log_name)}</a>${s.flight_id === flightId ? ' <span class="mute">(shown)</span>' : ''}
        · <a href="/api/logs/${s.log_id}/download" title="Download ${downloadLabel(s.log_type)} (all its files)">download</a> · <a href="/logs#log${s.log_id}">log details</a>`)
).join('')}
      ${insRows('Takeoff', e.takeoff)}${insRows('Landing', e.landing)}
      ${kv('Uploaded', esc(fmtTime(e.uploaded_at)) + (e.uploaded_by_name ? ' by ' + esc(e.uploaded_by_name) : ''))}
      ${kv('Raw data', `<a href="/api/flights/${flightId}/path" target="_blank">Path JSON</a> · <a href="/api/aircraft/${D.aircraft_pk}/config" target="_blank">Airframe / flight plan / settings</a>`)}
    </div></details>`;
  drawOverviewMap();
}

// In UTC mode: the local time (the agenda's time zone, LOGDB_TIME_ZONE) of a logged time, after the UTC one.
// In local mode the times shown are already local: nothing.
function localTime(t) {
  if (!t || !D.time_zone || !Times.utc()) return '';
  const d = new Date(t);
  if (isNaN(d)) return '';
  return ` <span class="mute" title="${esc(D.time_zone)}">(${d.toLocaleTimeString('en-GB', {timeZone: D.time_zone, hour: '2-digit', minute: '2-digit'})} local)</span>`;
}
// The pre-flight inspection (#315): the checklist links to its tab; a missing one can be confirmed in one step.
function preflightHTML(e) {
  const p = preflightStatusOnly(e);
  const text = e.preflight === 'log' ? `<a href="#checks" title="${esc(p.tip)}">${esc(p.long)}</a>`
    : `<span title="${esc(p.tip)}"${p.ok ? '' : ' style="color:var(--warn);font-weight:600"'}>${esc(p.long)}</span>`;
  return text + (e.preflight == null && mayEdit('preflight')
    ? ' <button type="button" class="small" onclick="confirmPreflight()">Confirm…</button>' : '');
}
// The last-minute risk assessment (special conditions) of every outdoor flight: its text, "Nothing special" when the
// inspection is recorded without one, or Not recorded; indoor flights and simulations need none.
function lmraRow(e) {
  if (e.preflight === 'not_needed') return '';
  const value = e.preflight_special ? `<span class="note">${esc(e.preflight_special)}</span>`
    : e.preflight ? '<span class="mute">Nothing special</span>' : '<span style="color:var(--warn);font-weight:600">Not recorded</span>';
  const label = `<span title="${esc(LMRA_LABEL + ': ' + PREFLIGHT_SPECIAL_HELP)}">LMRA</span>`;  // short: the label column stays narrow
  return e.preflight === 'confirmed' ? ekv('special', label, value) : kv(label, value);
}
function confirmPreflight() {
  actionDialog('Confirm the pre-flight inspection', '<p>Confirm that the pre-flight inspection of this flight was completed? '
    + 'It is saved with your name and the time; Edit flight takes it back.</p>'
    + `<label class="field">${LMRA_LABEL}<textarea id="preflightSpecial" class="comment" maxlength="1000" rows="3" placeholder="Nothing special"></textarea>`
    + `<span class="mute" style="font-size:12px">${esc(PREFLIGHT_SPECIAL_HELP)}</span></label>`, 'Confirm', async out => {
    const special = $('preflightSpecial').value.trim();
    for (const fid of sourceIds(D.entry))
      if (!await send(`/api/flights/${fid}/preflight`, 'PUT', {completed: true, special}, out, 'Could not confirm')) return;
    $('actDialog').close();
    await reloadEntry();
  });
}
