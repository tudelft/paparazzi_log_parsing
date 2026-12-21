// SuperSaaS as a booking provider of the agenda page (modules/agenda, page hook agenda.booking_provider): the free
// blocks as bands behind the slots, the slot's booking in its dialog with Try again, and the blocks of Plan flight and
// Change time (supersaas-picker.js). Uses the page's $, api, json, esc, local, span, ops, slotOpen, openSlot, paint
// and HOUR (pixels per hour).
window.SuperSaasAgenda = (() => {
  document.head.insertAdjacentHTML('beforeend', `<style>
  /* Free at a SuperSaaS location (Outdoor operations): a faint band per free block, behind the slots */
  .ss-free { position:absolute; left:0; right:0; pointer-events:none; background:color-mix(in srgb, var(--ok) 7%, transparent);
    border-top:1px dashed color-mix(in srgb, var(--ok) 45%, transparent); }
  .ss-free > * { pointer-events:auto; display:block; max-width:100%; overflow:hidden; white-space:nowrap; text-overflow:ellipsis;
    font:600 10px/1.4 inherit; color:var(--ok); background:none; border:0; padding:1px 4px; text-align:left; }
  .ss-free button { cursor:pointer; } .ss-free button:hover { text-decoration:underline; }
  .ss-grid { width:100%; table-layout:fixed; border-collapse:separate; border-spacing:2px; font-size:11px; margin-top:4px; }
  .ss-grid th { font-weight:400; color:var(--mute); position:relative; }
  .ss-grid th.band { font-weight:600; border-bottom:1px solid var(--line); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .ss-grid th.fits { color:var(--ok); } .ss-grid th.usual { font-weight:700; color:var(--text); }
  .ss-grid th.usual .n::after { content:'★'; color:#b08800; }
  .ss-grid th { vertical-align:top; }
  .ss-grid th .note { display:block; font-size:10px; font-weight:400; color:var(--mute); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .ss-grid td { height:18px; border-radius:3px; }
  .ss-grid td.free { border:1px solid var(--line); cursor:pointer; text-align:center; }
  .ss-grid td.low { opacity:.5; } .ss-grid td.taken { background:var(--line); }
  .ss-grid td.on { background:var(--ok); color:#fff; border-color:var(--ok); opacity:1; }
  .ss-map { position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center; background:#0008; cursor:zoom-out; }
  .ss-map img { max-width:min(900px,94vw); max-height:92vh; object-fit:contain; background:#fff; border-radius:8px; box-shadow:0 4px 24px #0006; }
</style>`);

  // Free at the SuperSaaS locations (Outdoor operations): loaded once per shown range, then the agenda is drawn again.
  // Each free block is a faint band with its usual and sometimes-booked fields (★ usual; rarely booked ones only in the
  // tooltip); a click plans a flight there for that block.
  let ssFree = null, showFree = true;  // {key, places}; the bands are shown (Hide/Show free blocks)
  function toggleFree() {
    showFree = !showFree;
    try { localStorage.setItem('agenda.free', showFree ? '1' : '0'); } catch (e) {}
    window.viewState.save();
    paint(false);
  }
  function freeBands(days) {
    const key = days[0] + '|' + days.length;
    if (!ssFree || ssFree.key !== key) {
      ssFree = {key, places: []};
      api(`/api/operations/supersaas/free?from=${days[0]}&days=${days.length}`).then(d => {
        if (ssFree.key !== key) return;
        ssFree.places = d.places.filter(p => !ops || ops.places.some(x => x.id === p.id));
        if (ssFree.places.length) paint(false);
      }).catch(() => {});
    }
    if (!showFree) return () => '';
    const places = ssFree.places, h = t => +t.slice(11, 13) + t.slice(14, 16) / 60;
    const num = n => { const m = n.match(/(\d+)\s*$/); return m ? m[1] : n; };
    return (day, first, canBook, pieces = []) => places.map(p => (p.days[day] || []).map(b => {
      const shown = b.fields.filter(f => f.use !== 'rarely');
      if (!shown.length) return '';
      const where = p.provider || p.name;
      const label = (places.length > 1 ? where.split(' ')[0] + ' ' : 'Free ') + shown.slice(0, 3).map(f => num(f.name) + (f.use === 'usual' ? '★' : '')).join(' ')
        + (shown.length > 3 ? ` +${shown.length - 3}` : '');
      const tip = `Free at ${where}, ${b.start.slice(11)}–${b.end.slice(11)}: ` + b.fields.map(f => f.name + (f.note ? ` (${f.note})` : '')).join(', ')
        + (canBook ? ' · click to plan a flight here' : '');
      const top = (h(b.start) - first) * HOUR, height = (h(b.end) - h(b.start)) * HOUR;
      const hidden = pieces.some(x => x.b.status !== 'rejected' && x.s <= h(b.start) + 0.25 && x.e > h(b.start));  // a slot covers its label
      const inner = hidden ? '' : canBook ? `<button type="button" class="plan-here" data-place="${p.id}" data-start="${b.start}" data-end="${b.end}" title="${esc(tip)}">${esc(label)}</button>`
        : `<span title="${esc(tip)}">${esc(label)}</span>`;
      return `<div class="ss-free" style="top:${top}px;height:${height}px">${inner}</div>`;
    }).join('')).join('');
  }
  // The line above the agenda: hide or show the bands.
  function about() {
    if (!ssFree || !ssFree.places.length) return '';
    const where = esc(ssFree.places.map(p => p.provider || p.name).join(', '));
    return `<a href="#" onclick="SuperSaasAgenda.toggleFree(); return false"
      title="The free blocks at ${where}, as green bands">${showFree ? 'Hide' : 'Show'} free blocks at ${where}</a>`;
  }

  // A slot at a location booked through SuperSaaS: what was ticked, what the logbook found booked there, and when it
  // could not book: why, with Book there (bookers) and Try again.
  function ssSlotHTML(slot) {
    const x = slot.external, day = slot.start.slice(0, 10);
    const STATE = {waiting: 'waiting for approval or payment', approved: 'approved', paid: 'paid'};
    const stateOf = b => b.state ? STATE[b.state] : b.status || '';
    // One entry per field with its consecutive blocks as one time; the state once (or counted when they differ) and the
    // booking numbers in the tooltip.
    const blocks = list => {
      const by = {};
      [...list].sort((a, b) => a.start.localeCompare(b.start)).forEach(b => (by[b.field] = by[b.field] || []).push(b));
      return Object.entries(by).map(([field, bs]) => {
        const spans = bs.reduce((out, b) => { const last = out[out.length - 1];
          last && last.end === b.start ? last.end = b.end : out.push({start: b.start, end: b.end}); return out; }, []);
        const states = {};
        bs.forEach(b => { const st = stateOf(b); if (st) states[st] = (states[st] || 0) + 1; });
        const kinds = Object.entries(states);
        const state = kinds.length === 1 ? kinds[0][0] : kinds.map(([st, n]) => `${n} ${st}`).join(', ');
        const tip = bs.filter(b => b.id).map(b => `${b.start.slice(11)}–${b.end.slice(11)} no. ${b.id}${b.status ? ' (SuperSaaS: ' + b.status + ')' : ''}`).join('\n');
        return `<span title="${esc(tip)}">${esc(field)} ${spans.map(k => k.start.slice(11) + '–' + k.end.slice(11)).join(', ')}${state ? ` <span class="mute">· ${esc(state)}</span>` : ''}</span>`;
      }).join(' · ');
    };
    const [cls, label, text] = x.status === 'booked' ? ['approved', 'Booked', blocks(x.found)]
      : x.error ? ['rejected', 'Not booked', esc(x.error) + (x.found.length ? ' · booked: ' + blocks(x.found) : '')]
      : x.status === 'requested' ? ['pending', x.blocks.length ? 'Booking…' : 'Requested', x.blocks.length ? blocks(x.blocks) : 'nothing ticked: the bookers were mailed']
      : ['pending', 'Not booked yet', (x.blocks.length ? blocks(x.blocks) + ' · ' : '') + 'booked once a team is approved'];
    const btn = (txt, act, tip) => ` <button type="button" class="sec" style="padding:1px 8px;font-size:12px" title="${tip}" onclick="${act}">${txt}</button>`;
    const due = x.book_by ? ' · book by ' + esc(span(x.book_by, x.book_by).split('–')[0]) : '';
    return `<dl class="op-ext"><dt>${esc(x.provider || 'SuperSaaS')}</dt><dd><span class="op-st ${cls}">${label}</span> ${text}${x.status !== 'booked' ? due : ''}
      ${x.status === 'requested' && x.can_book ? `<a class="sec\" href="/api/operations/places/${slot.place_id}/supersaas?date=${day}" target="_blank" rel="noopener noreferrer" style="margin-left:6px;font-size:12px">Book there ↗</a>` : ''}
      ${x.status === 'requested' && x.error && x.can_retry ? btn('Try again', 'SuperSaasAgenda.retry()', 'Let the logbook book the missing blocks again') : ''}</dd></dl>`;
  }
  async function retrySS() {
    try { await api(`/api/operations/${slotOpen.id}/supersaas/retry`, json('POST', {})); }
    catch (e) { $('slotError').textContent = e.message; return; }
    openSlot(slotOpen.id);
    setTimeout(() => { if ($('slotDialog').open && slotOpen) openSlot(slotOpen.id); }, 8000);
  }

  // Change time of a slot: the blocks of the new time. inputs: {el, start, end}. What is ticked moves with the start
  // until other blocks are ticked.
  function changeTime(slot, inputs) {
    const external = slot.external;
    const shifted = () => {
      const moved = new Date(inputs.start.value) - new Date(slot.start);
      return external.blocks.map(b => b.field + '|' + local(new Date(new Date(b.start).getTime() + moved)));
    };
    const refresh = () => {
      if (!inputs.start.value || !inputs.end.value) return;
      host.ticks = shifted();
      SuperSaasPicker.follow(host);
      SuperSaasPicker.load(slot.geometry, {start: inputs.start.value, end: inputs.end.value}, host);
    };
    const host = {change: true, el: inputs.el, form: inputs, ticks: shifted(),
                  own: external.found.map(b => b.field + '|' + b.start), onTime: refresh};
    SuperSaasPicker.reset();
    return {refresh, body: () => blocksBody(SuperSaasPicker.changed())};
  }
  const blocksBody = blocks => blocks ? {supersaas_blocks: blocks} : {};

  const provider = {
    mode: 'supersaas',
    about, freeBands, slotHTML: ssSlotHTML, changeTime,
    pick: SuperSaasPicker.load,
    reset: SuperSaasPicker.reset,
    planBody: () => blocksBody(SuperSaasPicker.planned()),
    cancelText: external => external.found.length ? ' The logbook cancels its bookings there.' : '',
    readUrl(params) {
      let saved = null;
      try { saved = localStorage.getItem('agenda.free'); } catch (e) {}
      showFree = (params.get('free') || saved) !== '0';
    },
    writeUrl(params) { window.viewState.set(params, 'free', showFree ? '' : '0', ''); },
  };
  Modules.on('agenda.booking_provider', () => provider);
  return {toggleFree, retry: retrySS};
})();
