// The Overview tab: the summary of the flight. A value the user may change opens Edit flight at its field.
// From flight-*.js: D, flightId, kv(), fmtTime(), fmtDur(), fmtDist(), LOG_TYPE_NAMES, EditFlight, FlightBattery,
// FlightConfiguration, FlightPlace, FlightPreflight, FlightTechnicalLog, FlightWeather, LinkQuality, LogSources,
// OverviewMap.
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

  // One value of the line: its label, the large value and what goes below it
  function focusItemHtml(label, value, below = '', tip = '') {
    return `<div${tip ? ` title="${esc(tip)}"` : ''}><span class="label">${label}</span>
      <div class="value">${value}</div>${below ? `<div class="below">${below}</div>` : ''}</div>`;
  }

  function goalHtml(entry) {
    const goal = entry.goal ? esc(entry.goal) : muted('Not recorded');
    return `<div class="goal"><span class="label">Flight goal</span>
      <div class="value" title="${esc(entry.goal || '')}">${EditFlight.valueHtml('goal', goal)}</div></div>`;
  }

  function focusHtml(entry) {
    const copyNumber = copyButton(flightId, `flight number ${flightId}`);
    return `<div class="flight-focus">
      ${aircraftHtml(entry)}
      ${goalHtml(entry)}
      ${whenHtml(entry)}
      ${crewHtml(entry)}
      ${focusItemHtml('Flight no.', flightId + copyNumber, '', flightNumberTip())}
      ${focusItemHtml('Flight time', fmtDur(entry.duration_s) || '–')}
    </div>`;
  }

  // ---- When and where, in that line

  // The local time (the agenda's time zone, LOGDB_TIME_ZONE); '' when the times shown are local
  function localTime(time) {
    const zone = D.time_zone;
    const date = new Date(time);
    if (!time || !zone || !Times.utc() || isNaN(date)) return '';
    return date.toLocaleTimeString('en-GB', {timeZone: zone, hour: '2-digit', minute: '2-digit'});
  }

  function localTimesHtml({takeoff_utc: takeoff, landing_utc: landing}) {
    const times = [localTime(takeoff), localTime(landing)].filter(Boolean).join(' – ');
    return times && `<span title="${esc(D.time_zone)}">${times} local</span>`;
  }

  // "16:04 – 16:17"; the landing with its date when that is another day
  function timesText({takeoff_utc: takeoff, landing_utc: landing}) {
    if (!landing) return Times.time(takeoff) || '–';
    const isSameDay = Times.date(landing) === Times.date(takeoff);
    return `${Times.time(takeoff)} – ${isSameDay ? Times.time(landing) : Times.dateTime(landing)}`;
  }

  function timesTip({takeoff_utc: takeoff, landing_utc: landing}) {
    const exact = time => Times.dateTime(time, {seconds: true, label: true});
    return [takeoff && `Takeoff ${exact(takeoff)}`, landing && `Landing ${exact(landing)}`].filter(Boolean).join('\n');
  }

  // The landing place only when it is another one
  function placesHtml(entry) {
    const takeoff = FlightPlace.html('takeoff');
    const isSame = entry.landing_place === entry.takeoff_place && (entry.landing_place || entry.landing_lat == null);
    const landing = isSame ? '' : FlightPlace.html('landing');
    const editable = EditFlight.valueHtml('location', takeoff || muted('No location'));
    return landing ? `${editable} → ${landing}` : editable;
  }

  function whenHtml(entry) {
    const label = esc(Times.date(entry.takeoff_utc) || 'Date') + estimatedDateBadge(entry);
    const times = `<span title="${esc(timesTip(entry))}">${esc(timesText(entry))}</span>`;
    const below = joined([localTimesHtml(entry), placesHtml(entry)]);
    return focusItemHtml(label, EditFlight.valueHtml('date', times), below);
  }

  // ---- The crew, in that line

  // role: 'pic', 'pac' or 'gcs'
  function personHtml(entry, role) {
    const user = entry[role + '_user'];
    if (user) return `<a href="/people/${user.id}">${esc(user.display_name)}</a>`;
    return entry[role] ? esc(entry[role]) : '';
  }

  function crewHtml(entry) {
    const check = entry.pic_check
      ? ` <span style="color:var(--err)" title="${esc(entry.pic_check)}">⚠ (not qualified)</span>` : '';
    const others = [['pac', 'PAC'], ['gcs', 'GCS']].map(([role, label]) => {
      const person = personHtml(entry, role);
      return person && `${label} ${EditFlight.valueHtml(role, person)}`;
    });
    const pic = personHtml(entry, 'pic') || muted('Not recorded');
    return focusItemHtml('PIC', EditFlight.valueHtml('pic', pic) + check, joined(others));
  }

  // ---- The flight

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

  function distanceHtml(entry) {
    const max = fmtDist(entry.max_from_takeoff_m);
    const atLanding = fmtDist(entry.from_takeoff_m);
    const tip = ['Distance flown', max && 'furthest from takeoff', atLanding && `${atLanding} from takeoff at landing`]
      .filter(Boolean).join(' · ');
    const text = joined([fmtDist(entry.distance_m), max && `max ${max}`]);
    return text && `<span title="${esc(tip)}">${text}</span>`;
  }

  function flightHtml(entry) {
    return `<div><h3>Flight</h3><div class="kv">
      ${Modules.html('flight.operation', D, kv)}
      ${kv('Distance', distanceHtml(entry))}
      ${kv('Battery', FlightBattery.summaryHtml(takeoffToLanding(entry, voltageText)))}
      ${kv('<span title="Wind as logged by the aircraft">Wind</span>', takeoffToLanding(entry, windText))}
      ${kv('Datalink', LinkQuality.html())}
      ${FlightConfiguration.summaryHtml()}
    </div></div>`;
  }

  // ---- The operation

  function projectHtml(entry) {
    if (entry.project_id == null) return '';
    return `<a href="/projects/${entry.project_id}">${esc(entry.project_name || '')}</a>`;
  }

  function operatorHtml(entry) {
    const {operator_name: name, operator_registration: registration, operator_source: source} = entry;
    if (!name) return '';
    const tip = joined([operatorLabel({name, registration}), source !== 'flight' && OPERATOR_SOURCE[source]]);
    return `<span title="${esc(tip)}">${esc(name)}</span>`;
  }

  function categoryHtml(entry) {
    const isSetHere = entry.category_source === 'flight';
    const source = isSetHere ? 'Set on this flight' : CATEGORY_SOURCE[entry.category_source] || 'no rule applies';
    const check = entry.category_check
      ? ` <span style="color:var(--err)" title="${esc(entry.category_check)}">${esc(entry.category_check)}</span>` : '';
    return `<span title="${esc(source)}">${esc(categoryText(entry))}</span>${check}`;
  }

  // Only when it is not simply a flight; Edit flight always has it
  function classificationRowHtml(entry) {
    if (entry.verdict === 'flight' && !entry.verdict_override) return '';
    const name = esc(VERDICTS[entry.verdict] || 'Unknown');
    const source = entry.verdict_override ? 'Set by hand' : 'Automatic';
    return EditFlight.rowHtml('verdict', 'Classification', `<span title="${source}">${name}</span>`);
  }

  function operationHtml(entry) {
    return `<div><h3>Operation</h3><div class="kv">
      ${EditFlight.rowHtml('project', 'Project', projectHtml(entry))}
      ${EditFlight.rowHtml('operator', 'Operator', operatorHtml(entry))}
      ${EditFlight.rowHtml('category', 'Category', categoryHtml(entry))}
      ${classificationRowHtml(entry)}
      ${EditFlight.rowHtml('tags', 'Tags', tagChips(entry.tags, entry.tags_hidden))}
      ${FlightPreflight.rowHtml()}
      ${FlightTechnicalLog.rowHtml()}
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
          <div class="summary-groups">${operationHtml(entry)}${flightHtml(entry)}</div>
          ${commentHtml(entry)}
        </div>
        <div class="summary-map">${MAP_LINK}</div>
      </div>
      ${statusHtml(entry)}
      ${LogSources.html()}`;
    OverviewMap.draw();
  }

  // A line that is cut off shows in full on hover
  $('summary').addEventListener('mouseover', event => {
    const cell = event.target.closest('.summary-groups .kv > *');
    if (cell && cell.scrollWidth > cell.clientWidth) cell.title = cell.textContent.trim();
  });

  return {VERDICTS, render};
})();
