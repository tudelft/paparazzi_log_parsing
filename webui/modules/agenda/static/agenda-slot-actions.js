// The buttons of the slot dialog on the Agenda page: link flights, enter the booking number, approve, change or remove
// a team, and change the time of the slot or cancel it.
// From agenda-state.js: AgendaState, $. From agenda-dates.js: AgendaDates. From agenda-providers.js: AgendaProviders.
// From agenda-slot.js: AgendaSlot. From agenda-plan.js: AgendaPlan. From agenda-page.js: AgendaPage.
window.AgendaSlotActions = (() => {
  const {state, jsonRequest} = AgendaState;
  const isLive = team => team.status !== 'rejected';
  const teamOf = id => AgendaSlot.shown().teams.find(team => team.id === id);
  const slotText = slot => `${esc(slot.place)}, ${esc(AgendaDates.span(slot.start, slot.end))}`;

  // Sends a change; true when it worked, else the error is in errorElement (as actDialog wants it)
  async function send(url, options, errorElement) {
    try {
      await api(url, options);
    } catch (error) {
      errorElement.textContent = error.message;
      return false;
    }
    return true;
  }

  // The same, then the agenda and the slot are loaded again
  async function sendAndReopen(url, options, errorElement) {
    if (!await send(url, options, errorElement)) return false;
    await AgendaPage.load();
    AgendaSlot.reopen();
    return true;
  }

  // ---- Flights and the booking number

  // action: link, unlink
  async function linkFlight(teamId, flightId, action) {
    const options = jsonRequest('POST', {flight_id: flightId, action});
    if (await send(`/api/operations/teams/${teamId}/flights`, options, $('slotError'))) AgendaSlot.reopen();
  }

  // Administrators, once the slot is booked at the location; empty: requested again
  function enterNumber() {
    const {external} = AgendaSlot.shown();
    const body = `
      <label class="field">${esc(external.provider || 'External')} booking number
        <input id="opRef" maxlength="80" value="${esc(external.ref || '')}" placeholder="e.g. 48213">
      </label>
      <p class="mute" style="margin:6px 0 0;font-size:12px">Empty sets it back to Requested.</p>`;
    actDialog('Booking number', body, 'Save', errorElement => sendAndReopen(
      `/api/operations/${AgendaSlot.shown().id}/external`, jsonRequest('POST', {ref: $('opRef').value}), errorElement));
  }

  // ---- Teams

  const editTeam = id => AgendaPlan.edit(AgendaSlot.shown(), teamOf(id));

  // action: approve, reject (asks for an optional reason)
  function decideTeam(id, action) {
    const review = (body, errorElement) =>
      sendAndReopen(`/api/operations/teams/${id}/review`, jsonRequest('POST', body), errorElement);
    if (action === 'approve') {
      review({action}, $('slotError'));
      return;
    }
    const body = `<p style="margin:0 0 8px">${esc(teamOf(id).pic)} · ${slotText(AgendaSlot.shown())}.</p>
      <label class="field">Reason (optional, mailed to them)
        <textarea id="opReason" maxlength="500"></textarea></label>`;
    actDialog('Reject flight plan', body, 'Reject', errorElement => {
      const reason = $('opReason').value.trim();
      return review(reason ? {action, reason} : {action}, errorElement);
    });
  }

  function leaveTeam(id) {
    const slot = AgendaSlot.shown();
    const {pic, pic_id: picId} = teamOf(id);
    const isMine = picId === state.me.id;
    const isLast = slot.teams.filter(isLive).length <= 1;
    const question = `Take ${isMine ? 'your' : esc(pic) + "'s"} team out of ${slotText(slot)}?`
      + (isLast ? ' It is the last team: the slot is removed.' : '')
      + (isMine ? '' : ` ${esc(pic)} gets an email about it.`);
    const [title, ok] = isMine ? ['Leave slot', 'Leave'] : ['Remove team', 'Remove'];
    actDialog(title, `<p style="margin:0">${question}</p>`, ok, errorElement => removeTeam(id, errorElement));
  }

  async function removeTeam(id, errorElement) {
    let answer;
    try {
      answer = await api('/api/operations/teams/' + id, {method: 'DELETE'});
    } catch (error) {
      errorElement.textContent = error.message;
      return false;
    }
    await AgendaPage.load();
    if (answer.slot_removed) $('slotDialog').close();
    else AgendaSlot.reopen();
    return true;
  }

  // ---- The slot

  function mailedText(external) {
    if (!external) return '';
    const provider = AgendaProviders.of(external);
    if (provider) return provider.cancelText(external);
    return ` ${esc(external.provider || 'The location')} is mailed the cancellation.`;
  }

  function cancel() {
    const slot = AgendaSlot.shown();
    const teams = slot.teams.filter(isLive);
    const others = [...new Set(teams.filter(team => team.pic_id !== state.me.id).map(team => team.pic))];
    const who = teams.length === 1 ? 'its team' : `all ${teams.length} teams`;
    const othersText = others.length
      ? ` ${esc(others.join(', '))} ${others.length === 1 ? 'gets' : 'get'} an email.` : '';
    const question = `Cancel ${slotText(slot)} with ${who}?${othersText}${mailedText(slot.external)}`;
    actDialog('Cancel slot', `<p style="margin:0">${question}</p>`, 'Cancel slot', async errorElement => {
      const url = '/api/operations/' + AgendaSlot.shown().id;
      if (!await send(url, {method: 'DELETE'}, errorElement)) return false;
      $('slotDialog').close();
      await AgendaPage.load();
      return true;
    });
  }

  const PROVIDER_PART_HTML = `<section class="op-sec" id="moveBlocks"
    style="position:relative;font-size:13px;margin-top:10px"></section>`;

  // The booking provider of the location has its own part in the dialog
  function changeTime() {
    const slot = AgendaSlot.shown();
    const provider = slot.geometry && AgendaProviders.of(slot.external);
    let choice = null;  // {body(), refresh()} of the provider
    const body = `
      <div class="two">
        <label class="field">Start<input id="opStart" type="datetime-local" value="${esc(slot.start)}"></label>
        <label class="field">End<input id="opEnd" type="datetime-local" value="${esc(slot.end)}"></label>
      </div>
      ${provider ? PROVIDER_PART_HTML : ''}`;
    actDialog('Change time', body, 'Save', errorElement => {
      const times = {start: $('opStart').value, end: $('opEnd').value, ...(choice ? choice.body() : {})};
      return sendAndReopen('/api/operations/' + AgendaSlot.shown().id, jsonRequest('PUT', times), errorElement);
    });
    if (!provider) return;
    $('actDialog').style.width = 'min(560px, calc(100% - 32px))';
    choice = provider.changeTime(slot, {el: $('moveBlocks'), start: $('opStart'), end: $('opEnd')});
    $('opStart').onchange = $('opEnd').onchange = choice.refresh;
    choice.refresh();
  }

  return {linkFlight, enterNumber, editTeam, decideTeam, leaveTeam, cancel, changeTime};
})();
