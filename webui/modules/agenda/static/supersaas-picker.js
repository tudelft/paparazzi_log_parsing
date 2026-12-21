// SuperSaaS on the agenda page (modules/agenda): the picker of a location's free blocks, in Plan flight and in Change
// time. Uses the page's $, api, esc, local, span, ops (its rule) and planForm; supersaas-agenda.js opens it.
window.SuperSaasPicker = (() => {
  let planSS = null;  // {key, place, day, host, grid, ticks: Set of 'field|start', own, auto, touched, rare, error}

  // A location booked through SuperSaaS: the day's blocks × fields to tick (fields 'rarely' booked only on request,
  // ★ the usual ones). The first usual field that is free and high enough is ticked for the plan's time; the plan's time
  // follows the ticks. The server books the ticked blocks once the plan is approved.
  // host: where the picker is: {el, form: {start, end} inputs, onTime}, and for Change time also {change, ticks, own}.
  async function loadBlocks(place, body, host) {
    const el = host.el, b = place.booking;
    el.hidden = false;
    const day = body.start.slice(0, 10), key = (host.change ? 'change|' : '') + place.id + '|' + day;
    if (!planSS || planSS.key !== key) {
      const keep = planSS && planSS.host === host ? planSS : null;  // Change time on another day: what was ticked stays
      planSS = {key, place, day, host, grid: null, ticks: new Set(keep ? keep.ticks : host.ticks || []), own: new Set(host.own || []),
                auto: !host.change, touched: keep ? keep.touched : false, rare: false, error: ''};
      el.innerHTML = `<h3>${esc(b.provider || place.name)} <small>loading free blocks…</small></h3>`;
      try { planSS.grid = await api(`/api/operations/places/${place.id}/free?date=${day}`); }
      catch (e) { if (planSS.key === key) planSS.error = e.message; }
      if (!planSS || planSS.key !== key) return;
    }
    if (planSS.auto) autoTick(body);
    paintBlocks();
  }
  // The ticked blocks' time ({start, end}) when it differs from the plan's (a warning: flying longer or shorter than
  // the blocks is allowed), else null; useTicks sets the plan's time to it.
  function ticksOff() {
    const ticked = ssTicked(), f = planSS.host.form;
    if (!ticked.length) return null;
    const start = ticked[0].start, end = ticked.map(k => k.end).sort().pop();
    return f.start.value === start && f.end.value === end ? null : {start, end};
  }
  function useTicks() {
    const off = ticksOff(), f = planSS.host.form;
    if (!off) return;
    f.start.value = off.start; f.end.value = off.end;
    planSS.host.onTime();
  }
  const ssIsFree = (field, start) => planSS.own.has(field + '|' + start) || planSS.grid.free.some(([f, s]) => f === field && s === start);
  const ssHeight = () => (planSS.host.change ? 0 : +$('planForm').height_m.value) || planSS.place.max_height_m || 0;
  function autoTick(body) {
    const g = planSS.grid;
    planSS.ticks.clear();
    if (!g) return;
    const want = g.blocks.filter(k => k.start < body.end && k.end > body.start);
    const order = g.fields.filter(f => f.rank != null && f.use !== 'rarely').sort((a, b) => (a.use !== 'usual') - (b.use !== 'usual') || a.rank - b.rank);
    const pick = order.find(f => (f.max_m == null || f.max_m >= ssHeight()) && want.length && want.every(k => ssIsFree(f.name, k.start)));
    if (pick) want.forEach(k => planSS.ticks.add(pick.name + '|' + k.start));
  }
  function ssTicked() {
    const g = planSS.grid;
    const length = g && g.blocks[0] ? new Date(g.blocks[0].end) - new Date(g.blocks[0].start) : 0;
    return [...planSS.ticks].map(t => { const [field, start] = t.split('|'), k = g && g.blocks.find(k => k.start === start);
      return {field, start, end: k ? k.end : local(new Date(new Date(start).getTime() + length))}; })
      .sort((a, b) => a.start.localeCompare(b.start) || a.field.localeCompare(b.field, undefined, {numeric: true}));
  }
  function tickBlock(i, start) {
    const t = planSS.shown[i].name + '|' + start;
    planSS.ticks.has(t) ? planSS.ticks.delete(t) : planSS.ticks.add(t);
    planSS.auto = false;
    planSS.touched = true;
    paintBlocks();
  }
  function paintBlocks() {
    const {grid: g, place, day, host} = planSS, el = host.el, b = place.booking;
    const due = b.lead_hours != null ? local(new Date(new Date(day + 'T' + (g && g.blocks[0] ? g.blocks[0].start.slice(11) : '00:00')).getTime() - b.lead_hours * 3600e3)) : null;
    const head = `<h3 style="display:flex;align-items:baseline;gap:6px">${esc(b.provider || place.name)} <small>${esc(span(day + 'T00:00', day + 'T00:00').split(' ').slice(0, 3).join(' '))}${due ? ' · book by ' + esc(span(due, due).split('–')[0]) : ''}</small>`
      + (b.has_map ? `<a href="#" style="margin-left:auto;font-size:12px;font-weight:400" onclick="SuperSaasPicker.toggleMap(); return false">Map</a>` : '') + '</h3>';
    if (!g) { el.innerHTML = head + `<p class="mute" style="margin:0">${esc(planSS.error || 'No free blocks could be read.')} ${bookThere(place, day)}</p>`; return; }
    if (!g.blocks.length) { el.innerHTML = head + `<p class="mute" style="margin:0">Nothing can be booked on this day. ${bookThere(place, day)}</p>`; return; }
    const ticked = new Set([...planSS.ticks].map(t => t.split('|')[0]));
    const rare = g.fields.filter(f => f.use === 'rarely' && !ticked.has(f.name));
    const shown = planSS.shown = g.fields.filter(f => planSS.rare || !rare.includes(f));
    const h = ssHeight(), bands = [];
    shown.forEach(f => { const k = f.min_m == null ? '' : `${f.min_m}–${f.max_m}`, last = bands[bands.length - 1];
      last && last.k === k ? last.n++ : bands.push({k, n: 1, fits: f.max_m == null || f.max_m >= h}); });
    const short = f => (f.name.match(/(\d+)\s*$/) || [, f.name])[1];
    const tip = f => [f.name, f.min_m != null ? `${f.min_m}–${f.max_m} m` : '', f.note, f.use === 'usual' ? '★ usual' : ''].filter(Boolean).join(' · ');
    // "+N" (the rarely booked fields) sits in the number row; the height row only when the fields have heights; each
    // field's name (its note) in small text under its number.
    const more = rare.length || planSS.rare ? `<a href="#" style="font-size:11px;white-space:nowrap" title="${esc(planSS.rare ? 'Hide the rarely booked fields' : 'Rarely booked: ' + rare.map(f => f.name).join(', '))}" onclick="SuperSaasPicker.toggleRare(); return false">${planSS.rare ? '− fewer' : '+' + rare.length}</a>` : '';
    el.innerHTML = head + `<table class="ss-grid"><colgroup><col style="width:3.2em"></colgroup>`
      + (bands.some(x => x.k) ? '<tr><th></th>' + bands.map((x, i) => `<th class="band${x.fits && x.k ? ' fits' : ''}" colspan="${x.n}" title="${esc(x.k ? x.k + ' m' + (x.fits ? '' : ' · lower than your ' + h + ' m') : '')}">${esc(x.k ? x.k + (i ? '' : ' m') : '')}</th>`).join('') + '</tr>' : '')
      + `<tr><th>${more}</th>${shown.map(f => `<th class="${f.use === 'usual' ? 'usual' : ''}" title="${esc(tip(f))}"><span class="n">${esc(short(f))}</span>${f.note ? `<span class="note">${esc(f.note)}</span>` : ''}</th>`).join('')}</tr>`
      + g.blocks.map(k => `<tr><td class="mute">${k.start.slice(11)}</td>${shown.map(f => {
          const on = planSS.ticks.has(f.name + '|' + k.start), low = f.max_m != null && f.max_m < h;
          return ssIsFree(f.name, k.start) || on
            ? `<td class="free${on ? ' on' : ''}${low ? ' low' : ''}" role="checkbox" aria-checked="${on}" tabindex="0" title="${esc(tip(f) + ' · ' + k.start.slice(11) + '–' + k.end.slice(11))}" onclick="SuperSaasPicker.tick(${shown.indexOf(f)}, '${k.start}')" onkeydown="if(event.key===' '||event.key==='Enter'){event.preventDefault();this.click();}">${on ? '✓' : ''}</td>`
            : `<td class="taken" title="${esc(f.name + ' ' + k.start.slice(11))}: taken"></td>`; }).join('')}</tr>`).join('') + '</table>'
      + `<div style="margin-top:4px">${ssSummary()} <span class="mute" title="★ the usual fields: the first free one high enough is ticked for you. Grey: taken. Faded: lower than your ${h} m.">ⓘ</span></div>`
      + (() => { const off = ticksOff(); return off ? `<p style="margin:2px 0 0;font-size:12px;color:var(--warn)">⚠ The blocks (${off.start.slice(11)}–${off.end.slice(11)}) differ from the plan's time (${host.form.start.value.slice(11)}–${host.form.end.value.slice(11)}). <a href="#" onclick="SuperSaasPicker.useTicks(); return false">Use the blocks' time</a></p>` : ''; })()
      + `<p class="mute" style="margin:2px 0 0;font-size:12px" title="${esc(g.form ? 'Their form: ' + g.form : '')}">${host.change ? (planSS.touched ? 'Saving books the new blocks and cancels the unticked ones.' : 'The blocks move with the start unless you tick others.') : planSS.ticks.size ? '✓ Booked automatically ' + (ops.rule === 'approval' ? 'once your plan is approved.' : 'when you book.') : 'Tick the blocks to book, or a booker books it after your plan.'}</p>`;
  }
  function ssSummary() {
    const t = ssTicked();
    if (!t.length) return '<span class="mute">Nothing ticked</span>';
    const by = {};
    t.forEach(k => (by[k.field] = by[k.field] || []).push(k));
    const note = name => ((planSS.shown || []).find(f => f.name === name) || {}).note;
    return Object.entries(by).map(([field, ks]) => `<strong>${esc(field)}</strong>${note(field) ? ` (${esc(note(field))})` : ''}, ${ks.reduce((out, k) => { const last = out[out.length - 1];
      last && last.end === k.start ? last.end = k.end : out.push({start: k.start, end: k.end}); return out; }, []).map(k => k.start.slice(11) + '–' + k.end.slice(11)).join(', ')}`).join('; ')
      + ` · ${t.length} block${t.length > 1 ? 's' : ''}`;
  }
  function bookThere(place, day) {
    return place.booking.can_book ? `<a href="/api/operations/places/${place.id}/supersaas?date=${day}" target="_blank" rel="noopener noreferrer">Book there ↗</a>` : '';
  }
  // The map of the fields over the whole window (inside the open dialog, if any, so that it shows above it); a click or Esc closes it.
  function toggleSSMap() {
    const open = document.querySelector('.ss-map');
    if (open) { open.remove(); return; }
    const host = document.querySelector('dialog[open]') || document.body;
    host.insertAdjacentHTML('beforeend', `<div class="ss-map" title="Click to close" onclick="this.remove()"><img src="/api/operations/places/${planSS.place.id}/map" alt="Map of the fields"></div>`);
    const close = e => { const m = document.querySelector('.ss-map'); if (m && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); m.remove(); } if (!m || e.key === 'Escape') document.removeEventListener('keydown', close, true); };
    document.addEventListener('keydown', close, true);
  }
  function toggleRare() {
    planSS.rare = !planSS.rare;
    paintBlocks();
  }
  // Change time: the ticks move with the start until other blocks are ticked.
  function follow(host) {
    if (planSS && planSS.host === host && !planSS.touched) planSS.ticks = new Set(host.ticks);
  }

  return {
    load: loadBlocks, useTicks, tick: tickBlock, toggleRare, toggleMap: toggleSSMap, bookThere, follow,
    reset() { planSS = null; },
    planned: () => planSS && planSS.ticks.size ? ssTicked() : null,       // the blocks ticked in Plan flight
    changed: () => planSS && planSS.host.change && planSS.touched ? ssTicked() : null,  // others ticked in Change time
  };
})();
