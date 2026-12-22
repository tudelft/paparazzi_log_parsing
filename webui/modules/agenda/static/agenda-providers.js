// Booking providers: modules for locations that are booked elsewhere other than by mail (page hook
// agenda.booking_provider; TECHNICAL.md, Booking providers), and the names this page gives to their scripts.
// From agenda-state.js: AgendaState. From agenda-dates.js: AgendaDates.
window.AgendaProviders = (() => {
  const all = Modules.call('agenda.booking_provider').filter(Boolean);

  // The provider of a location's or slot's external booking; undefined: none, or booked by mail
  const of = booking => booking ? all.find(provider => provider.mode === booking.mode) : undefined;

  return {all, of};
})();

// The scripts of other modules use these names, besides $ and the theme's api and esc: keep them.
Object.assign(window, {
  HOUR: 40,  // height of an hour in the agenda, in pixels
  json: AgendaState.jsonRequest,
  local: AgendaDates.localTime,
  span: AgendaDates.span,
  openSlot: id => AgendaSlot.open(id),
  paint: scrollToMorning => AgendaPage.paint(scrollToMorning),
});
Object.defineProperties(window, {
  ops: {get: () => AgendaState.state.operations},
  slotOpen: {get: () => AgendaSlot.shown()},
});
