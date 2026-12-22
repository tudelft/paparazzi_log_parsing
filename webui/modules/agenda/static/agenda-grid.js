// Overlapping bookings of one day sit side by side: lanes per group of bookings that overlap in time.
function layout(pieces) {
  pieces.sort((a, b) => a.s - b.s || b.e - a.e);
  let group = [], lanes = [], end = -1;
  const close = () => group.forEach(p => { p.n = lanes.length; });
  for (const p of pieces) {
    if (p.s >= end) { close(); group = []; lanes = []; }
    let lane = lanes.findIndex(e => e <= p.s);
    if (lane < 0) { lane = lanes.length; lanes.push(0); }
    lanes[lane] = p.e;
    p.lane = lane;
    group.push(p);
    end = Math.max(end, p.e);
  }
  close();
}
function paint(scroll) {
  paintTabs();
  paintAbout();
  $('newBtn').hidden = !bookable();
  $('newBtn').querySelector('.long').textContent = isOps(current()) ? 'Plan flight' : 'New booking';
  $('newBtn').setAttribute('aria-label', isOps(current()) ? 'Plan flight' : 'New booking');
  $('addItemMenu').hidden = !admin();
  for (const b of $('viewSeg').children) { b.classList.toggle('on', b.dataset.view === view); b.setAttribute('aria-pressed', String(b.dataset.view === view)); }
  const n = nDays();
  const days = [...Array(n)].map((_, i) => isoDate(addDays(monday, i)));
  $('week').style.gridTemplateColumns = `44px repeat(${n}, minmax(84px, 1fr))`;
  $('week').style.minWidth = n === 7 ? '640px' : n === 5 ? '480px' : '0';
  const today = inTz(Date.now()).slice(0, 10);
  const topTime = gridFirst == null ? null : gridFirst + $('scroll').scrollTop / HOUR;  // the time at the top now
  const shown = data.bookings.filter(b => tab === 'all' || b.thing_id === +tab);
  $('todayBtn').hidden = days.includes(today);  // only when today is not shown
  // a work week: the weekend's bookings as a hint, with a link to the whole week
  const weekend = view === 'work' ? shown.filter(b => b.status !== 'rejected' && b.start < isoDate(addDays(monday, 7)) + 'T00:00'
    && b.end > isoDate(addDays(monday, 5)) + 'T00:00').length : 0;
  $('weekendHint').hidden = !weekend;
  $('weekendHint').innerHTML = weekend ? `Weekend: ${weekend} booking${weekend === 1 ? '' : 's'} · <a href="#" onclick="setView('week'); return false">show the week</a>` : '';
  const pieces = [];
  const h = t => +t.slice(11, 13) + t.slice(14, 16) / 60;
  for (const b of shown) days.forEach((day, i) => {
    const from = b.start > day + 'T00:00' ? b.start : day + 'T00:00';
    if (from.slice(0, 10) !== day || b.end <= day + 'T00:00') return;
    pieces.push({b, i, s: h(from), e: b.end.slice(0, 10) === day ? h(b.end) : 24});
  });
  const first = 0, last = 24;  // the whole day: scroll to early or late hours; a new view opens at 08:00
  const hours = last - first;
  const bands = isOps(current()) ? bookingProviders.map(p => p.freeBands(days)) : [];
  const free = (...column) => bands.map(band => band(...column)).join('');
  let html = '<div class="dh"></div>' + days.map((day, i) =>
    `<div class="dh${day === today ? ' today' : ''}">${DAY[(new Date(day + 'T00:00').getDay() + 6) % 7]} ${+day.slice(8)}</div>`).join('');
  html += '<div>' + [...Array(hours)].map((_, i) => `<div class="hl">${pad(first + i)}:00</div>`).join('') + '</div>';
  // Overlapping bookings of one item: 2nd, 3rd, … by when they were booked (the first one has no badge)
  const order = new Map();
  for (const b of shown) {
    if (b.operation || b.status === 'rejected') continue;
    const before = shown.filter(o => o !== b && !o.operation && o.status !== 'rejected' && o.thing_id === b.thing_id
      && o.start < b.end && o.end > b.start && (o.created_at < b.created_at || (o.created_at === b.created_at && o.id < b.id)));
    if (before.length) order.set(b.id, before);
  }
  const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
  const canBook = bookable();
  // who may book keeps a free strip right of the bookings, to drag a new one next to them (#overlap)
  const W = canBook ? 85 : 100;
  days.forEach((day, i) => {
    const mine = pieces.filter(p => p.i === i);
    layout(mine);
    html += `<div class="col${canBook ? ' bookable' : ''}" data-day="${day}" style="height:${hours * HOUR}px">` + free(day, first, canBook, mine) + mine.map(p => {
      const t = item(p.b.thing_id);
      const ticked = t.flags.filter(f => p.b.flags.includes(f.id));
      const flags = ticked.map(f => f.label);
      const when = `${p.b.start.slice(11)}–${p.b.end.slice(11)}`;
      const state = p.b.status === 'pending' ? `Waiting for approval (requested by ${p.b.person})`
        : p.b.status === 'rejected' ? 'Not approved' + (p.b.review_note ? ': ' + p.b.review_note : '') : '';
      const tip = [state, tab === 'all' ? t.name : '', p.b.description, p.b.person, `${p.b.start.replace('T', ' ')} – ${p.b.end.replace('T', ' ')}`, ...flags]
        .filter(Boolean).join(' · ');
      const label = p.b.status === 'pending' ? '<span class="state">Pending</span>' : p.b.status === 'rejected' ? '<span class="state">Rejected</span>' : '';
      const op = p.b.operation;
      if (op) {  // an Outdoor operations slot: its location, teams and PICs; opens the slot (not movable here)
        const teams = `${op.teams} team${op.teams === 1 ? '' : 's'} · ${op.pics.join(', ')}`;
        return `<div role="button" tabindex="0" class="bk${p.b.status === 'rejected' ? ' rejected' : ''}" data-id="${p.b.id}" data-op="1" title="${esc([op.place, teams, when, op.pending ? op.pending + ' waiting for approval' : ''].filter(Boolean).join(' · '))}"
          style="--c:${esc(colourOf(p.b))};top:${(p.s - first) * HOUR}px;height:${Math.max((p.e - p.s) * HOUR - 2, 18)}px;
          left:calc(${p.lane / p.n * W}% + 2px);width:calc(${W / p.n}% - 4px)">
          <b>${label}${esc(op.place)}</b><span>${esc(teams)}</span>
          ${op.pending ? `<span class="op-tag">${op.pending} waiting</span>` : ''}${op.external_status === 'booked' ? `<span class="op-tag booked" title="Booked externally">Booked${op.external_ref ? ' · ' + esc(op.external_ref) : ''}</span>`
            : op.external_status === 'requested' ? '<span class="op-tag" title="Requested, not booked yet">Requested</span>' : ''}</div>`;
      }
      return `<div role="button" tabindex="0" class="bk${p.b.can_edit ? ' movable' : ''}${p.b.status !== 'approved' ? ' ' + p.b.status : ''}" data-id="${p.b.id}" data-piece="${pieces.indexOf(p)}" title="${esc(tip)}"
        style="--c:${esc(colourOf(p.b))};top:${(p.s - first) * HOUR}px;height:${Math.max((p.e - p.s) * HOUR - 2, 18)}px;
        left:calc(${p.lane / p.n * W}% + 2px);width:calc(${W / p.n}% - 4px)">
        <b>${label}${esc(p.b.description)}</b><span>${esc(p.b.person)}</span><span>${when}</span>${order.has(p.b.id) ? `<small class="order" title="${esc(`Booked after ${order.get(p.b.id).map(o => o.person).join(', ')}, during the same time`)}">${ordinal(order.get(p.b.id).length + 1)}</small>` : ''}
        ${ticked.length ? `<span class="tags">${ticked.map(f => `<span class="tag"${f.colour ? ` style="--c:${esc(f.colour)}"` : ''}>${f.colour ? '<i></i>' : ''}${esc(f.label)}</span>`).join('')}</span>` : ''}</div>`;
    }).join('') + (day === today ? '<div class="now-line" aria-hidden="true"></div>' : '') + '</div>';
  });
  $('week').innerHTML = html;
  $('week').querySelectorAll('.bk').forEach(el => {
    const open = () => el.dataset.op ? openSlot(+el.dataset.id) : openBooking(null, +el.dataset.id);
    el.onclick = e => { e.stopPropagation(); if (!el.dataset.dragged) open(); };
    if (el.classList.contains('movable')) bindMove(el, pieces[+el.dataset.piece], first);
    else if (el.parentNode.classList.contains('bookable'))  // not yours to move: a drag books a new time from it
      el.onpointerdown = e => el.parentNode.startDrag(e, el, open);
    el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  });
  $('week').querySelectorAll('.col.bookable').forEach(col => bindSlotDrag(col, first));
  $('week').querySelectorAll('button.plan-here').forEach(el => {
    el.onpointerdown = e => e.stopPropagation();  // not a drag to book a new time
    el.onclick = e => { e.stopPropagation(); openPlan(el.dataset.start, el.dataset.end, null, null, +el.dataset.place); };
  });
  if (scroll) {  // show 08:00 at the top, unless every booking of the week is outside 08:00-20:00
    const inDay = pieces.some(p => p.e > 8 && p.s < 20);
    const top = pieces.length && !inDay ? Math.min(...pieces.map(p => p.s)) : 8;
    $('scroll').scrollTop = Math.max(0, (top - first) * HOUR - 8);
  } else if (topTime != null) {  // another tab can start the day earlier: keep the same time at the top
    $('scroll').scrollTop = Math.max(0, (topTime - first) * HOUR);
  }
  gridFirst = first;
  placeNowLine();
}
// The current time as a line across today's column (the agenda's time zone), moved every minute.
function placeNowLine() {
  const line = document.querySelector('#week .now-line');
  if (!line || gridFirst == null) return;
  const now = inTz(Date.now()), hour = +now.slice(11, 13) + now.slice(14, 16) / 60;
  const top = (hour - gridFirst) * HOUR;
  line.hidden = top < 0 || top > line.parentNode.offsetHeight;
  line.style.top = top + 'px';
}
setInterval(placeNowLine, 60000);
