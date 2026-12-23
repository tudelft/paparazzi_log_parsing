// Missing ▾, for administrators: only the flights without a pre-flight inspection, a date or location, or a registered
// aircraft (GET /api/logbook/missing, loaded with the logbook while the filter is on). Shows as a chip with ✕.
// The lines on Home open it with only the flights still open after two weeks, and a notice with what to do.
// Its value, also in the URL: '' (off), a kind, or '<kind>-overdue'.
// From logbook-state.js: LogbookState, $. From logbook-page.js: LogbookPage. From the theme: api, esc, closeMenus.
// Also Incomplete (incomplete.js) and Unregistered (unregistered.js).
window.LogbookMissing = (() => {
  const state = LogbookState;
  const OVERDUE = '-overdue';
  const KINDS = {
    preflight: {
      label: 'Pre-flight inspection',
      notice: 'Flights still without a pre-flight inspection',
      help: 'Tick flights and choose Change… to record it.',
    },
    incomplete: {
      label: 'Date or location',
      notice: 'Flights still without a date or location',
      button: 'Fill in…',
      open: () => window.Incomplete.open({overdue: true}),
    },
    unregistered: {
      label: 'Registered aircraft',
      notice: 'Outdoor flights still without a registered aircraft',
      button: 'Register…',
      open: () => window.Unregistered.open('overdue'),
    },
  };

  let current = '';
  let days = 0;
  let ids = new Set();  // the flights of the current value

  const isOverdue = () => current.endsWith(OVERDUE);
  const kindOf = value => KINDS[value.replace(OVERDUE, '')];
  const value = () => current;
  const matches = flight => !current || (!flight.manual_id && ids.has(flight.flight_id));

  // ---- The menu, the chip and the notice

  function choiceHtml([choice, label]) {
    return `<button type="button" class="ext-item" role="menuitemradio" aria-checked="${choice === current}"
      data-missing="${choice}">${esc(label)}</button>`;
  }

  function paintNotice() {
    const {notice, help, button, open} = kindOf(current) || {};
    $('overdueNotice').hidden = !isOverdue();
    if (!isOverdue()) return;
    $('overdueText').textContent = days ? `${notice} after ${days} days.` : `${notice}.`;
    $('overdueHelp').textContent = help || '';
    $('overdueOpen').hidden = !button;
    $('overdueOpen').textContent = button || '';
    $('overdueOpen').onclick = open;
  }

  function paint() {
    const choices = [['', 'All entries'], ...Object.entries(KINDS).map(([kind, {label}]) => [kind, label])];
    $('missingWrap').hidden = !state.me?.is_admin;
    $('missingBtn').hidden = !!current;  // the chip takes its place
    $('missingChip').hidden = !current;
    $('missingChipLabel').textContent = current ? `Missing: ${kindOf(current).label.toLowerCase()} ▾` : '';
    $('missingMenu').innerHTML = choices.map(choiceHtml).join('');
    paintNotice();
  }

  function choose(choice) {
    current = choice;
    closeMenus();
    paint();
    state.startOver();
    LogbookPage.load();
  }

  // ---- Loading

  // Before the list is drawn
  async function load() {
    if (!state.me?.is_admin) current = '';
    const wanted = current;
    if (wanted) {
      const answer = await api('/api/logbook/missing');
      if (wanted !== current) return;
      days = answer.days;
      ids = new Set(answer[isOverdue() ? 'overdue' : 'all'][wanted.replace(OVERDUE, '')]);
    }
    paint();
  }

  function restore(wanted) {
    current = kindOf(wanted) ? wanted : '';
    paint();
  }

  $('overdueOff').onclick = () => choose('');

  return {choose, load, matches, restore, value};
})();
