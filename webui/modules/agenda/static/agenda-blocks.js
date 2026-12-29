// One booking as a block in a day of the Agenda page: its HTML, tooltip and place.
// A piece is the part of a booking on one day: {booking, column, startHour, endHour, lane, laneCount}; AgendaGrid makes
// them.
// From agenda-state.js: AgendaState. From agenda-dates.js: AgendaDates. From agenda-providers.js: AgendaProviders,
// HOUR.
window.AgendaBlocks = (() => {
  const {state, item} = AgendaState;
  const {clockOf, spaced} = AgendaDates;
  const FULL_WIDTH_PERCENT = 100;
  const WIDTH_WITH_STRIP_PERCENT = 85;  // leaves a free strip at the right, to drag a new booking next to the others
  const GAP_PX = 2;
  const MIN_HEIGHT_PX = 18;

  const STATE_LABELS = {
    pending: '<span class="state">Pending</span>',
    rejected: '<span class="state">Rejected</span>',
  };

  // colour: of the item; a booking outside the logbook has the one of its class
  function blockStyle(piece, hasStrip) {
    const width = hasStrip ? WIDTH_WITH_STRIP_PERCENT : FULL_WIDTH_PERCENT;
    const colour = piece.booking.outside ? '' : `--c:${esc(item(piece.booking.thing_id).colour || 'var(--acc)')};`;
    const height = Math.max((piece.endHour - piece.startHour) * HOUR - GAP_PX, MIN_HEIGHT_PX);
    return `${colour}top:${piece.startHour * HOUR}px;height:${height}px;
      left:calc(${piece.lane / piece.laneCount * width}% + 2px);width:calc(${width / piece.laneCount}% - 4px)`;
  }

  const listText = parts => parts.filter(Boolean).join(' · ');

  // ---- An Outdoor operations slot: its location, teams and PICs; opens the slot (it cannot be moved here)

  function externalTagHtml(booking) {
    const {operation} = booking;
    const tag = AgendaProviders.slotTag(booking);
    if (tag) return `<span class="op-tag gone" title="${esc(tag.title)}">${esc(tag.text)}</span>`;
    if (operation.external_status === 'booked') {
      const number = operation.external_ref ? ' · ' + esc(operation.external_ref) : '';
      return `<span class="op-tag booked" title="Booked externally">Booked${number}</span>`;
    }
    if (operation.external_status !== 'requested') return '';
    return '<span class="op-tag" title="Requested, not booked yet">Requested</span>';
  }

  function slotHtml(piece, hasStrip) {
    const {booking} = piece;
    const {operation} = booking;
    const teams = `${operation.teams} team${operation.teams === 1 ? '' : 's'} · ${operation.pics.join(', ')}`;
    const when = `${clockOf(booking.start)}–${clockOf(booking.end)}`;
    const waiting = operation.pending ? operation.pending + ' waiting for approval' : '';
    const waitingTag = operation.pending ? `<span class="op-tag">${operation.pending} waiting</span>` : '';
    return `<div role="button" tabindex="0" class="bk${booking.status === 'rejected' ? ' rejected' : ''}"
        data-id="${booking.id}" data-op="1" title="${esc(listText([operation.place, teams, when, waiting]))}"
        style="${blockStyle(piece, hasStrip)}">
        <b>${STATE_LABELS[booking.status] || ''}${esc(operation.place)}</b><span>${esc(teams)}</span>
        ${waitingTag}${externalTagHtml(booking)}
      </div>`;
  }

  // ---- A booking at a location booked elsewhere, without a slot here (AgendaProviders.outside)

  function outsideHtml(piece, index, hasStrip) {
    const {outside} = piece.booking;
    return `<div role="button" tabindex="0" class="bk outside${outside.isGone ? ' gone' : ''}" data-piece="${index}"
        title="${esc(outside.tooltip)}" style="${blockStyle(piece, hasStrip)}">
        <b>${esc(outside.title)}</b><span>${esc(outside.text)}</span>
        <span class="op-tag${outside.isGone ? ' gone' : ' none'}">${esc(outside.tag)}</span>
      </div>`;
  }

  // ---- A booking

  function stateText(booking) {
    if (booking.status === 'pending') return `Waiting for approval (requested by ${booking.person})`;
    if (booking.status !== 'rejected') return '';
    return 'Not approved' + (booking.review_note ? ': ' + booking.review_note : '');
  }

  function tooltip(booking, thing, flags) {
    return listText([
      stateText(booking),
      state.tab === 'all' ? thing.name : '',
      booking.description,
      booking.person,
      `${spaced(booking.start)} – ${spaced(booking.end)}`,
      ...flags.map(flag => flag.label),
    ]);
  }

  // The bookings of the same item at the same time that were made earlier
  function bookedBefore(booking, bookings) {
    const isEarlier = other => other.created_at < booking.created_at
      || (other.created_at === booking.created_at && other.id < booking.id);
    const counts = other => !other.operation && other.status !== 'rejected';
    if (!counts(booking)) return [];
    return bookings.filter(other => other !== booking && counts(other) && other.thing_id === booking.thing_id
      && other.start < booking.end && other.end > booking.start && isEarlier(other));
  }

  function ordinal(number) {
    const isTeen = number % 100 >= 11 && number % 100 <= 13;
    const ending = isTeen ? 'th' : ['th', 'st', 'nd', 'rd'][number % 10] || 'th';
    return number + ending;
  }

  // 2nd, 3rd, … of overlapping bookings of one item, by when they were booked (the first one has no badge)
  function orderHtml(booking, bookings) {
    const earlier = bookedBefore(booking, bookings);
    if (!earlier.length) return '';
    const title = `Booked after ${earlier.map(other => other.person).join(', ')}, during the same time`;
    return `<small class="order" title="${esc(title)}">${ordinal(earlier.length + 1)}</small>`;
  }

  function flagHtml(flag) {
    const style = flag.colour ? ` style="--c:${esc(flag.colour)}"` : '';
    return `<span class="tag"${style}>${flag.colour ? '<i></i>' : ''}${esc(flag.label)}</span>`;
  }

  function bookingHtml(piece, index, bookings, hasStrip) {
    const {booking} = piece;
    const thing = item(booking.thing_id);
    const flags = thing.flags.filter(flag => booking.flags.includes(flag.id));
    const classes = ['bk'];
    if (booking.can_edit) classes.push('movable');
    if (booking.status !== 'approved') classes.push(booking.status);
    return `<div role="button" tabindex="0" class="${classes.join(' ')}" data-id="${booking.id}"
        data-piece="${index}" title="${esc(tooltip(booking, thing, flags))}"
        style="${blockStyle(piece, hasStrip)}">
        <b>${STATE_LABELS[booking.status] || ''}${esc(booking.description)}</b>
        <span>${esc(booking.person)}</span>
        <span>${clockOf(booking.start)}–${clockOf(booking.end)}</span>
        ${orderHtml(booking, bookings)}
        ${flags.length ? `<span class="tags">${flags.map(flagHtml).join('')}</span>` : ''}
      </div>`;
  }

  // index: the piece's place in the list of the grid; bookings: all that are shown
  function html(piece, index, bookings, hasStrip) {
    if (piece.booking.outside) return outsideHtml(piece, index, hasStrip);
    return piece.booking.operation ? slotHtml(piece, hasStrip) : bookingHtml(piece, index, bookings, hasStrip);
  }

  return {html};
})();
