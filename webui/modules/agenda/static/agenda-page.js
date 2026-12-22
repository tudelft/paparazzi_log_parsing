// Starts the Agenda page: loads and draws the agenda, moves through the days, and keeps the days, view, tab and slot in
// the URL. Loaded after the other agenda-*.js files.
// From agenda-state.js: AgendaState, $. From agenda-dates.js: AgendaDates. From agenda-providers.js: AgendaProviders.
// From agenda-tabs.js: AgendaTabs. From agenda-grid.js: AgendaGrid. From agenda-slot.js: AgendaSlot.
// From the theme: viewState, closeMenus.
window.AgendaPage = (() => {
  const {state, VIEWS, browserZone, agendaNow, dayCount, dayShown, daysShown, firstDayFor} = AgendaState;
  const {isAdmin, tabItem} = AgendaState;
  const {addDays, dayAndMonth, dayOf, isoDate, weekday} = AgendaDates;
  const VIEW_KEY = 'agenda.view';  // in this browser
  const LOOK_AGAIN_MS = 60000;
  const DAYS_PER_WEEK = 7;
  const SATURDAY = 5;  // days after Monday
  let lookAgainTimer = null;
  // Today by the browser's clock: the agenda's time zone is only known after the first answer
  let isTodayGuessed = false;

  // ---- Loading

  // A work week also loads its weekend, for the hint
  const lastDayToLoad = () => dayShown(state.view === 'work' ? DAYS_PER_WEEK - 1 : dayCount() - 1);

  async function load() {
    $('err').textContent = '';
    try {
      state.data = await api(`/api/bookings?from=${isoDate(state.firstDay)}&to=${isoDate(lastDayToLoad())}`);
      if (state.data.things.some(AgendaState.isOperations) && !state.operations) {
        state.operations = await api('/api/operations/options').catch(() => null);
      }
    } catch (error) {
      $('err').textContent = error.message;
      return;
    }
    if (correctToday()) {
      load();
      return;
    }
    paintRange();
    leaveLockedTab();
    paint(true);
    lookAgainLater();
    openSlotInUrl();
  }

  // Now that the agenda's time zone is known: true when today is another day there, so other days must be loaded
  function correctToday() {
    if (!isTodayGuessed) return false;
    isTodayGuessed = false;
    const firstDay = firstDayFor(agendaNow());
    if (isoDate(firstDay) === isoDate(state.firstDay)) return false;
    state.firstDay = firstDay;
    return true;
  }

  function leaveLockedTab() {
    const thing = tabItem();
    if (state.tab === 'all' || thing?.can_view) return;
    if (thing) AgendaTabs.openLock(thing, 'see the agenda of');
    state.tab = 'all';
    window.viewState.save();
  }

  // A slot still being booked elsewhere (in the background): look again in a minute, or a minute later when the page
  // is hidden or a dialog is open.
  function lookAgainLater() {
    clearTimeout(lookAgainTimer);
    if (!state.data.bookings.some(booking => booking.operation?.external_status === 'requested')) return;
    lookAgainTimer = setTimeout(() => {
      if (!document.hidden && !document.querySelector('dialog[open]')) load();
      else lookAgainTimer = setTimeout(load, LOOK_AGAIN_MS);
    }, LOOK_AGAIN_MS);
  }

  function openSlotInUrl() {
    const id = state.slotInUrl;
    if (!id) return;
    state.slotInUrl = 0;
    window.viewState.save();
    AgendaSlot.open(id);
  }

  // ---- Drawing

  function paintRange() {
    const first = state.firstDay;
    const last = dayShown(dayCount() - 1);
    $('range').textContent = dayCount() === 1
      ? `${weekday(first)} ${dayAndMonth(first)} ${first.getFullYear()}`
      : `${dayAndMonth(first)} – ${dayAndMonth(last)} ${last.getFullYear()}`;
    const zone = AgendaState.timeZone();
    $('range').title = `Times are ${zone}` + (zone === browserZone ? '' : ` (your computer uses ${browserZone})`);
  }

  // scrollToMorning: for other days, not for another tab
  function paint(scrollToMorning) {
    AgendaTabs.paintTabs();
    AgendaTabs.paintAbout();
    paintControls();
    const bookings = state.data.bookings.filter(booking =>
      state.tab === 'all' || booking.thing_id === Number(state.tab));
    paintWeekendHint(bookings);
    AgendaGrid.paint(bookings, scrollToMorning);
  }

  function paintControls() {
    const label = AgendaState.isOperations(tabItem()) ? 'Plan flight' : 'New booking';
    $('newBtn').hidden = !AgendaState.canBookHere();
    $('newBtn').querySelector('.long').textContent = label;
    $('newBtn').setAttribute('aria-label', label);
    $('addItemMenu').hidden = !isAdmin();
    $('todayBtn').hidden = daysShown().includes(dayOf(AgendaState.inAgendaZone(Date.now())));
    for (const button of $('viewSeg').children) {
      const isCurrent = button.dataset.view === state.view;
      button.classList.toggle('on', isCurrent);
      button.setAttribute('aria-pressed', String(isCurrent));
    }
  }

  // A work week: the number of bookings in its weekend, with a link to the whole week
  function paintWeekendHint(bookings) {
    const start = isoDate(dayShown(SATURDAY)) + 'T00:00';
    const end = isoDate(dayShown(DAYS_PER_WEEK)) + 'T00:00';
    const count = state.view === 'work' ? bookings.filter(booking =>
      booking.status !== 'rejected' && booking.start < end && booking.end > start).length : 0;
    $('weekendHint').hidden = !count;
    $('weekendHint').innerHTML = count ? `Weekend: ${count} booking${count === 1 ? '' : 's'} ·
      <a href="#" onclick="AgendaPage.setView('week'); return false">show the week</a>` : '';
  }

  // ---- Days and view

  // direction: -1 earlier, 1 later (by a week, or by the days shown), 0 today
  function move(direction) {
    const days = state.view === 'work' ? DAYS_PER_WEEK : dayCount();
    if (direction) isTodayGuessed = false;
    state.firstDay = direction ? addDays(state.firstDay, direction * days) : firstDayFor(agendaNow());
    window.viewState.save(true);
    load();
  }

  function setView(view) {
    if (!VIEWS[view] || view === state.view) return;
    const today = agendaNow();
    const anchor = daysShown().includes(isoDate(today)) ? today : state.firstDay;  // keep today in view
    state.view = view;
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // no storage: only for now
    }
    state.firstDay = firstDayFor(anchor);
    window.viewState.save(true);
    load();
  }

  // ---- URL

  const defaultView = () => matchMedia('(max-width:700px)').matches ? 'day' : 'work';
  const numberIn = (params, name) => /^\d+$/.test(params.get(name) || '') ? params.get(name) : '';

  function savedView() {
    try {
      return localStorage.getItem(VIEW_KEY);
    } catch {
      return null;
    }
  }

  // null: none, so today
  function dayIn(params) {
    const text = params.get('week') || '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(text + 'T00:00') : null;
    return isNaN(date) ? null : date;
  }

  function readUrl(params) {
    state.view = [params.get('view'), savedView()].find(view => VIEWS[view]) || defaultView();
    const day = dayIn(params);
    isTodayGuessed = !day && !state.data.time_zone;
    state.firstDay = firstDayFor(day || agendaNow());
    state.tab = numberIn(params, 'item') || 'all';
    state.slotInUrl = Number(numberIn(params, 'slot'));
    AgendaProviders.all.forEach(provider => provider.readUrl(params));
  }

  function writeUrl(params) {
    const firstDay = isoDate(state.firstDay);
    const set = (name, value, usual) => window.viewState.set(params, name, value, usual);
    if (!state.slotInUrl) params.delete('slot');
    set('week', firstDay === isoDate(firstDayFor(agendaNow())) ? '' : firstDay, '');
    set('view', state.view, defaultView());
    set('item', state.tab === 'all' ? '' : state.tab, '');
    AgendaProviders.all.forEach(provider => provider.writeUrl(params));
  }

  // ---- The page's ⋯ and the open item's ⋯: small menus that close on a click elsewhere or Escape

  function toggleMenu(button) {
    const menu = button.nextElementSibling;
    const opens = menu.hidden;
    closeMenus();
    menu.hidden = !opens;
    button.setAttribute('aria-expanded', String(opens));
    if (opens) menu.querySelector('button')?.focus();
  }

  document.addEventListener('click', event => {
    const viewButton = event.target.closest('#viewSeg [data-view]');
    if (viewButton) {
      setView(viewButton.dataset.view);
      return;
    }
    const menuButton = event.target.closest('#moreBtn, #itemMoreBtn');
    if (menuButton) {
      toggleMenu(menuButton);
      return;
    }
    if (event.target.closest('.menu-pop .ext-item') || !event.target.closest('.menu-wrap')) closeMenus();
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const openMenu = [...document.querySelectorAll('.menu-pop')].find(menu => !menu.hidden);
    if (!openMenu) return;
    closeMenus();
    openMenu.previousElementSibling.focus();
  });

  // ---- Start

  async function start() {
    try {
      const response = await fetch('/api/me');
      state.me = (await response.json()).user;
      $('who').textContent = state.me.display_name + (state.me.is_admin ? ' (admin)' : '');
      load();
    } catch (error) {
      $('err').textContent = error.message;
    }
  }

  window.viewState.setup(readUrl, writeUrl, load);
  start();

  return {load, paint, move, setView};
})();
