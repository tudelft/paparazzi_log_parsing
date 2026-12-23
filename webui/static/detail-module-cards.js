// The cards that modules add to the page of an item, each on its own tab: page hook detail.cards(ctx) =>
// [{key, label?, open(element, ctx)}] with ctx = {kind, id, item}, for example the github module's card on a project.
// open() fills the card, once. Its tab shows while the card is not hidden and has content; the tab's label is the
// card's `label`, else its first heading.
// From detail-state.js: DetailState, $. From detail-tabs.js (later): DetailTabs. From aircraft-tabs.js: AircraftTabs.
// From the theme: esc, Modules.
window.DetailModuleCards = (() => {
  const state = DetailState;
  const RESERVED_TABS = ['overview', 'flights', 'logs', 'account', 'profile', 'qualifications', 'api', 'aliases',
    ...AircraftTabs.keys];
  const cards = [];  // {key, label, element}

  const isValid = card => card && /^[a-z][a-z0-9_-]*$/.test(card.key) && !RESERVED_TABS.includes(card.key);

  function addCard(card, context) {
    const element = document.createElement('section');
    element.className = 'card off-tab';
    element.dataset.module = card.key;
    element.dataset.pane = card.key;
    $('moduleCards').append(element);
    cards.push({key: card.key, label: card.label, element});
    new MutationObserver(() => DetailTabs.draw())
      .observe(element, {attributes: true, attributeFilter: ['hidden'], childList: true});
    try {
      card.open?.(element, context);
    } catch (error) {
      console.error('detail.cards', card.key, error);
    }
  }

  function add() {
    const context = {kind: state.kind, id: state.itemId, item: state.data.item};
    const added = Modules.call('detail.cards', context).flat().filter(isValid);
    for (const card of added) addCard(card, context);
  }

  const labelOf = card => card.label || card.element.querySelector('h2')?.textContent || card.key;

  // As [key, HTML of the label]
  const tabs = () => cards
    .filter(card => !card.element.hidden && card.element.childElementCount)
    .map(card => [card.key, esc(labelOf(card))]);

  return {add, tabs};
})();
