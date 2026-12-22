// Drag in a day column to pick the start and end (quarter hours); a plain click books an hour from there. A drag can
// also start on a booking the user may not move (from): a plain click then opens that booking (open) instead.
function bindSlotDrag(col, first) {
  const QUARTER = HOUR / 4;
  const at = y => Math.max(0, Math.round(y / QUARTER));
  const time = q => { const h = first + q / 4; return `${col.dataset.day}T${pad(Math.floor(h))}:${pad(Math.round(h % 1 * 60))}`; };
  col.onpointerdown = e => { if (e.target === col) col.startDrag(e); };
  col.startDrag = (e, from, open) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerType === 'touch') return;  // a finger scrolls; a tap still books (click below) or opens the booking
    e.preventDefault();
    const box = col.getBoundingClientRect(), start = Math.floor((e.clientY - box.top) / QUARTER);
    let end = start + 4, moved = false;
    const ghost = document.createElement('div');
    ghost.className = 'ghost';
    if (!from) col.append(ghost);  // from a booking: only once the mouse drags (a click opens the booking)
    const draw = () => {
      if (!ghost.isConnected) col.append(ghost);
      const a = Math.min(start, end), b = Math.max(start, end);
      ghost.style.top = a * QUARTER + 'px';
      ghost.style.height = Math.max(b - a, 1) * QUARTER + 'px';
      ghost.textContent = `${time(a).slice(11)}–${time(Math.max(b, a + 1)).slice(11)}`;
    };
    if (!from) draw();
    col.setPointerCapture(e.pointerId);
    col.onpointermove = m => {
      const q = at(m.clientY - box.top);
      if (q !== end && Math.abs(m.clientY - e.clientY) > 4) { moved = true; end = q === start ? start + 1 : q; draw(); }
    };
    col.onpointerup = col.onpointercancel = u => {
      col.onpointermove = col.onpointerup = col.onpointercancel = null;
      ghost.remove();
      if (u.type === 'pointercancel') return;
      if (from) {  // the click that ends this is not a click on the booking
        from.dataset.dragged = '1';
        setTimeout(() => { delete from.dataset.dragged; });
        if (!moved) { open(); return; }
      }
      const a = Math.min(start, end), b = Math.max(start, end);
      openBooking(time(a), null, moved ? time(Math.max(b, a + 1)) : null);
    };
  };
  col.onclick = e => {  // touch: book an hour from the tapped half hour
    if (e.target !== col || e.pointerType === 'mouse' || !e.pointerType) return;
    const q = Math.floor(e.offsetY / (HOUR / 2)) * 2;
    openBooking(time(q));
  };
}
// Drag a booking (mouse or pen) to another time or day, in quarter hours with the same length. Nothing is saved yet:
// the booking opens with the new times, so Save confirms the move (and sends at most the usual emails).
const shifted = (b, days, quarters) => [b.start, b.end].map(t => {
  const d = new Date(t);
  d.setDate(d.getDate() + days);
  d.setMinutes(d.getMinutes() + quarters * 15);
  return local(d);
});
function bindMove(el, p, first) {
  const QUARTER = HOUR / 4;
  el.onpointerdown = e => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    const cols = [...$('week').querySelectorAll('.col')];
    let ghost = null, days = 0, quarters = 0;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = m => {
      if (!ghost && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 5) return;
      if (!ghost) { ghost = document.createElement('div'); ghost.className = 'ghost'; el.classList.add('moving'); }
      const col = cols.find(c => { const r = c.getBoundingClientRect(); return m.clientX >= r.left && m.clientX < r.right; }) || cols[p.i];
      days = cols.indexOf(col) - p.i;
      quarters = Math.round((m.clientY - e.clientY) / QUARTER);
      const [start, end] = shifted(p.b, days, quarters);
      if (ghost.parentNode !== col) col.append(ghost);
      ghost.style.top = (p.s - first) * HOUR + quarters * QUARTER + 'px';
      ghost.style.height = el.offsetHeight + 'px';
      ghost.textContent = `${start.slice(11)}–${end.slice(11)}`;
    };
    el.onpointerup = el.onpointercancel = u => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
      if (!ghost) return;
      ghost.remove();
      el.classList.remove('moving');
      el.dataset.dragged = '1';  // not the click that ends the drag
      setTimeout(() => { delete el.dataset.dragged; });
      if (u.type === 'pointercancel' || (!days && !quarters)) return;
      const [start, end] = shifted(p.b, days, quarters);
      openBooking(null, p.b.id, null, {start, end});
    };
  };
}
