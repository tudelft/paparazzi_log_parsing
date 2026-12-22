// An aircraft in an opened log: its crew and autopilot, flights, changed settings and pre-flight checks.
// From logs-format.js: LogsFormat. From the theme: esc, Times, copyButton, preflightCheckHTML.
window.LogsAircraft = (() => {
  const SETTINGS_SHOWN = 50;  // a log can hold thousands (the parameter dump at start); the others after Show all

  const timeText = time => esc(Times.dateTime(time, {seconds: true}));

  // ---- Name, crew and autopilot

  function titleHtml(aircraft) {
    const simulation = aircraft.simulation?.detected ? '<span class="badge">Simulation</span>' : '';
    const number = aircraft.drone_uid ? `${esc(aircraft.drone_uid)} · ` : '';
    const isRenamed = aircraft.drone_name && aircraft.drone_name !== aircraft.name;
    const loggedAs = isRenamed ? ` · logged as ${esc(aircraft.name)}` : '';
    const details = `<span class="mute">${number}AC ${aircraft.ac_id}${loggedAs}</span>`;
    return `<h4>${esc(aircraft.drone_name || aircraft.name)} ${simulation}${details}</h4>`;
  }

  function buildHtml(build) {
    const time = build.build_time_utc && Times.dateTime(build.build_time_utc, {seconds: true, label: true});
    const parts = [
      build.sha1 && `<span class="mono" title="${esc(build.sha1)}">${esc(build.sha1.slice(0, 10))}</span>`,
      time && `built ${esc(time)}`,
      build.mcu_uid && `board <span class="mono">${esc(build.mcu_uid)}</span>`,
    ];
    return parts.filter(Boolean).join(' · ');
  }

  // Hash, build time and board ID from AUTOPILOT_VERSION (parser 1.9.0 and later, when the firmware sends them)
  function buildsHtml(timing, aircraftId) {
    const isKnown = build => build.sha1 || build.build_time_utc || build.mcu_uid;
    const builds = (timing?.firmware || []).filter(build => build.ac_id === aircraftId && isKnown(build));
    if (!builds.length) return '';
    return `<span class="mute">Firmware build</span><span>${builds.map(buildHtml).join('<br>')}</span>`;
  }

  function factsHtml(aircraft, timing) {
    const versions = esc((aircraft.autopilot_versions || []).join(', '));
    const source = aircraft.autopilot_versions_from_gcs ? ' <span class="mute">from GCS log</span>' : '';
    return `<div class="kv">
      <span class="mute">PIC / PAC / GCS</span>
      <span>${esc(aircraft.pic)} / ${esc(aircraft.pac)} / ${esc(aircraft.gcs)}</span>
      <span class="mute">Goal</span><span>${esc(aircraft.goal)}</span>
      <span class="mute">Autopilot</span><span><span class="mono">${versions}</span>${source}</span>
      ${buildsHtml(timing, aircraft.ac_id)}</div>`;
  }

  // ---- Flights

  const placeText = (lat, lon) => lat != null ? `${lat.toFixed(5)}, ${lon.toFixed(5)}` : '';
  const voltText = volts => volts != null ? volts.toFixed(1) : '?';

  function flightLink({id, idx}) {
    const link = `<a href="/flight/${id}" title="Open the flight page (flight number ${id})">Flight ${idx}</a>`;
    return link + window.copyButton(id, `flight number ${id}`);
  }

  const flightHtml = flight => `<tr>
    <td>${flightLink(flight)}</td>
    <td>${timeText(flight.takeoff_utc)}</td>
    <td>${LogsFormat.duration(flight.duration_s)}</td>
    <td>${LogsFormat.distance(flight.distance_m)}</td>
    <td>${esc(flight.project_name || '')}</td>
    <td class="mono">${placeText(flight.takeoff_lat, flight.takeoff_lon)}</td>
    <td class="mono">${placeText(flight.landing_lat, flight.landing_lon)}</td>
    <td>${voltText(flight.takeoff_voltage_v)} → ${voltText(flight.landing_voltage_v)} V</td>
    <td><a href="/api/flights/${flight.id}/path" target="_blank">${flight.num_points} pts</a></td></tr>`;

  const flightsHtml = flights => `<table><thead><tr><th>Flight</th><th>${Times.head('Takeoff')}</th><th>Duration</th>
    <th>Flown</th><th>Project</th><th>Takeoff location</th><th>Landing location</th><th>Battery</th><th>Path</th></tr>
    </thead><tbody>${flights.map(flightHtml).join('')}</tbody></table>`;

  // ---- Settings changed from default

  // The name of a value when it has one, with the number on hover
  function valueCell(name, value) {
    const title = name != null ? ` title="${esc(value)}"` : '';
    return `<td${title}>${esc(name ?? value)}</td>`;
  }

  const settingHtml = (change, index) => `<tr${index >= SETTINGS_SHOWN ? ' class="more" hidden' : ''}>
    <td>${timeText(change.utc)}</td>
    <td>${esc(change.var || 'setting')} <span class="mute">#${change.idx}</span></td>
    ${valueCell(change.from_name, change.from_value)}
    ${valueCell(change.to_name, change.to_value)}
    <td>${change.in_flight ? 'yes' : ''}</td></tr>`;

  function settingsHtml(changes) {
    if (!changes.length) return '';
    const inFlight = changes.filter(change => change.in_flight).length;
    const count = changes.length + (inFlight ? `, ${inFlight} in flight` : '');
    const showAll = changes.length > SETTINGS_SHOWN
      ? `<button type="button" class="sec" data-log-action="all-settings">Show all ${changes.length}</button>` : '';
    return `<details class="settings-changes">
      <summary>Settings changed from default <span class="mute">(${count})</span></summary>
      <table><thead><tr><th>${Times.head('Time')}</th><th>Setting</th><th>From</th><th>To</th><th>In flight</th></tr>
      </thead><tbody>${changes.map(settingHtml).join('')}</tbody></table>
      ${showAll}
      <p class="mute" style="font-size:12px;margin:6px 0 0">The flight page's Settings tab shows the changes of one
        flight.</p></details>`;
  }

  function showAllSettings(button) {
    for (const row of button.parentNode.querySelectorAll('tr.more')) row.hidden = false;
    button.remove();
  }

  // ---- Pre-flight checks

  function checkHtml(check) {
    const secondsText = check.time_s == null ? '' : `${check.time_s} s`;
    return `<tr><td class="mono" style="white-space:nowrap">${esc(check.utc || secondsText)}</td>
      <td>${window.preflightCheckHTML(check)}</td></tr>`;
  }

  function checksHtml(checks) {
    if (!checks?.length) return '';
    return `<h4>Pre-flight checks</h4><table><tbody>${checks.map(checkHtml).join('')}</tbody></table>`;
  }

  // timing: that of the log, which holds the firmware builds
  const html = (aircraft, timing) => titleHtml(aircraft)
    + factsHtml(aircraft, timing)
    + flightsHtml(aircraft.flights)
    + settingsHtml(aircraft.setting_changes)
    + checksHtml(aircraft.preflight_checks)
    + `<div class="actions"><a href="/api/aircraft/${aircraft.id}/config" target="_blank">Flight plan / settings /
      airframe JSON</a></div>`;

  return {html, showAllSettings};
})();
