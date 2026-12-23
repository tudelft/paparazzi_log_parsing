// The Overview tab: the summary of the flight. A value the user may change opens Edit flight at its field.
// From flight-*.js: D, flightId, kv(), fmtTime(), fmtDur(), fmtDist(), LOG_TYPE_NAMES, EditFlight, FlightBattery,
// FlightPlace, FlightPreflight, FlightTechnicalLog, FlightWeather, LinkQuality, LogSources, OverviewMap.
// From theme.js: Times, Modules, copyButton(), tagChips(), estimatedDateBadge(), the operator and category texts.
window.Overview = (() => {
  const VERDICTS = {flight: 'Flight', uncertain: 'Uncertain', ground: 'Not a flight'};

  const muted = text => `<span class="mute">${text}</span>`;
  const joined = parts => parts.filter(Boolean).join(' · ');

  // ---- The line with the large values

  // The number in /flight/<number>; the other recordings of the same flight on hover
  function flightNumberTip() {
    const others = (D.entry?.sources || []).filter(source => source.flight_id !== flightId)
      .map(source => `${source.flight_id} (${LOG_TYPE_NAMES[source.log_type] || source.log_type})`);
    const otherText = others.length ? `. Other recordings: ${others.join(', ')}` : '';
    return 'Flight number, for pprz_fetch in MATLAB' + otherText;
  }

  function aircraftNoteHtml(entry) {
    const noteHtml = text => `<div class="mute">${text}</div>`;
    if (entry.aircraft_identity_inferred) {
      return noteHtml('Identity inferred from matching GCS recording; SD name is shared.');
    }
    const isUnresolved = entry.aircraft_ambiguous && entry.drone_id == null;
    return isUnresolved ? noteHtml('Shared aircraft name; fleet identity unresolved.') : '';
  }

  // Flown (or perhaps flown) outdoors with an aircraft that is not in the fleet list: see logbook/unregistered.py
  function unregisteredHtml(entry) {
    if (!entry.unregistered) return '';
    const label = entry.unregistered === 'outdoor' ? 'not registered' : 'outdoors?';
    return ` <span style="color:var(--err)" title="An aircraft flown outdoors must be in the fleet list, with a serial
      number: choose or request it">⚠ (${label})</span>`;
  }

  function aircraftHtml(entry) {
    const name = esc(entry.aircraft);
    const link = entry.drone_id != null
      ? `<a href="/aircraft/${entry.drone_id}">${name}</a>` : name + unregisteredHtml(entry);
    return `<div><span class="label">Aircraft</span><div class="value">${EditFlight.valueHtml('aircraft', link)}</div>
      ${entry.aircraft_uid ? muted(esc(entry.aircraft_uid)) : ''}${aircraftNoteHtml(entry)}</div>`;
  }

  function focusHtml(entry) {
    const goal = entry.goal ? esc(entry.goal) : muted('Not recorded');
    const copyNumber = copyButton(flightId, `flight number ${flightId}`);
    return `<div class="flight-focus">
      ${aircraftHtml(entry)}
      <div class="goal"><span class="label">Flight goal</span>
        <div class="value">${EditFlight.valueHtml('goal', goal)}</div></div>
      <div title="${esc(flightNumberTip())}"><span class="label">Flight no.</span>
        <div class="value">${flightId}${copyNumber}</div></div>
      <div><span class="label">Flight time</span><div class="value">${fmtDur(entry.duration_s) || '–'}</div></div>
    </div>`;
  }

  // ---- When and where

  const clock = time => Times.time(time, {seconds: true});

  // In UTC mode: the local time (the agenda's time zone, LOGDB_TIME_ZONE) after the UTC one; else the times are local
  function localTimeHtml(time) {
    const zone = D.time_zone;
    if (!time || !zone || !Times.utc()) return '';
    const date = new Date(time);
    if (isNaN(date)) return '';
    const text = date.toLocaleTimeString('en-GB', {timeZone: zone, hour: '2-digit', minute: '2-digit'});
    return ` <span class="mute" title="${esc(zone)}">(${text} local)</span>`;
  }

  // With the date when that is another day than the takeoff
  function landingTimeHtml({landing_utc: landing, takeoff_utc: takeoff}) {
    if (!landing) return '';
    const isSameDay = Times.date(landing) === Times.date(takeoff);
    const text = isSameDay ? clock(landing) : Times.dateTime(landing, {seconds: true});
    return esc(text) + localTimeHtml(landing) + ' · ';
  }

  // One measurement at takeoff and landing, as in "16.70 V → 14.90 V"
  function takeoffToLanding(entry, textOf) {
    const takeoff = textOf(entry.takeoff);
    const landing = textOf(entry.landing);
    if (takeoff && landing) return `${takeoff} → ${landing}`;
    if (takeoff) return `${takeoff} at takeoff`;
    return landing ? `${landing} at landing` : '';
  }

  const voltageText = state => state?.voltage_v != null ? `${state.voltage_v.toFixed(2)} V` : '';
  const windText = state => FlightWeather.windText(state?.wind);

  function whenAndWhereHtml(entry) {
    const takeoff = entry.takeoff_utc;
    return `<div><h3>When and where</h3><div class="kv">
      ${EditFlight.rowHtml('date', Times.head('Date'), esc(Times.date(takeoff)) + estimatedDateBadge(entry))}
      ${EditFlight.rowHtml('location', 'Takeoff',
        `${esc(clock(takeoff))}${localTimeHtml(takeoff)} · ${FlightPlace.html('takeoff')}`)}
      ${kv('Landing', landingTimeHtml(entry) + FlightPlace.html('landing'))}
      ${kv('Distance flown', fmtDist(entry.distance_m))}
      ${kv('Max from takeoff', fmtDist(entry.max_from_takeoff_m))}
      ${kv('At landing', fmtDist(entry.from_takeoff_m))}
      ${kv('Battery', joined([takeoffToLanding(entry, voltageText), FlightBattery.summaryHtml()]))}
      ${kv('Wind (logged)', takeoffToLanding(entry, windText))}
      ${kv('Datalink', LinkQuality.html())}
    </div></div>`;
  }

  // ---- Crew and operation

  // role: 'pic', 'pac' or 'gcs'
  function personHtml(entry, role) {
    const user = entry[role + '_user'];
    if (user) return `<a href="/people/${user.id}">${esc(user.display_name)}</a>`;
    return entry[role] ? esc(entry[role]) : '';
  }

  function crewHtml(entry) {
    const check = entry.pic_check
      ? ` <span style="color:var(--err)" title="${esc(entry.pic_check)}">⚠ (not qualified)</span>` : '';
    return `<div><h3>Crew</h3><div class="kv">
      ${EditFlight.rowHtml('pic', 'PIC', personHtml(entry, 'pic') + check)}
      ${EditFlight.rowHtml('pac', 'PAC', personHtml(entry, 'pac'))}
      ${EditFlight.rowHtml('gcs', 'GCS operator', personHtml(entry, 'gcs'))}
    </div></div>`;
  }

  function projectHtml(entry) {
    if (entry.project_id == null) return '';
    return `<a href="/projects/${entry.project_id}">${esc(entry.project_name || '')}</a>`;
  }

  // Where the operator or category comes from; nothing when it is set on this flight
  function sourceHtml(source, text) {
    return source === 'flight' ? '' : ' ' + muted(text);
  }

  function operatorHtml(entry) {
    if (!entry.operator_name) return '';
    const label = operatorLabel({name: entry.operator_name, registration: entry.operator_registration});
    return esc(label) + sourceHtml(entry.operator_source, OPERATOR_SOURCE[entry.operator_source]);
  }

  function categoryHtml(entry) {
    const source = CATEGORY_SOURCE[entry.category_source] || 'no rule applies';
    const check = entry.category_check ? ` <span style="color:var(--err)">${esc(entry.category_check)}</span>` : '';
    return esc(categoryText(entry)) + sourceHtml(entry.category_source, source) + check;
  }

  function classificationHtml(entry) {
    const name = esc(VERDICTS[entry.verdict] || 'Unknown');
    return `${name} ${muted(entry.verdict_override ? 'set by hand' : 'automatic')}`;
  }

  function operationHtml(entry) {
    return `<div><h3>Operation</h3><div class="kv">
      ${EditFlight.rowHtml('project', 'Project', projectHtml(entry))}
      ${EditFlight.rowHtml('operator', 'Operator', operatorHtml(entry))}
      ${EditFlight.rowHtml('category', 'Category', categoryHtml(entry))}
      ${EditFlight.rowHtml('verdict', 'Classification', classificationHtml(entry))}
      ${EditFlight.rowHtml('tags', 'Tags', tagChips(entry.tags, entry.tags_hidden))}
      ${FlightPreflight.rowsHtml()}
      ${FlightTechnicalLog.rowHtml()}
      ${Modules.html('flight.operation', D, kv)}
    </div></div>`;
  }

  function commentHtml(entry) {
    const comment = entry.comment ? `<span class="note">${esc(entry.comment)}</span>` : muted('No comment');
    return `<div class="comment-block"><h3>Comment</h3>${EditFlight.valueHtml('comment', comment)}</div>`;
  }

  // ---- The line under the summary: what the log says about the kind of flight

  function verdictHtml({assessment}) {
    if (!assessment) return '';
    const verdict = esc(assessment.verdict);
    return `<span class="tag ${verdict}">${verdict}</span> ${esc(assessment.reasons.join(', '))}`;
  }

  function simulationHtml({simulation}) {
    if (simulation == null) return 'Simulation not assessed; reparse with the current parser';
    return simulation.detected ? `<span class="tag">Simulation</span> ${esc(simulation.evidence.join(', '))}` : '';
  }

  function indoorHtml(entry) {
    if (entry.optitrack) {
      const system = entry.external_positioning || 'OptiTrack';
      return system === 'OptiTrack' ? 'Indoor (OptiTrack)' : `Indoor: motion capture (${esc(system)})`;
    }
    if (!entry.indoor) return '';
    return entry.indoor_no_gps ? 'Indoor / no GPS (inferred: no good GPS fix at takeoff or landing; '
      + 'a partial path may exist)' : 'Indoor';
  }

  function statusHtml(entry) {
    const status = joined([verdictHtml(entry), simulationHtml(entry), indoorHtml(entry)]);
    return status ? `<div class="status-line">${status}</div>` : '';
  }

  // ---- All of it

  const MAP_LINK = `<a href="#path" title="Open Path &amp; charts">
    <div id="overviewMap" role="img" aria-label="Flight path"></div></a>`;

  function render() {
    const {entry} = D;
    FlightWeather.renderLogged();
    document.title = `${entry.aircraft} ${fmtTime(entry.takeoff_utc)}`;
    $('summary').innerHTML = `${focusHtml(entry)}
      <div class="summary-body">
        <div class="summary-main">
          <div class="summary-groups">${whenAndWhereHtml(entry)}${crewHtml(entry)}${operationHtml(entry)}${
            FlightTechnicalLog.configurationHtml()}</div>
          ${commentHtml(entry)}
        </div>
        <div class="summary-map">${MAP_LINK}</div>
      </div>
      ${statusHtml(entry)}
      ${LogSources.html()}`;
    OverviewMap.draw();
  }

  return {VERDICTS, render};
})();
