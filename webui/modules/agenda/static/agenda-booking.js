// The booking dialog of the Agenda page: make, change, move and delete a booking, and approve or reject it.
// From agenda-state.js: AgendaState, $. From agenda-dates.js: AgendaDates. From agenda-tabs.js: AgendaTabs.
// From agenda-page.js: AgendaPage. From agenda-plan.js: AgendaPlan.
window.AgendaBooking = (() => {
  const {state, canBook, isOperations, item, jsonRequest} = AgendaState;
  const {addDays, addHours, clockOf, isoDate, localTime, spaced} = AgendaDates;
  const FIRST_HOUR = 9;  // of a new booking on another day
  const form = $('bookingForm');
  let editing = null;  // the booking in the dialog; null: a new one

  // ---- Opening

  // The next whole hour when today is shown, else the morning of the first day
  function defaultStart() {
    const now = AgendaState.agendaNow();
    const isTodayShown = AgendaState.daysShown().includes(isoDate(now));
    const start = isTodayShown
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1)
      : addDays(state.firstDay, 0);
    if (start.getHours() === 0) start.setHours(FIRST_HOUR);
    return start;
  }

  // start and end: local times, both optional
  function openNew(start, end) {
    if (isOperations(AgendaState.tabItem())) {
      AgendaPlan.openNew(start, end);
      return;
    }
    // Every item the person may book, not only the one of the open tab: a locked list reads as broken.
    const bookable = state.data.things.filter(canBook);
    const choices = bookable.filter(thing => !isOperations(thing));
    if (!choices.length) {
      if (bookable.length) AgendaPlan.openNew(start, end);
      return;
    }
    const from = start ? new Date(start) : defaultStart();
    const to = end ? new Date(end) : addHours(from, 1);
    show(null, choices, {start: localTime(from), end: localTime(to)});
  }

  // moved {start, end}: the new times after dragging it
  function open(id, moved) {
    const booking = state.data.bookings.find(entry => entry.id === id);
    if (booking) show(booking, [item(booking.thing_id)], moved || booking, !!moved);
  }

  function titleOf(booking, isMoved) {
    if (isMoved) return 'Move booking';
    if (!booking) return 'New booking';
    return booking.can_edit ? 'Edit booking' : 'Booking';
  }

  function show(booking, choices, times, isMoved = false) {
    editing = booking;
    const canEdit = booking ? booking.can_edit : true;
    $('bookingTitle').textContent = titleOf(booking, isMoved);
    paintItems(choices);
    paintOwner(canEdit);
    paintState();
    $('moveNote').hidden = !isMoved;
    if (isMoved) {
      $('moveNote').textContent = `Was ${spaced(booking.start)} – ${spaced(booking.end)}. Save to move it.`;
    }
    $('decideActions').hidden = !booking?.can_decide || isMoved;
    form.description.value = booking ? booking.description : '';
    form.start.value = times.start;
    form.end.value = times.end;
    for (const field of [form.description, form.start, form.end]) field.disabled = !canEdit;
    paintFlags(booking ? booking.flags : []);
    paintApprovalNote();
    $('bookingActions').hidden = !canEdit;
    $('deleteBtn').hidden = !booking;
    $('bookingError').textContent = '';
    $('bookingDialog').showModal();
  }

  // ---- Parts of the dialog

  function paintItems(choices) {
    form.thing_id.innerHTML = choices.map(thing => `<option value="${thing.id}">${esc(thing.name)}</option>`).join('');
    const ofTab = choices.find(thing => thing.id === Number(state.tab));
    if (!editing && ofTab) form.thing_id.value = String(ofTab.id);
    form.thing_id.disabled = !!editing || choices.length < 2;
  }

  // Administrators book for (or hand over to) someone else; others see who booked it.
  function paintOwner(canEdit) {
    const {me, data} = state;
    const mayChoose = !!(me.is_admin && canEdit && data.people);
    const ownerId = editing ? editing.user_id : me.id;
    $('ownerField').hidden = !mayChoose;
    $('bookedBy').hidden = mayChoose;
    $('bookedBy').textContent = 'Booked by ' + (editing ? editing.person : me.display_name);
    if (!mayChoose) return;
    const isListed = data.people.some(person => person.id === ownerId);
    const people = isListed ? data.people : [...data.people, {id: ownerId, name: editing.person}];
    form.user_id.innerHTML = people.map(person =>
      `<option value="${person.id}"${person.id === ownerId ? ' selected' : ''}>${esc(person.name)}</option>`).join('');
  }

  function stateText() {
    if (editing?.status === 'pending') {
      return 'Waiting for approval. It holds this time until it is approved or rejected.';
    }
    if (editing?.status !== 'rejected') return '';
    const note = editing.review_note ? `: ${editing.review_note}` : '';
    return `Not approved${note}. Only you see it; Save asks again, Delete removes it.`;
  }

  function paintState() {
    const status = editing ? editing.status : 'approved';
    $('bookingState').hidden = status === 'approved';
    $('bookingState').className = status;
    $('bookingState').textContent = stateText();
  }

  function flagTitle(flag, thing) {
    if (flag.blocks_overlap) return 'No other booking may overlap this one';
    if (thing.exclusive) return 'May overlap another booking that also ticks this option';
    return 'A label; does not change overlapping';
  }

  function flagHtml(flag, thing, isChecked) {
    const style = flag.colour ? ` style="--c:${esc(flag.colour)}"` : '';
    const exclusive = flag.blocks_overlap ? ' <small>exclusive</small>' : '';
    const checkbox = `<input type="checkbox" value="${flag.id}"${isChecked ? ' checked' : ''}>`;
    return `<label class="flag-chip"${style} title="${flagTitle(flag, thing)}">
      ${checkbox}${flag.colour ? '<i></i>' : ''}${esc(flag.label)}${exclusive}</label>`;
  }

  // The options of the chosen item; checked: ids of the ticked ones
  function paintFlags(checked) {
    const thing = item(Number(form.thing_id.value));
    const flags = thing ? thing.flags : [];
    $('flagField').hidden = !flags.length;
    $('flagChecks').innerHTML = flags.map(flag => flagHtml(flag, thing, checked.includes(flag.id))).join('');
    for (const input of $('flagChecks').querySelectorAll('input')) input.disabled = form.description.disabled;
  }

  // On an item that needs approval: whether Save books it or asks for approval
  function paintApprovalNote() {
    const thing = item(Number(form.thing_id.value));
    const asks = thing && thing.needs_approval && !thing.can_approve && (!editing || editing.can_edit);
    $('approvalNote').hidden = !asks;
    $('approvalNote').textContent = editing
      ? 'This item needs approval: moving it (or asking again) sends a new request.'
      : 'This item needs approval: Save sends a request, which holds the time until an administrator or approver '
        + 'decides.';
  }

  function chooseItem() {
    paintFlags([]);
    paintApprovalNote();
  }

  // ---- Saving and deleting

  function values() {
    const ticked = [...$('flagChecks').querySelectorAll('input:checked')];
    const body = {
      thing_id: Number(form.thing_id.value),
      description: form.description.value,
      start: form.start.value,
      end: form.end.value,
      flags: ticked.map(input => Number(input.value)),
    };
    if (!$('ownerField').hidden) body.user_id = Number(form.user_id.value);
    return body;
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const url = '/api/bookings' + (editing ? '/' + editing.id : '');
    try {
      await api(url, jsonRequest(editing ? 'PUT' : 'POST', values()));
      $('bookingDialog').close();
      AgendaPage.load();
    } catch (error) {
      if (error.status === 403 && error.data.thing_id) {
        $('bookingDialog').close();
        AgendaTabs.openLock(item(error.data.thing_id), 'book');
        return;
      }
      $('bookingError').textContent = error.message;
    }
  };

  function remove() {
    if (!editing) return;
    const booking = editing;
    const when = `${spaced(booking.start)} – ${clockOf(booking.end)}`;
    const question = `Delete <b>${esc(booking.description)}</b> (${esc(item(booking.thing_id).name)}, ${esc(when)})?`;
    actDialog('Delete booking', `<p style="margin:0">${question}</p>`, 'Delete', async errorElement => {
      try {
        await api('/api/bookings/' + booking.id, {method: 'DELETE'});
      } catch (error) {
        errorElement.textContent = error.message;
        return false;
      }
      $('bookingDialog').close();
      AgendaPage.load();
      return true;
    });
  }

  // ---- Approvers (and administrators) decide a pending booking; Reject asks for an optional reason

  const review = body => api(`/api/bookings/${editing.id}/review`, jsonRequest('POST', body));

  async function approve() {
    try {
      await review({action: 'approve'});
      $('bookingDialog').close();
      AgendaPage.load();
    } catch (error) {
      $('bookingError').textContent = error.message;
    }
  }

  function openReject() {
    const when = `${spaced(editing.start)} – ${clockOf(editing.end)}`;
    $('rejectWhat').textContent = `${editing.person} · ${item(editing.thing_id).name}, ${when}. `
      + 'The time is free again; they can ask again.';
    $('rejectForm').reason.value = '';
    $('rejectError').textContent = '';
    $('rejectDialog').showModal();
  }

  $('rejectForm').onsubmit = async event => {
    event.preventDefault();
    const reason = $('rejectForm').reason.value.trim();
    try {
      await review(reason ? {action: 'reject', reason} : {action: 'reject'});
      $('rejectDialog').close();
      $('bookingDialog').close();
      AgendaPage.load();
    } catch (error) {
      $('rejectError').textContent = error.message;
    }
  };

  return {openNew, open, chooseItem, remove, approve, openReject};
})();
