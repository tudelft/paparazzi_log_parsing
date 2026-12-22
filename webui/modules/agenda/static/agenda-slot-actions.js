async function linkFlight(teamId, flightId, action) {
  try { await api(`/api/operations/teams/${teamId}/flights`, json('POST', {flight_id: flightId, action})); }
  catch (e) { $('slotError').textContent = e.message; return; }
  openSlot(slotOpen.id);
}
// Administrators: the booking number once the slot is booked externally (empty: requested again).
function setBookingNumber() {
  const x = slotOpen.external;
  actDialog('Booking number', `<label class="field">${esc(x.provider || 'External')} booking number<input id="opRef" maxlength="80" value="${esc(x.ref || '')}" placeholder="e.g. 48213"></label>
    <p class="mute" style="margin:6px 0 0;font-size:12px">Empty sets it back to Requested.</p>`, 'Save', async out => {
    try { await api(`/api/operations/${slotOpen.id}/external`, json('POST', {ref: $('opRef').value})); }
    catch (e) { out.textContent = e.message; return false; }
    await load();
    openSlot(slotOpen.id);
    return true;
  });
}
function toggleSlotPrep(id) { slotPrep = slotPrep === id ? null : id; openSlot(slotOpen.id); }
function decideTeam(id, action) {
  const t = slotOpen.teams.find(x => x.id === id);
  const send = async (reason, out) => {
    try { await api(`/api/operations/teams/${id}/review`, json('POST', reason ? {action, reason} : {action})); }
    catch (e) { out.textContent = e.message; return false; }
    await load();
    openSlot(slotOpen.id);
    return true;
  };
  if (action === 'approve') return send(null, $('slotError'));
  actDialog('Reject flight plan', `<p style="margin:0 0 8px">${esc(t.pic)} · ${esc(slotOpen.place)}, ${esc(span(slotOpen.start, slotOpen.end))}.</p>
    <label class="field">Reason (optional, mailed to them)<textarea id="opReason" maxlength="500"></textarea></label>`, 'Reject',
    out => send($('opReason').value.trim(), out));
}
function cancelSlot() {
  const live = slotOpen.teams.filter(x => x.status !== 'rejected');
  const others = [...new Set(live.filter(t => t.pic_id !== me.id).map(t => t.pic))];
  actDialog('Cancel slot', `<p style="margin:0">Cancel ${esc(slotOpen.place)}, ${esc(span(slotOpen.start, slotOpen.end))} with ${live.length === 1 ? 'its team' : 'all ' + live.length + ' teams'}?`
    + (others.length ? ` ${esc(others.join(', '))} ${others.length === 1 ? 'gets' : 'get'} an email.` : '')
    + (slotOpen.external ? providerOf(slotOpen.external) ? providerOf(slotOpen.external).cancelText(slotOpen.external)
      : ` ${esc(slotOpen.external.provider || 'The location')} is mailed the cancellation.` : '') + '</p>',
    'Cancel slot', async out => {
      try { await api('/api/operations/' + slotOpen.id, {method: 'DELETE'}); } catch (e) { out.textContent = e.message; return false; }
      $('slotDialog').close();
      await load();
      return true;
    });
}
function leaveTeam(id) {
  const t = slotOpen.teams.find(x => x.id === id), last = slotOpen.teams.filter(x => x.status !== 'rejected').length <= 1;
  const own = t.pic_id === me.id;
  actDialog(own ? 'Leave slot' : 'Remove team', `<p style="margin:0">Take ${own ? 'your' : esc(t.pic) + "'s"} team out of ${esc(slotOpen.place)}, ${esc(span(slotOpen.start, slotOpen.end))}?${last ? ' It is the last team: the slot is removed.' : ''}${own ? '' : ' ' + esc(t.pic) + ' gets an email about it.'}</p>`,
    own ? 'Leave' : 'Remove', async out => {
      let d;
      try { d = await api('/api/operations/teams/' + id, {method: 'DELETE'}); } catch (e) { out.textContent = e.message; return false; }
      await load();
      if (d.slot_removed) $('slotDialog').close(); else openSlot(slotOpen.id);
      return true;
    });
}
function moveSlot() {
  const x = slotOpen.external, provider = slotOpen.geometry && providerOf(x);  // its own part of the dialog, if any
  let choice = null;  // {body(), refresh()} of the provider
  actDialog('Change time', `<div class="two"><label class="field">Start<input id="opStart" type="datetime-local" value="${esc(slotOpen.start)}"></label>
    <label class="field">End<input id="opEnd" type="datetime-local" value="${esc(slotOpen.end)}"></label></div>`
    + (provider ? '<section class="op-sec" id="moveBlocks" style="position:relative;font-size:13px;margin-top:10px"></section>' : ''), 'Save', async out => {
    const body = {start: $('opStart').value, end: $('opEnd').value, ...(choice ? choice.body() : {})};
    try { await api('/api/operations/' + slotOpen.id, json('PUT', body)); }
    catch (e) { out.textContent = e.message; return false; }
    await load();
    openSlot(slotOpen.id);
    return true;
  });
  if (!provider) return;
  $('actDialog').style.width = 'min(560px, calc(100% - 32px))';
  choice = provider.changeTime(slotOpen, {el: $('moveBlocks'), start: $('opStart'), end: $('opEnd')});
  $('opStart').onchange = $('opEnd').onchange = choice.refresh;
  choice.refresh();
}
