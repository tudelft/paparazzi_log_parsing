// The agenda on the Home page (modules/agenda, page hooks of home.html; data.bookings from the server's home hook):
// the bookings and flight plans to approve under Needs your attention, the Coming up card and the bookings of today
// below the weather.
(() => {
  const $ = id => document.getElementById(id);

  // In one column the card is as tall as its list
  document.head.insertAdjacentHTML('beforeend', `<style>
  #comingCard:not([hidden]) { display:flex; flex-direction:column; }
  #coming { flex:1 1 0; contain:size; min-height:260px; overflow-y:auto; }
  @media (max-width: 760px) { #coming { flex:none; contain:none; min-height:0; max-height:360px; } }
</style>`);

  // ---- Needs your attention: administrators decide bookings in the approval queue, approvers in the agenda; flight
  // plans are for administrators

  function addBookings({data, me, add, plural}) {
    const waiting = data.bookings.to_approve;
    if (!waiting?.count) return;
    const title = plural(waiting.count, 'booking') + ' to approve';
    if (me.is_admin) {
      add('info', waiting.count, title, 'Admin · approval queue', '/people?tab=approvals&kind=booking');
      return;
    }
    const url = `/agenda?item=${waiting.thing_id}&week=${waiting.week}`;
    add('info', waiting.count, title, 'Agenda · as approver', url);
  }

  async function addFlightPlans({me, flags, add, api, plural}) {
    if (!me.is_admin || !flags.operations) return;
    const waiting = await api('/api/admin/operation-pending').catch(() => null);
    const count = (waiting?.teams || []).length;
    if (!count) return;
    const title = plural(count, 'flight plan') + ' to approve';
    add('info', count, title, 'Admin · approval queue', '/people?tab=approvals&kind=operation');
  }

  Modules.on('home.attention', async page => {
    addBookings(page);
    await addFlightPlans(page);
  });

  // ---- Below the weather

  Modules.on('home.today', data => {
    const today = data.bookings.today || [];
    if (!today.length) return '';
    const texts = today.map(booking => `${booking.thing} (${booking.start.slice(11, 16)}, ${booking.person})`);
    return 'Booked today: ' + texts.join(', ');
  });

  // ---- Coming up: everyone's bookings on the items you can view (as in the agenda), or only yours (Only mine, saved
  // for the account as coming_mine)

  // "10:00–12:00", with the end's date when that is another day
  function timesOf({start, end}) {
    const endDay = end.slice(0, 10);
    const until = end.slice(11, 16);
    return `${start.slice(11, 16)}–${endDay === start.slice(0, 10) ? until : endDay + ' ' + until}`;
  }

  // helpers: of the Home page
  function bookingHtml(booking, onlyMine, {dateBox, esc}) {
    const person = onlyMine || booking.mine ? '' : booking.person;
    const detail = [timesOf(booking), person, booking.place, booking.description].filter(Boolean).join(' · ');
    const url = `/agenda?week=${esc(booking.start.slice(0, 10))}&amp;item=${booking.thing_id}`;
    const pending = '<span class="chip" title="Waiting for approval; it holds the time">Pending</span>';
    const flags = booking.flags.map(flag => `<span class="chip" title="${esc(flag)}">${esc(flag)}</span>`);
    return `<li>${dateBox(booking.start)}<span class="grow">
        <div class="ellipsis" title="${esc(booking.thing)}"><a href="${url}">${esc(booking.thing)}</a></div>
        <div class="d ellipsis" title="${esc(detail)}">${esc(detail)}</div>
      </span>${booking.pending ? pending : ''}${flags.join('')}</li>`;
  }

  function paint(data, helpers) {
    const {upcoming, upcoming_all: everyones} = data.bookings;
    const onlyMine = !!data.cards?.coming_mine;
    const bookings = onlyMine ? upcoming : everyones || upcoming;
    const none = `${onlyMine ? 'You have no bookings' : 'No bookings'} in the next two weeks.`;
    $('comingCard').hidden = false;
    $('onlyMine').checked = onlyMine;
    $('onlyMine').onchange = () => {
      helpers.saveOption('coming_mine', $('onlyMine').checked);
      paint(data, helpers);
    };
    $('coming').innerHTML = bookings.length
      ? `<ul class="rows">${bookings.map(booking => bookingHtml(booking, onlyMine, helpers)).join('')}</ul>`
      : `<p class="empty">${none}</p>`;
  }

  const CARD_HTML = `
    <section class="card" id="comingCard" data-card="coming">
      <h3>Coming up <span class="end">
        <label class="only-mine" title="Only your own bookings"><input type="checkbox" id="onlyMine"> Only mine</label>
        <a href="/agenda">Agenda</a></span></h3>
      <div id="coming"><span class="empty">Loading…</span></div>
    </section>`;

  Modules.on('home.cards', () => ({key: 'coming', label: 'Coming up', paint, html: CARD_HTML}));
})();
