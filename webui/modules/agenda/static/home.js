// The agenda on the Home page (modules/agenda, page hooks of home.html; data.bookings from the server's home hook):
// the bookings and flight plans to approve under Needs your attention, the Coming up card and the bookings of today
// below the weather.
(function () {
  document.head.insertAdjacentHTML('beforeend', `<style>
  #comingCard:not([hidden]) { display:flex; flex-direction:column; }
  #coming { flex:1 1 0; contain:size; min-height:260px; overflow-y:auto; }
  @media (max-width: 760px) { #coming { flex:none; contain:none; min-height:0; max-height:360px; } }  /* one column: as tall as its list */
</style>`);

  // Admins decide bookings in the approval queue, approvers in the agenda; flight plans are for admins.
  Modules.on('home.attention', async ({data, me, flags, add, api, plural}) => {
    const ask = data.bookings.to_approve || {count: 0};
    if (ask.count) add('info', ask.count, plural(ask.count, 'booking') + ' to approve', me.is_admin ? 'Admin · approval queue' : 'Agenda · as approver',
      me.is_admin ? '/people?tab=approvals&kind=booking' : `/agenda?item=${ask.thing_id}&week=${ask.week}`);
    if (!me.is_admin || !flags.operations) return;
    const plans = ((await api('/api/admin/operation-pending').catch(() => null))?.teams || []).length;
    if (plans) add('info', plans, plural(plans, 'flight plan') + ' to approve', 'Admin · approval queue', '/people?tab=approvals&kind=operation');
  });

  Modules.on('home.today', data => {
    const today = data.bookings.today || [];
    return today.length ? 'Booked today: ' + today.map(b => `${b.thing} (${b.start.slice(11, 16)}, ${b.person})`).join(', ') : '';
  });

  // Coming up: everyone's bookings on the items you can view (as in the agenda), or only yours (Only mine, saved for
  // the account as coming_mine).
  function paint(data, {saveOption, dateBox, esc}) {
    const b = data.bookings, card = document.getElementById('comingCard'), box = document.getElementById('onlyMine');
    const mine = !!data.cards?.coming_mine;
    box.checked = mine;
    box.onchange = () => { saveOption('coming_mine', box.checked); paint(data, {saveOption, dateBox, esc}); };
    card.hidden = false;
    const list = mine ? b.upcoming : (b.upcoming_all || b.upcoming);
    document.getElementById('coming').innerHTML = list.length ? `<ul class="rows">${list.map(x => {
      const day = x.start.slice(0, 10), endDay = x.end.slice(0, 10);
      const when = `${x.start.slice(11, 16)}–${endDay === day ? x.end.slice(11, 16) : endDay + ' ' + x.end.slice(11, 16)}`;
      const detail = [when, mine || x.mine ? '' : x.person, x.place, x.description].filter(Boolean).join(' · ');
      return `<li>${dateBox(x.start)}<span class="grow"><div class="ellipsis" title="${esc(x.thing)}"><a href="/agenda?week=${esc(day)}&amp;item=${x.thing_id}">${esc(x.thing)}</a></div>
        <div class="d ellipsis" title="${esc(detail)}">${esc(detail)}</div></span>${x.pending ? '<span class="chip" title="Waiting for approval; it holds the time">Pending</span>' : ''}${x.flags.map(f => `<span class="chip" title="${esc(f)}">${esc(f)}</span>`).join('')}</li>`;
    }).join('')}</ul>` : `<p class="empty">${mine ? 'You have no bookings' : 'No bookings'} in the next two weeks.</p>`;
  }
  Modules.on('home.cards', () => ({key: 'coming', label: 'Coming up', paint, html: `
    <section class="card" id="comingCard" data-card="coming">
      <h3>Coming up <span class="end"><label class="only-mine" title="Only your own bookings"><input type="checkbox" id="onlyMine"> Only mine</label> <a href="/agenda">Agenda</a></span></h3>
      <div id="coming"><span class="empty">Loading…</span></div>
    </section>`}));
})();
