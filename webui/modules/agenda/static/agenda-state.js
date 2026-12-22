// What the Agenda page shows (the days, the tab, the bookings) and the questions its other files ask about it.
// Shared by the other agenda-*.js files.
// From agenda-dates.js: AgendaDates.

// Also for the handlers in the page's HTML and the scripts of other modules
window.$ = id => document.getElementById(id);

window.AgendaState = (() => {
  const {addDays, inZone, isoDate, mondayOf, startOfDay} = AgendaDates;
  // The number of days per view. Work week and Week start on a Monday, Day and 3 days on any day.
  const VIEWS = {day: 1, '3d': 3, work: 5, week: 7};
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const state = {
    me: null,  // the account, from /api/me
    view: 'work',
    firstDay: null,  // Date of the first day shown
    tab: 'all',  // or the id of an item, as text
    data: {things: [], bookings: []},  // GET /api/bookings: the items, and the bookings of the days shown
    operations: null,  // GET /api/operations/options, only with Outdoor operations
    slotInUrl: 0,  // a slot to open once the agenda is there
  };

  // ---- The days shown

  const dayCount = () => VIEWS[state.view];
  const startsOnMonday = () => state.view === 'work' || state.view === 'week';
  const firstDayFor = date => startsOnMonday() ? mondayOf(date) : startOfDay(date);
  const dayShown = index => addDays(state.firstDay, index);
  const daysShown = () => Array.from({length: dayCount()}, (_, index) => isoDate(dayShown(index)));

  // ---- Items

  const isOperations = thing => !!thing && thing.kind === 'operations';
  const item = id => state.data.things.find(thing => thing.id === id);
  const tabItem = () => state.tab === 'all' ? null : item(Number(state.tab));  // null: All
  const isAdmin = () => !!state.me?.is_admin;
  // Administrators may book any open item (for themselves only with the qualification; the server checks that).
  const canBook = thing => thing.can_book || (isAdmin() && thing.active);

  function canBookHere() {
    const thing = tabItem();
    return thing ? canBook(thing) : state.data.things.some(canBook);
  }

  // ---- Time zone: the agenda's times are in the server's (LOGDB_TIME_ZONE), whatever the browser's zone is

  const timeZone = () => state.data.time_zone || browserZone;
  const inAgendaZone = when => inZone(when, timeZone());
  // Now on the agenda's clock, as a Date to count with; the browser may already have another day.
  const agendaNow = () => new Date(inAgendaZone(Date.now()));

  const jsonRequest = (method, body) => ({
    method,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });

  return {
    state,
    VIEWS,
    browserZone,
    dayCount,
    firstDayFor,
    dayShown,
    daysShown,
    isOperations,
    item,
    tabItem,
    isAdmin,
    canBook,
    canBookHere,
    timeZone,
    inAgendaZone,
    agendaNow,
    jsonRequest,
  };
})();
