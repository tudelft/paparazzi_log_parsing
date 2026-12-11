// The agenda in the People approval queue (modules/agenda, page hook people.approvals of people.html): bookings
// (agendas that need approval) and flight plans (Outdoor operations teams whose qualification needs approval), waiting
// and decided. Bookings get the negative ids -booking id and flight plans -(2e9 + team id), apart from the others.
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  document.head.insertAdjacentHTML('beforeend', `<style>
  .aq-kind.booking, .aq-kind.operation { background:color-mix(in srgb, var(--ok) 15%, transparent); color:var(--ok); }
</style>`);
  // "Tue 7 Jan 10:00–12:00" (local wall-clock times)
  function span(b) {
    const d = new Date(b.start.slice(0, 10) + 'T00:00');
    const day = d.toLocaleDateString('en-GB', {weekday: 'short', day: 'numeric', month: 'short'});
    return `${day} ${b.start.slice(11)}–${b.end.slice(0, 10) === b.start.slice(0, 10) ? '' : b.end.slice(0, 10) + ' '}${b.end.slice(11)}`;
  }
  // The failed checks of a flight plan, e.g. "1 check not met"
  const checks = s => { const bad = (s.checks || []).filter(c => !c.ok).length; return bad ? `${bad} check${bad === 1 ? '' : 's'} not met` : 'checks met'; };

  Modules.on('people.approvals', () => [{
    kind: 'booking', label: 'Booking', plural: 'Bookings',
    load: async optional => (await optional('/api/admin/booking-pending', 'bookings')).bookings.map(b => ({...b, id: -b.id,
      booking_id: b.id, kind: 'booking', category: b.thing, can_approve: true})),
    review: s => `/api/bookings/${s.booking_id}/review`,
    details: s => [span(s), s.description, ...s.flags].filter(Boolean).join(' · '),
    panel(s, dd) {
      dd('Agenda', `<a href="/agenda?item=${s.thing_id}&amp;week=${esc(s.start.slice(0, 10))}">${esc(s.thing)}</a>`);
      dd('When', esc(span(s)));
      dd('Description', esc(s.description));
      dd('Options', esc(s.flags.join(', ')));
      dd('Person', `<a href="/people/${s.user_id}">${esc(s.person)}</a>`);
    },
    reject: s => `${s.person} · ${s.thing}, ${span(s)}. The time is free again; they can ask again.`,
    what: h => `${h.what} · ${span(h)}`,
    history(h, dd) {
      dd('Agenda', `<a href="/agenda?item=${h.thing_id}&amp;week=${esc(h.start.slice(0, 10))}">${esc(h.what)}</a>`);
      dd('When', esc(span(h)));
      dd('Description', esc(h.description));
      dd('Options', esc(h.flags.join(', ')));
    },
  }, {
    kind: 'operation', label: 'Flight plan', plural: 'Flight plans',
    load: async optional => (await optional('/api/admin/operation-pending', 'teams')).teams.map(t => ({...t, id: -(2e9 + t.id),
      team_id: t.id, kind: 'operation', category: t.place, can_approve: true})),
    review: s => `/api/operations/teams/${s.team_id}/review`,
    details: s => [span(s), s.project, checks(s), s.notam && s.notam.checked ? 'NOTAMs checked' : 'NOTAMs not checked'].filter(Boolean).join(' · '),
    panel(s, dd) {
      dd('Location', `<a href="/agenda?week=${esc(s.start.slice(0, 10))}">${esc(s.place)}</a>`);
      dd('When', esc(span(s)));
      dd('Project', esc(s.project));
      dd('Crew', esc(s.crew.join(', ')));
      dd('Aircraft', esc((s.drones || []).join(', ')));
      dd('Goal', esc(s.goal));
      dd('Checks', (s.checks || []).map(c => `${c.ok ? '✓' : '<span class="aq-warn">!</span>'} ${esc(c.who)}: ${esc(c.what)} <span class="mute">${esc(c.detail)}</span>`).join('<br>') || '<span class="mute">None</span>');
      dd('NOTAMs', s.notam && s.notam.checked ? 'Checked' + (s.notam.reference ? ' · ' + esc(s.notam.reference) : '') : '<span class="aq-warn">Not checked</span>');
      dd('PIC', `<a href="/people/${s.user_id}">${esc(s.person)}</a>`);
    },
    reject: s => `${s.person} · flight plan at ${s.place}, ${span(s)}. Their team stays in the slot as not approved; they can plan again.`,
    what: h => `${h.what} · ${span(h)}`,
    history(h, dd) {
      dd('Location', `<a href="/agenda?week=${esc(h.start.slice(0, 10))}">${esc(h.what)}</a>`);
      dd('When', esc(span(h)));
      dd('Project', esc(h.project));
      dd('Goal', esc(h.description));
    },
  }]);
})();
