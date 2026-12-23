// The page tabs.
// Tabs: Overview, then Flights and Log files when the item has any (counts follow the flight filters), then module
// cards. Empty tabs are left out; with only Overview there is no tab row. The tab is kept in the URL (?tab=).
let tab = 'overview';
function tabList() {
  const tabs = [['overview', 'Overview']];
  if (D.flights.length) tabs.push(['flights', 'Flights', shown().length]);
  if (D.logs.length) tabs.push(['logs', 'Log files', shownLogs().length]);
  for (const m of modulePanes) {
    if (!m.el.hidden && m.el.childElementCount) tabs.push([m.key, esc(m.label || m.el.querySelector('h2')?.textContent || m.key)]);
  }
  return [...tabs, ...personTabList()];
}
function renderTabs() {
  if (!D) return;
  const tabs = tabList();
  const cur = tabs.some(t => t[0] === tab) ? tab : 'overview';  // a module tab still loading: Overview until it shows
  window.pageTabs($('pageTabs'), tabs, cur, key => {
    if (key === cur) return;
    tab = key;
    window.viewState.save(true);
    renderTabs();
  });
  showPersonTab(cur);
  const wasOff = document.querySelector('[data-pane="overview"]').classList.contains('off-tab');
  document.querySelectorAll('#page [data-pane]').forEach(el => el.classList.toggle('off-tab', el.dataset.pane !== cur));
  if (cur === 'overview' && wasOff && map) renderMap(shown());  // the map was laid out while hidden
}
