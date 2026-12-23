// ---- The customizable cards: order and on/off per user (data.cards from /api/home, PUT /api/home/cards) ----
const CARD_LABELS = {flying: 'Flying (yours or all, Only mine)', weather: 'Today (weather)', recent: 'Recent flights',
  media: 'Latest media', projects: 'Your projects', qualifications: 'Your qualifications', training: 'Training', aircraft: 'Your aircraft',
  documents: 'Documents (recently updated)'};
const CARD_NOTES = {weather: 'with outdoor places', media: 'when there is media', training: 'with trainings on'};
// The flight cards, left out while the user's logbook is empty (data.logbook false), whatever Customize says
const FLIGHT_CARDS = ['flying', 'recent', 'media'];
const noLogbook = () => data && data.logbook === false;
// Cards of modules (page hook home.cards): {key, label, note, html (the <section data-card=key>), paint(data, page)},
// as the server's home_cards hook; the server's order places them.
const MODULE_CARDS = Modules.call('home.cards').flat().filter(c => c && c.key && !CARD_LABELS[c.key]);
for (const c of MODULE_CARDS) {
  CARD_LABELS[c.key] = c.label;
  if (c.note) CARD_NOTES[c.key] = c.note;
  document.querySelector('.grid').insertAdjacentHTML('beforeend', c.html);
}
const paintModuleCards = () => MODULE_CARDS.forEach(c => c.paint && c.paint(data, {saveOption, dateBox, esc, layout}));
// by default the original cards and Your projects; the others are added with Customize (as HOME_CARDS_OFF in overview.py)
const DEFAULT_CARDS = {order: Object.keys(CARD_LABELS), off: ['qualifications', 'training', 'aircraft', 'documents']};
// Packs the shown cards into rows of 12 columns in the user's order (small cards a third, wide ones half; on a
// tablet small half, wide whole) and stretches each row to the full width.
function layout() {
  const cards = data?.cards || DEFAULT_CARDS, grid = document.querySelector('.grid');
  const narrow = matchMedia('(max-width: 1100px)').matches;
  const shown = [];
  for (const key of cards.order) {
    const el = document.querySelector(`[data-card="${key}"]`);
    if (!el) continue;
    grid.append(el);
    const off = cards.off.includes(key) || noLogbook() && FLIGHT_CARDS.includes(key);
    el.classList.toggle('off', off);
    if (!el.hidden && !off) shown.push(el);
  }
  let row = [], used = 0;
  const flush = () => {
    const total = row.reduce((sum, [, w]) => sum + w, 0);
    let left = 12;
    row.forEach(([el, w], i) => { const span = i === row.length - 1 ? left : Math.round(w * 12 / total); el.style.setProperty('--span', span); left -= span; });
    row = []; used = 0;
  };
  for (const el of shown) {
    const w = el.dataset.size === 'wide' ? (narrow ? 12 : 6) : (narrow ? 6 : 4);
    if (used + w > 12) flush();
    row.push([el, w]); used += w;
  }
  if (row.length) flush();
}
addEventListener('resize', () => layout());
layout();  // the loading cards in place at once
