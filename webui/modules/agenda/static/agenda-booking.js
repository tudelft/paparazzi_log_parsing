function paintFlagChecks(checked) {
  const f = $('bookingForm');
  const t = item(+f.thing_id.value);
  $('flagField').hidden = !(t && t.flags.length);
  $('flagChecks').innerHTML = (t ? t.flags : []).map(x => `<label class="flag-chip"${x.colour ? ` style="--c:${esc(x.colour)}"` : ''}
    title="${x.blocks_overlap ? 'No other booking may overlap this one' : t.exclusive ? 'May overlap another booking that also ticks this option' : 'A label; does not change overlapping'}">
    <input type="checkbox" value="${x.id}"${checked.includes(x.id) ? ' checked' : ''}>${x.colour ? '<i></i>' : ''}${esc(x.label)}${x.blocks_overlap ? ' <small>exclusive</small>' : ''}</label>`).join('');
  const disabled = f.description.disabled;
  $('flagChecks').querySelectorAll('input').forEach(i => { i.disabled = disabled; });
}
function openBooking(start, id, end, moved) {
  if (!id && isOps(current())) return openPlan(start, end);
  const b = id ? data.bookings.find(x => x.id === id) : null;
  editing = b;
  const f = $('bookingForm');
  const canEdit = b ? b.can_edit : true;
  // every item the person may book, the one of the open tab first chosen (not only that one: a locked list reads as broken)
  const choices = b ? [item(b.thing_id)] : data.things.filter(t => canBookItem(t) && !isOps(t));
  if (!choices.length && !b && data.things.some(t => isOps(t) && canBookItem(t))) return openPlan(start, end);
  if (!choices.length) return;
  f.thing_id.innerHTML = choices.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
  if (!b && choices.some(t => t.id === +tab)) f.thing_id.value = String(+tab);
  f.thing_id.disabled = !!b || choices.length < 2;
  $('bookingTitle').textContent = moved ? 'Move booking' : b ? (canEdit ? 'Edit booking' : 'Booking') : 'New booking';
  const owner = me.is_admin && canEdit && data.people;  // administrators book for (or hand over to) someone else
  const ownerId = b ? b.user_id : me.id;
  $('ownerField').hidden = !owner;
  if (owner) f.user_id.innerHTML = (data.people.some(x => x.id === ownerId) ? data.people : [...data.people, {id: ownerId, name: b.person}])
    .map(x => `<option value="${x.id}"${x.id === ownerId ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  $('bookedBy').hidden = !!owner;
  $('bookedBy').textContent = 'Booked by ' + (b ? b.person : me.display_name);
  $('moveNote').hidden = !moved;
  if (moved) $('moveNote').textContent = `Was ${b.start.replace('T', ' ')} – ${b.end.replace('T', ' ')}. Save to move it.`;
  const st = b ? b.status : 'approved';
  $('bookingState').hidden = st === 'approved';
  $('bookingState').className = st;
  $('bookingState').textContent = st === 'pending' ? 'Waiting for approval. It holds this time until it is approved or rejected.'
    : st === 'rejected' ? 'Not approved' + (b.review_note ? `: ${b.review_note}` : '') + '. Only you see it; Save asks again, Delete removes it.' : '';
  $('decideActions').hidden = !(b && b.can_decide && !moved);
  let from;
  if (start) from = new Date(start);
  else {
    const now = new Date();
    from = isoDate(now) >= isoDate(monday) && isoDate(now) <= isoDate(addDays(monday, nDays() - 1))
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1) : addDays(monday, 0);
    if (from.getHours() === 0) from.setHours(9);
  }
  let to = new Date(from);
  to.setHours(to.getHours() + 1);
  if (end) to = new Date(end);
  f.description.value = b ? b.description : '';
  f.start.value = moved ? moved.start : b ? b.start : local(from);
  f.end.value = moved ? moved.end : b ? b.end : local(to);
  [f.description, f.start, f.end].forEach(el => { el.disabled = !canEdit; });
  paintFlagChecks(b ? b.flags : []);
  paintApprovalNote();
  $('bookingActions').hidden = !canEdit;
  $('deleteBtn').hidden = !b;
  $('bookingError').textContent = '';
  $('bookingDialog').showModal();
}
// On an item that needs approval, say whether Save books it or asks for approval.
function paintApprovalNote() {
  const f = $('bookingForm'), t = item(+f.thing_id.value), b = editing;
  const asks = t && t.needs_approval && !t.can_approve && (!b || b.can_edit);
  $('approvalNote').hidden = !asks;
  $('approvalNote').textContent = !b ? 'This item needs approval: Save sends a request, which holds the time until an administrator or approver decides.'
    : 'This item needs approval: moving it (or asking again) sends a new request.';
}
// Approvers (and administrators) decide a pending booking in the agenda; Reject asks for an optional reason.
async function decide(action, reason) {
  try {
    await api(`/api/bookings/${editing.id}/review`, json('POST', reason ? {action, reason} : {action}));
    $('bookingDialog').close();
    load();
  } catch (e) { $('bookingError').textContent = e.message; }
}
function openReject() {
  $('rejectWhat').textContent = `${editing.person} · ${item(editing.thing_id).name}, ${editing.start.replace('T', ' ')} – ${editing.end.slice(11)}. The time is free again; they can ask again.`;
  $('rejectForm').reason.value = '';
  $('rejectError').textContent = '';
  $('rejectDialog').showModal();
}
$('rejectForm').onsubmit = async event => {
  event.preventDefault();
  const reason = event.target.reason.value.trim();
  try {
    await api(`/api/bookings/${editing.id}/review`, json('POST', reason ? {action: 'reject', reason} : {action: 'reject'}));
    $('rejectDialog').close();
    $('bookingDialog').close();
    load();
  } catch (e) { $('rejectError').textContent = e.message; }
};
$('bookingForm').onsubmit = async event => {
  event.preventDefault();
  const f = event.target;
  const body = {thing_id: +f.thing_id.value, description: f.description.value, start: f.start.value, end: f.end.value,
    flags: [...$('flagChecks').querySelectorAll('input:checked')].map(i => +i.value)};
  if (!$('ownerField').hidden) body.user_id = +f.user_id.value;
  try {
    await api('/api/bookings' + (editing ? '/' + editing.id : ''), json(editing ? 'PUT' : 'POST', body));
    $('bookingDialog').close();
    load();
  } catch (e) {
    if (e.status === 403 && e.data.thing_id) { $('bookingDialog').close(); lock(item(e.data.thing_id), 'book'); return; }
    $('bookingError').textContent = e.message;
  }
};
function removeBooking() {
  if (!editing) return;
  const b = editing;
  actDialog('Delete booking', `<p style="margin:0">Delete <b>${esc(b.description)}</b> (${esc(item(b.thing_id).name)}, ${esc(b.start.replace('T', ' '))} – ${esc(b.end.slice(11))})?</p>`,
    'Delete', async out => {
      try { await api('/api/bookings/' + b.id, {method: 'DELETE'}); } catch (e) { out.textContent = e.message; return false; }
      $('bookingDialog').close();
      load();
      return true;
    });
}
