// The agenda in the People approval queue (modules/agenda, page hook people.approvals of people.html): bookings
// (agendas that need approval) and flight plans (Outdoor operations teams whose qualification needs approval), waiting
// and decided. Bookings get the negative ids -booking id and flight plans -(2e9 + team id), apart from the others.
(() => {
  const FIRST_PLAN_ID = 2e9;

  document.head.insertAdjacentHTML('beforeend', `<style>
  .aq-kind.booking, .aq-kind.operation { background:color-mix(in srgb, var(--ok) 15%, transparent); color:var(--ok); }
</style>`);

  const dayOf = time => time.slice(0, 10);
  const joined = parts => parts.filter(Boolean).join(' · ');
  const personLink = entry => `<a href="/people/${entry.user_id}">${esc(entry.person)}</a>`;

  // "Tue 7 Jan 10:00–12:00" (local wall-clock times)
  function span({start, end}) {
    const day = new Date(dayOf(start) + 'T00:00')
      .toLocaleDateString('en-GB', {weekday: 'short', day: 'numeric', month: 'short'});
    const endDay = dayOf(end) === dayOf(start) ? '' : dayOf(end) + ' ';
    return `${day} ${start.slice(11)}–${endDay}${end.slice(11)}`;
  }

  // What both kinds have; dd(label, html): one row of the panel
  const what = entry => `${entry.what} · ${span(entry)}`;

  // ---- Bookings

  const agendaLink = (entry, name) =>
    `<a href="/agenda?item=${entry.thing_id}&amp;week=${esc(dayOf(entry.start))}">${esc(name)}</a>`;

  function bookingRows(booking, name, dd) {
    dd('Agenda', agendaLink(booking, name));
    dd('When', esc(span(booking)));
    dd('Description', esc(booking.description));
    dd('Options', esc(booking.flags.join(', ')));
  }

  const BOOKINGS = {
    kind: 'booking',
    label: 'Booking',
    plural: 'Bookings',
    async load(optional) {
      const {bookings} = await optional('/api/admin/booking-pending', 'bookings');
      return bookings.map(booking => ({
        ...booking,
        id: -booking.id,
        booking_id: booking.id,
        kind: 'booking',
        category: booking.thing,
        can_approve: true,
      }));
    },
    review: booking => `/api/bookings/${booking.booking_id}/review`,
    details: booking => joined([span(booking), booking.description, ...booking.flags]),
    panel(booking, dd) {
      bookingRows(booking, booking.thing, dd);
      dd('Person', personLink(booking));
    },
    reject: booking => `${booking.person} · ${booking.thing}, ${span(booking)}. `
      + 'The time is free again; they can ask again.',
    what,
    history: (booking, dd) => bookingRows(booking, booking.what, dd),
  };

  // ---- Flight plans

  const placeLink = (entry, name) => `<a href="/agenda?week=${esc(dayOf(entry.start))}">${esc(name)}</a>`;

  function checksText(plan) {
    const failed = (plan.checks || []).filter(check => !check.ok).length;
    return failed ? `${failed} check${failed === 1 ? '' : 's'} not met` : 'checks met';
  }

  function checkHtml(check) {
    const mark = check.ok ? '✓' : '<span class="aq-warn">!</span>';
    return `${mark} ${esc(check.who)}: ${esc(check.what)} <span class="mute">${esc(check.detail)}</span>`;
  }

  function notamHtml({notam}) {
    if (!notam?.checked) return '<span class="aq-warn">Not checked</span>';
    return 'Checked' + (notam.reference ? ' · ' + esc(notam.reference) : '');
  }

  const FLIGHT_PLANS = {
    kind: 'operation',
    label: 'Flight plan',
    plural: 'Flight plans',
    async load(optional) {
      const {teams} = await optional('/api/admin/operation-pending', 'teams');
      return teams.map(team => ({
        ...team,
        id: -(FIRST_PLAN_ID + team.id),
        team_id: team.id,
        kind: 'operation',
        category: team.place,
        can_approve: true,
      }));
    },
    review: plan => `/api/operations/teams/${plan.team_id}/review`,
    details: plan => joined([
      span(plan),
      plan.project,
      checksText(plan),
      plan.notam?.checked ? 'NOTAMs checked' : 'NOTAMs not checked',
    ]),
    panel(plan, dd) {
      dd('Location', placeLink(plan, plan.place));
      dd('When', esc(span(plan)));
      dd('Project', esc(plan.project));
      dd('Crew', esc(plan.crew.join(', ')));
      dd('Aircraft', esc((plan.drones || []).join(', ')));
      dd('Goal', esc(plan.goal));
      dd('Checks', (plan.checks || []).map(checkHtml).join('<br>') || '<span class="mute">None</span>');
      dd('NOTAMs', notamHtml(plan));
      dd('PIC', personLink(plan));
    },
    reject: plan => `${plan.person} · flight plan at ${plan.place}, ${span(plan)}. `
      + 'Their team stays in the slot as not approved; they can plan again.',
    what,
    history(plan, dd) {
      dd('Location', placeLink(plan, plan.what));
      dd('When', esc(span(plan)));
      dd('Project', esc(plan.project));
      dd('Goal', esc(plan.description));
    },
  };

  Modules.on('people.approvals', () => [BOOKINGS, FLIGHT_PLANS]);
})();
