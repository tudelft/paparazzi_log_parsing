// The cards of the Home page that people can choose and order (data.cards from /api/home; saved with
// PUT /api/home/cards, see home-customize.js): their names, the cards of modules, and their places in the grid.
// From home-state.js: HomeState, $. From home-format.js: HomeFormat. From the theme: esc, Modules.
window.HomeCards = (() => {
  const state = HomeState;
  const grid = document.querySelector('.grid');

  const LABELS = {
    flying: 'Flying (yours or all, Only mine)',
    weather: 'Today (weather)',
    recent: 'Recent flights',
    media: 'Latest media',
    projects: 'Your projects',
    qualifications: 'Your qualifications',
    training: 'Training',
    aircraft: 'Your aircraft',
    documents: 'Documents (recently updated)',
  };
  // When a card has something to show
  const NOTES = {
    weather: 'with outdoor places',
    media: 'when there is media',
    training: 'with trainings on',
  };
  // Left out while the user's logbook is empty (data.logbook false), whatever Customize says
  const FLIGHT_CARDS = ['flying', 'recent', 'media'];

  // ---- Cards of modules (page hook home.cards): {key, label, note, html (the <section data-card=key>),
  // paint(data, page)}, as the server's home_cards hook; the server's order places them

  const moduleCards = Modules.call('home.cards').flat().filter(card => card && card.key && !LABELS[card.key]);

  for (const {key, label, note, html} of moduleCards) {
    LABELS[key] = label;
    if (note) NOTES[key] = note;
    grid.insertAdjacentHTML('beforeend', html);
  }

  function paintModuleCards() {
    const helpers = {saveOption: state.saveOption, dateBox: HomeFormat.dateBox, esc, layout};
    for (const card of moduleCards) card.paint?.(state.data, helpers);
  }

  // ---- The user's choice

  // Before /api/home has answered: as HOME_CARDS_OFF in overview.py; the others are added with Customize
  const DEFAULT_CHOICE = {order: Object.keys(LABELS), off: ['qualifications', 'training', 'aircraft', 'documents']};

  const choice = () => state.data?.cards || DEFAULT_CHOICE;
  const isOn = key => !choice().off.includes(key);
  const isWaitingForFlights = key => state.data?.logbook === false && FLIGHT_CARDS.includes(key);

  const labelOf = key => LABELS[key];
  const noteOf = key => (isWaitingForFlights(key) ? 'once your projects have flights' : NOTES[key]);

  // ---- The grid: the shown cards in the user's order, packed into rows that each fill the full width

  const COLUMNS = 12;

  // Small cards a third, wide ones half; on a tablet small half, wide whole (on a phone the style sheet decides)
  function columnsOf(card) {
    const isNarrow = matchMedia('(max-width: 1100px)').matches;
    if (card.dataset.size === 'wide') return isNarrow ? 12 : 6;
    return isNarrow ? 6 : 4;
  }

  function rowsOf(cards) {
    const rows = [];
    let columnsLeft = 0;
    for (const card of cards) {
      const columns = columnsOf(card);
      if (columns > columnsLeft) {
        rows.push([]);
        columnsLeft = COLUMNS;
      }
      rows.at(-1).push({card, columns});
      columnsLeft -= columns;
    }
    return rows;
  }

  // The last card gets what rounding leaves
  function stretch(row) {
    const total = row.reduce((sum, {columns}) => sum + columns, 0);
    let columnsLeft = COLUMNS;
    row.forEach(({card, columns}, index) => {
      const isLast = index === row.length - 1;
      const span = isLast ? columnsLeft : Math.round(columns * COLUMNS / total);
      card.style.setProperty('--span', span);
      columnsLeft -= span;
    });
  }

  function layout() {
    const shown = [];
    for (const key of choice().order) {
      const card = document.querySelector(`[data-card="${key}"]`);
      if (!card) continue;
      const isOff = !isOn(key) || isWaitingForFlights(key);
      grid.append(card);
      card.classList.toggle('off', isOff);
      if (!card.hidden && !isOff) shown.push(card);
    }
    rowsOf(shown).forEach(stretch);
  }

  addEventListener('resize', () => layout());
  layout();  // the loading cards in place at once

  return {choice, isOn, labelOf, layout, noteOf, paintModuleCards};
})();
