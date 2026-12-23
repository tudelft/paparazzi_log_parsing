// The cards of modules.
// Modules add cards to a detail page (hook detail.cards(ctx) -> [{key, open(el, ctx)}], ctx = {kind, id, item}; e.g.
// the github module's GitHub card on a project): each gets its own card and tab, filled by open() once. The tab
// shows while the card is not hidden and has content; its label is c.label, else the card's first heading.
const RESERVED_TABS = ['overview', 'flights', 'logs', 'account', 'profile', 'qualifications', 'api', 'aliases'];
const modulePanes = [];
function moduleCards() {
  const ctx = {kind: KIND, id: ITEM_ID, item: D.item};
  const cards = Modules.call('detail.cards', ctx).flat().filter(c => c && /^[a-z][a-z0-9_-]*$/.test(c.key) && !RESERVED_TABS.includes(c.key));
  for (const c of cards) {
    const el = document.createElement('section');
    el.className = 'card off-tab'; el.dataset.module = el.dataset.pane = c.key;
    $('moduleCards').append(el);
    modulePanes.push({key: c.key, label: c.label, el});
    new MutationObserver(() => renderTabs()).observe(el, {attributes: true, attributeFilter: ['hidden'], childList: true});
    try { c.open?.(el, ctx); } catch (e) { console.error('detail.cards', c.key, e); }
  }
}
