// The slot dialog of the Agenda page (Outdoor operations): how the slot is booked at the location, its teams with their
// flights and preparation, and other flights there.
// From agenda-state.js: AgendaState, $. From agenda-dates.js: AgendaDates. From agenda-providers.js: AgendaProviders.
// From agenda-preparation.js: AgendaPreparation. From agenda-map.js: AgendaMap. From agenda-page.js: AgendaPage.
// From uas_zones.js: UasZones. Its buttons: agenda-slot-actions.js.
window.AgendaSlot = (() => {
  const {state, inAgendaZone} = AgendaState;
  const {clockOf, dayOf, moment, span} = AgendaDates;
  const LOOK_AGAIN_MS = 6000;
  const STATUS_LABELS = {approved: 'Booked', pending: 'Waiting for approval', rejected: 'Not approved'};
  let slot = null;  // the slot in the dialog, or last in it
  let lookAgainTimer = null;
  let openTeamId = null;  // the team whose preparation is shown

  const shown = () => slot;
  const reopen = () => open(slot.id);

  // ---- Opening

  async function open(id) {
    try {
      slot = await api('/api/operations/' + id);
    } catch (error) {
      $('err').textContent = error.message;
      return;
    }
    reloadWhenChanged(slot);
    $('slotTitle').innerHTML = titleHtml();
    $('slotBody').innerHTML = externalHtml() + teamsHtml() + otherFlightsHtml();
    $('slotActions').innerHTML = actionsHtml();
    $('slotError').textContent = '';
    if (!$('slotDialog').open) $('slotDialog').showModal();
    lookAgainWhileTrying();
    paintMap();
  }

  // Opening a slot looks at the location again: when its booking changed, the agenda behind it is drawn again.
  function reloadWhenChanged({id, external}) {
    const operation = state.data.bookings.find(booking => booking.id === id)?.operation;
    if (operation && external && operation.external_status !== external.status) AgendaPage.load();
  }

  // The slot is being booked at the location: look again while the dialog shows it. One timer, however often the slot
  // is opened.
  function lookAgainWhileTrying() {
    clearTimeout(lookAgainTimer);
    const {id, external} = slot;
    if (!external?.trying) return;
    lookAgainTimer = setTimeout(() => {
      if ($('slotDialog').open && slot?.id === id) open(id);
    }, LOOK_AGAIN_MS);
  }

  function togglePreparation(teamId) {
    openTeamId = openTeamId === teamId ? null : teamId;
    reopen();
  }

  async function paintMap() {
    const team = openTeamId && slot.teams.find(entry => entry.id === openTeamId);
    if (!team) return;
    const {shape} = slot.geometry;
    try {
      await AgendaMap.load();
      const map = AgendaMap.create('prepMap');
      UasZones.attach(map);
      AgendaMap.draw(map, L.layerGroup().addTo(map), shape, team.preparation.area);
    } catch {
      // without a map the text still tells it
    }
  }

  const titleHtml = () => `${esc(slot.place)} · ${esc(span(slot.start, slot.end))}
    <small class="mute" style="font-weight:400"
      title="The slot's reference: in its booking mails and on its bookings at the location">S${slot.id}</small>`;

  // ---- The booking at the location

  const agendaMoment = time => time ? moment(inAgendaZone(time)) : '';

  function numberButtonHtml(external) {
    if (!external.can_set) return '';
    const label = external.status === 'booked' ? 'Edit…' : 'Enter booking number…';
    return `<button type="button" class="sec" style="padding:1px 8px;font-size:12px"
      onclick="AgendaSlotActions.enterNumber()">${label}</button>`;
  }

  function mailText(external) {
    const parts = [`${agendaMoment(external.requested_at)}, mailed to ${external.mail_to}`];
    if (external.book_by) parts.push('book by ' + moment(external.book_by));
    if (external.reminded_at) parts.push('reminder mailed ' + agendaMoment(external.reminded_at));
    return parts.join(' · ');
  }

  function externalHtml() {
    const {external} = slot;
    if (!external) return '';
    const provider = AgendaProviders.of(external);
    if (provider) return provider.slotHTML(slot);
    const isBooked = external.status === 'booked';
    const detail = isBooked ? `${esc(external.ref)} · entered by ${esc(external.booked_by || '?')}` : 'not booked yet';
    return `<dl class="op-ext">
      <dt>${esc(external.provider || 'External booking')}</dt>
      <dd><span class="op-st ${isBooked ? 'approved' : 'pending'}">${isBooked ? 'Booked' : 'Requested'}</span>
        ${detail} ${numberButtonHtml(external)}</dd>
      <dt>Requested</dt>
      <dd>${esc(mailText(external))}</dd>
    </dl>`;
  }

  // ---- Flights

  // The local takeoff time, with the date when that is another day
  function flightTime(flight) {
    const takeoff = flight.takeoff_local;
    if (!takeoff) return 'Flight ' + flight.flight_id;
    return dayOf(takeoff) === dayOf(slot.start) ? clockOf(takeoff) : `${dayOf(takeoff)} ${clockOf(takeoff)}`;
  }

  const flightTitle = flight => [
    `Flight ${flight.flight_id}`,
    flight.takeoff_utc ? `takeoff ${flight.takeoff_utc.slice(11, 19)}Z` : '',
    flight.aircraft,
    flight.pic ? 'PIC ' + flight.pic : '',
    flight.automatic ? 'matched by place, time and crew or aircraft' : 'linked by hand',
  ].filter(Boolean).join(' · ');

  function teamFlightHtml(team, flight) {
    const title = esc(flightTitle(flight));
    const link = `<a href="/flight/${flight.flight_id}" title="${title}">${esc(flightTime(flight))}</a>`;
    if (!team.can_link) return link;
    return `${link}<button type="button" title="Not this team's flight" aria-label="Unlink flight ${flight.flight_id}"
      onclick="AgendaSlotActions.linkFlight(${team.id}, ${flight.flight_id}, 'unlink')">✕</button>`;
  }

  function flightsHtml(team) {
    if (!team.flights.length) return 'No flights linked yet';
    return 'Flights: ' + team.flights.map(flight => teamFlightHtml(team, flight)).join(' ');
  }

  function otherFlightHtml(flight, teams) {
    const id = flight.flight_id;
    const buttons = teams.map(team => `<button type="button" class="sec"
      onclick="AgendaSlotActions.linkFlight(${team.id}, ${id}, 'link')">Link to ${esc(team.pic)}</button>`);
    return `<tr>
      <td><a href="/flight/${id}">${esc(flightTime(flight))}</a></td>
      <td>${esc(flight.aircraft || '–')}</td>
      <td>${esc(flight.pic || '–')}</td>
      <td class="acts">${buttons.join(' ')}</td>
    </tr>`;
  }

  function otherFlightsHtml() {
    if (!slot.other_flights.length) return '';
    const teams = slot.teams.filter(team => team.can_link && team.status !== 'rejected');
    return `<h3 style="margin:12px 0 4px;font-size:14px">Other flights here</h3>
      <p class="mute" style="margin:0 0 4px;font-size:12px">At ${esc(slot.place)} during the slot, but not by a team's
        PIC, crew or aircraft.</p>
      <table class="op-teams">${slot.other_flights.map(flight => otherFlightHtml(flight, teams)).join('')}</table>`;
  }

  // ---- Teams

  const names = entries => esc(entries.map(entry => entry.name).join(', ') || '–');

  function noteHtml(text, title = '') {
    if (!text) return '';
    return `<div class="mute" style="font-size:12px"${title ? ` title="${title}"` : ''}>${esc(text)}</div>`;
  }

  const decideButtonsHtml = team => `
    <button type="button" onclick="AgendaSlotActions.decideTeam(${team.id}, 'approve')">Approve</button>
    <button type="button" class="danger" onclick="AgendaSlotActions.decideTeam(${team.id}, 'reject')">Reject</button>`;

  function editButtonsHtml(team) {
    const isMine = team.pic_id === state.me.id;
    const title = `Take ${isMine ? 'your' : esc(team.pic) + "'s"} team out of this slot`;
    return `
    <button type="button" class="sec" onclick="AgendaSlotActions.editTeam(${team.id})">Edit</button>
    <button type="button" class="danger" onclick="AgendaSlotActions.leaveTeam(${team.id})"
      title="${title}">${isMine ? 'Leave…' : 'Remove…'}</button>`;
  }

  function teamHtml(team) {
    const isOpen = openTeamId === team.id;
    return `<tr>
      <td><strong>${esc(team.pic)}</strong>
        ${noteHtml(team.goal)}
        ${noteHtml(team.choice, 'Operator and category chosen for its flights')}
        <div class="op-flights">${flightsHtml(team)}</div></td>
      <td>${names(team.projects)}</td>
      <td>${names(team.crew)}</td>
      <td>${names(team.drones)}</td>
      <td><span class="op-st ${team.status}"
        title="${esc(team.review_note || '')}">${STATUS_LABELS[team.status]}</span></td>
      <td class="acts">
        <button type="button" class="sec" onclick="AgendaSlot.togglePreparation(${team.id})"
          aria-expanded="${isOpen}">Preparation ${isOpen ? '▾' : '▸'}</button>
        ${team.can_decide ? decideButtonsHtml(team) : ''}
        ${team.can_edit ? editButtonsHtml(team) : ''}
      </td>
    </tr>
    ${isOpen ? preparationHtml(team.preparation) : ''}`;
  }

  const teamsHtml = () => `<table class="op-teams">
    <tr><th>PIC</th><th>Project</th><th>Crew</th><th>Aircraft</th><th></th><th></th></tr>
    ${slot.teams.map(teamHtml).join('')}
  </table>`;

  // ---- The preparation, as it was planned

  function plannedAreaHtml({area, zones}) {
    if (!area) return 'Planned before flight areas were kept.';
    const whose = area.own_area ? 'own flight area' : "the location's flight area";
    const heightText = area.height_m ? `Maximum height ${area.height_m} m · ${whose}. ` : '';
    return heightText + AgendaPreparation.areaText(area, slot.geometry)
      + AgendaPreparation.zonesHtml(area.area && zones);
  }

  function preparationHtml(preparation) {
    const {notam} = preparation;
    const preparedAt = AgendaDates.spaced(preparation.prepared_at || '').slice(0, 16);
    return `<tr class="op-prep"><td colspan="6"><div class="op-cols">
      <div>
        <section class="op-sec">
          <h3>Flight area and ground risk buffer <small>1:1</small></h3>
          <div class="op-map" id="prepMap"></div>
          <p style="margin:4px 0 0;font-size:13px">${plannedAreaHtml(preparation)}</p>
        </section>
      </div>
      <div>
        <section class="op-sec">
          <h3>Weather <small>as planned ${esc(preparedAt)} UTC</small></h3>
          ${AgendaPreparation.weatherHtml(preparation.weather)}
        </section>
        <section class="op-sec">
          <h3>Checks</h3>
          ${AgendaPreparation.checksHtml(preparation.checks)}
        </section>
        <section class="op-sec">
          <h3>Airspace and NOTAMs</h3>
          ${notam?.checked ? '✓ Checked' : '! Not checked'}${notam?.reference ? ' · ' + esc(notam.reference) : ''}
        </section>
      </div>
    </div></td></tr>`;
  }

  // ---- Buttons of the slot

  function actionsHtml() {
    const button = (style, action, label) =>
      `<button type="button" class="${style}" onclick="${action}">${label}</button>`;
    return [
      slot.can_join ? button('primary', 'AgendaPlan.join(AgendaSlot.shown())', 'Join this slot…') : '',
      slot.can_move ? button('sec', 'AgendaSlotActions.changeTime()', 'Change time…') : '',
      slot.can_cancel ? button('danger', 'AgendaSlotActions.cancel()', 'Cancel slot…') : '',
      button('sec', "$('slotDialog').close()", 'Close'),
    ].filter(Boolean).join(' ');
  }

  return {shown, open, reopen, togglePreparation};
})();
