// The days of the Agenda page: a column per day with its bookings and the line of the current time.
// From agenda-state.js: AgendaState, $. From agenda-dates.js: AgendaDates. From agenda-providers.js: AgendaProviders,
// HOUR. From agenda-blocks.js: AgendaBlocks. From agenda-drag.js: AgendaDrag. From agenda-booking.js: AgendaBooking.
// From agenda-slot.js: AgendaSlot. From agenda-plan.js: AgendaPlan.
window.AgendaGrid = (() => {
  const {state, inAgendaZone} = AgendaState;
  const {dayOf, hourOf, twoDigits, weekday} = AgendaDates;
  const HOURS_PER_DAY = 24;
  const MORNING_HOUR = 8;  // at the top of a new view
  const EVENING_HOUR = 20;
  const TOP_MARGIN_PX = 8;
  const MIN_WIDTHS = {work: '480px', week: '640px'};  // of the days; narrower screens scroll
  const NOW_LINE_MS = 60000;

  // ---- Pieces: the part of each booking on each day (fields: agenda-blocks.js)

  function piecesOf(bookings, days) {
    const pieces = [];
    for (const booking of bookings) {
      days.forEach((day, column) => {
        const midnight = day + 'T00:00';
        const from = booking.start > midnight ? booking.start : midnight;
        if (dayOf(from) !== day || booking.end <= midnight) return;
        const endHour = dayOf(booking.end) === day ? hourOf(booking.end) : HOURS_PER_DAY;
        pieces.push({booking, column, startHour: hourOf(from), endHour});
      });
    }
    return pieces;
  }

  // Overlapping bookings of one day sit side by side: lanes per group of bookings that overlap in time.
  function setLanes(pieces) {
    pieces.sort((a, b) => a.startHour - b.startHour || b.endHour - a.endHour);
    let group = [];
    let laneEnds = [];  // the hour at which each lane is free again
    let groupEnd = -1;
    const closeGroup = () => group.forEach(piece => { piece.laneCount = laneEnds.length; });
    for (const piece of pieces) {
      if (piece.startHour >= groupEnd) {
        closeGroup();
        group = [];
        laneEnds = [];
      }
      const freeLane = laneEnds.findIndex(end => end <= piece.startHour);
      piece.lane = freeLane < 0 ? laneEnds.length : freeLane;
      laneEnds[piece.lane] = piece.endHour;
      group.push(piece);
      groupEnd = Math.max(groupEnd, piece.endHour);
    }
    closeGroup();
  }

  // ---- HTML

  function dayHeadHtml(day, today) {
    const label = `${weekday(new Date(day + 'T00:00'))} ${Number(day.slice(8))}`;
    return `<div class="dh${day === today ? ' today' : ''}">${label}</div>`;
  }

  function hoursHtml() {
    const hours = Array.from({length: HOURS_PER_DAY}, (_, hour) => `<div class="hl">${twoDigits(hour)}:00</div>`);
    return `<div>${hours.join('')}</div>`;
  }

  // The free times at locations booked elsewhere, behind the slots: one function per booking provider, called with
  // (day, first hour, can book, pieces {b: booking, s: start hour, e: end hour})
  function freeBandsOf(days) {
    if (!AgendaState.isOperations(AgendaState.tabItem())) return [];
    return AgendaProviders.all.map(provider => provider.freeBands(days));
  }

  // Bookings there without a slot, as bookings of the agenda ({start, end, outside: the provider's block})
  function outsideOf(days) {
    if (!state.data.things.some(AgendaState.isOperations)) return [];
    const blocks = AgendaProviders.outside(days);  // also on All: the slots' tags come with them
    if (!AgendaState.isOperations(AgendaState.tabItem())) return [];
    return blocks.map(block => ({start: block.start, end: block.end, outside: block}));
  }

  function gridHtml(days, pieces, bookings, today) {
    const canBook = AgendaState.canBookHere();
    const freeBands = freeBandsOf(days);

    function columnHtml(day, column) {
      const ofDay = pieces.filter(piece => piece.column === column);
      setLanes(ofDay);
      const forProviders = ofDay.map(piece => ({b: piece.booking, s: piece.startHour, e: piece.endHour}));
      const blocks = ofDay.map(piece => AgendaBlocks.html(piece, pieces.indexOf(piece), bookings, canBook));
      return `<div class="col${canBook ? ' bookable' : ''}" data-day="${day}" style="height:${HOURS_PER_DAY * HOUR}px">
          ${freeBands.map(bandHtml => bandHtml(day, 0, canBook, forProviders)).join('')}
          ${blocks.join('')}
          ${day === today ? '<div class="now-line" aria-hidden="true"></div>' : ''}
        </div>`;
    }

    return '<div class="dh"></div>' + days.map(day => dayHeadHtml(day, today)).join('')
      + hoursHtml() + days.map(columnHtml).join('');
  }

  // ---- What the blocks and columns do

  function opener(block, pieces) {
    const id = Number(block.dataset.id);
    if (block.classList.contains('outside')) return pieces[block.dataset.piece].booking.outside.open;
    if (block.dataset.op) return () => AgendaSlot.open(id);
    return () => AgendaBooking.open(id);
  }

  function bindBlock(block, pieces) {
    const column = block.parentNode;
    const open = opener(block, pieces);
    block.onclick = event => {
      event.stopPropagation();
      if (!block.dataset.dragged) open();
    };
    if (block.classList.contains('movable')) AgendaDrag.bindMove(block, pieces[block.dataset.piece]);
    else if (column.classList.contains('bookable')) {  // not yours to move: a drag books a new time from it
      block.onpointerdown = event => AgendaDrag.startNew(event, column, {block, open});
    }
    block.onkeydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      open();
    };
  }

  // A free time of a booking provider: plans a flight there
  function bindFreeTime(button) {
    const {place, start, end} = button.dataset;
    button.onpointerdown = event => event.stopPropagation();  // not a drag to book a new time
    button.onclick = event => {
      event.stopPropagation();
      AgendaPlan.openNew(start, end, Number(place));
    };
  }

  // ---- Painting

  // The morning at the top, or the first booking when all of them are outside the day
  function morningScroll(pieces) {
    const isInDay = pieces.some(piece => piece.endHour > MORNING_HOUR && piece.startHour < EVENING_HOUR);
    const hour = pieces.length && !isInDay ? Math.min(...pieces.map(piece => piece.startHour)) : MORNING_HOUR;
    return Math.max(0, hour * HOUR - TOP_MARGIN_PX);
  }

  function paint(bookings, scrollToMorning) {
    const week = $('week');
    const days = AgendaState.daysShown();
    const pieces = piecesOf([...bookings, ...outsideOf(days)], days);
    week.style.gridTemplateColumns = `44px repeat(${days.length}, minmax(84px, 1fr))`;
    week.style.minWidth = MIN_WIDTHS[state.view] || '0';
    const scrollBefore = $('scroll').scrollTop;
    week.innerHTML = gridHtml(days, pieces, bookings, dayOf(inAgendaZone(Date.now())));
    week.querySelectorAll('.bk').forEach(block => bindBlock(block, pieces));
    week.querySelectorAll('.col.bookable').forEach(AgendaDrag.bindColumn);
    week.querySelectorAll('button.plan-here').forEach(bindFreeTime);
    $('scroll').scrollTop = scrollToMorning ? morningScroll(pieces) : scrollBefore;
    placeNowLine();
  }

  // The current time as a line across today's column (the agenda's time zone), moved every minute.
  function placeNowLine() {
    const line = document.querySelector('#week .now-line');
    if (line) line.style.top = hourOf(inAgendaZone(Date.now())) * HOUR + 'px';
  }

  setInterval(placeNowLine, NOW_LINE_MS);

  return {paint};
})();
