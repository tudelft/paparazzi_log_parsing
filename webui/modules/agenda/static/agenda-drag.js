// Dragging in the days of the Agenda page, in quarter hours: over a free part to book that time, and a booking to
// another time or day. Nothing is saved yet: the booking dialog opens with the times.
// From agenda-state.js: $. From agenda-dates.js: AgendaDates. From agenda-providers.js: HOUR.
// From agenda-booking.js: AgendaBooking.
window.AgendaDrag = (() => {
  const {addDays, clockOf, localTime, twoDigits} = AgendaDates;
  const QUARTERS_PER_HOUR = 4;
  const QUARTER_MINUTES = 15;
  const QUARTER_PX = HOUR / QUARTERS_PER_HOUR;
  const NEW_DRAG_PX = 4;  // less is a click
  const MOVE_DRAG_PX = 5;

  function newGhost() {
    const ghost = document.createElement('div');
    ghost.className = 'ghost';
    return ghost;
  }

  // The click that ends a drag is not a click on the booking.
  function ignoreNextClick(block) {
    block.dataset.dragged = '1';
    setTimeout(() => { delete block.dataset.dragged; });
  }

  // ---- A new booking

  // The local time a number of quarter hours after midnight of the column's day
  function timeAt(column, quarters) {
    const hour = Math.floor(quarters / QUARTERS_PER_HOUR);
    const minutes = quarters % QUARTERS_PER_HOUR * QUARTER_MINUTES;
    return `${column.dataset.day}T${twoDigits(hour)}:${twoDigits(minutes)}`;
  }

  // Drag to pick the start and end; a plain click books an hour from there. With from {block, open} the drag starts on
  // a booking the person may not move: a plain click then opens that booking.
  function startNew(down, column, from) {
    if (down.pointerType === 'mouse' && down.button !== 0) return;
    if (down.pointerType === 'touch') return;  // a finger scrolls; a tap still books or opens the booking
    down.preventDefault();
    const top = column.getBoundingClientRect().top;
    const start = Math.floor((down.clientY - top) / QUARTER_PX);
    let end = start + QUARTERS_PER_HOUR;
    let isDragged = false;
    const ghost = newGhost();
    const range = () => ({first: Math.min(start, end), last: Math.max(start, end)});

    function draw() {
      if (!ghost.isConnected) column.append(ghost);
      const {first, last} = range();
      const length = Math.max(last - first, 1);
      ghost.style.top = first * QUARTER_PX + 'px';
      ghost.style.height = length * QUARTER_PX + 'px';
      ghost.textContent = `${clockOf(timeAt(column, first))}–${clockOf(timeAt(column, first + length))}`;
    }

    function move(event) {
      const quarter = Math.max(0, Math.round((event.clientY - top) / QUARTER_PX));
      if (quarter === end || Math.abs(event.clientY - down.clientY) <= NEW_DRAG_PX) return;
      isDragged = true;
      end = quarter === start ? start + 1 : quarter;
      draw();
    }

    function stop(event) {
      column.onpointermove = column.onpointerup = column.onpointercancel = null;
      ghost.remove();
      if (event.type === 'pointercancel') return;
      if (from) ignoreNextClick(from.block);
      if (from && !isDragged) {
        from.open();
        return;
      }
      const {first, last} = range();
      const until = isDragged ? timeAt(column, Math.max(last, first + 1)) : null;
      AgendaBooking.openNew(timeAt(column, first), until);
    }

    if (!from) draw();  // from a booking: only once the mouse drags
    column.setPointerCapture(down.pointerId);
    column.onpointermove = move;
    column.onpointerup = column.onpointercancel = stop;
  }

  function bindColumn(column) {
    column.onpointerdown = event => {
      if (event.target === column) startNew(event, column);
    };
    column.onclick = event => {  // touch: book an hour from the tapped half hour
      if (event.target !== column || event.pointerType === 'mouse' || !event.pointerType) return;
      const halfHours = Math.floor(event.offsetY / (HOUR / 2));
      AgendaBooking.openNew(timeAt(column, halfHours * 2));
    };
  }

  // ---- Another time or day for a booking, with the same length

  function shifted(booking, days, quarters) {
    const shift = time => {
      const date = addDays(new Date(time), days);
      date.setMinutes(date.getMinutes() + quarters * QUARTER_MINUTES);
      return localTime(date);
    };
    return {start: shift(booking.start), end: shift(booking.end)};
  }

  function columnAt(columns, x) {
    return columns.find(column => {
      const box = column.getBoundingClientRect();
      return x >= box.left && x < box.right;
    });
  }

  // With a mouse or pen. Save confirms the move, so it sends at most the usual emails.
  function bindMove(block, piece) {
    block.onpointerdown = down => {
      if (down.pointerType === 'touch' || down.button !== 0) return;
      const columns = [...$('week').querySelectorAll('.col')];
      let ghost = null;  // there once the mouse drags
      let days = 0;
      let quarters = 0;

      function move(event) {
        const distance = Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY);
        if (!ghost && distance < MOVE_DRAG_PX) return;
        ghost = ghost || newGhost();
        block.classList.add('moving');
        const column = columnAt(columns, event.clientX) || columns[piece.column];
        days = columns.indexOf(column) - piece.column;
        quarters = Math.round((event.clientY - down.clientY) / QUARTER_PX);
        const {start, end} = shifted(piece.booking, days, quarters);
        if (ghost.parentNode !== column) column.append(ghost);
        ghost.style.top = piece.startHour * HOUR + quarters * QUARTER_PX + 'px';
        ghost.style.height = block.offsetHeight + 'px';
        ghost.textContent = `${clockOf(start)}–${clockOf(end)}`;
      }

      function stop(event) {
        block.onpointermove = block.onpointerup = block.onpointercancel = null;
        if (!ghost) return;
        ghost.remove();
        block.classList.remove('moving');
        ignoreNextClick(block);
        if (event.type === 'pointercancel' || (!days && !quarters)) return;
        AgendaBooking.open(piece.booking.id, shifted(piece.booking, days, quarters));
      }

      block.setPointerCapture(down.pointerId);
      block.onpointermove = move;
      block.onpointerup = block.onpointercancel = stop;
    };
  }

  return {bindColumn, startNew, bindMove};
})();
