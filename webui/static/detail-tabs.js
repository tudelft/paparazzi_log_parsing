// The tabs of the page: Overview, then Flights and Log files when the item has any (their counts follow the flight
// filters), then the tabs of an aircraft, the cards of modules and, for administrators, the tabs of a person. Empty
// tabs are left out; with only Overview there is no tab row. The tab is kept in the URL (?tab=).
// From detail-state.js: DetailState, $. From detail-module-cards.js: DetailModuleCards. From detail-person-tabs.js:
// DetailPersonTabs. From detail-map.js: DetailMap. From aircraft-tabs.js: AircraftTabs. From the theme: pageTabs.
window.DetailTabs = (() => {
  const state = DetailState;

  // As [key, HTML of the label, count]
  function tabList() {
    const tabs = [['overview', 'Overview']];
    if (state.data.flights.length) tabs.push(['flights', 'Flights', state.shownFlights().length]);
    if (state.data.logs.length) tabs.push(['logs', 'Log files', state.shownLogs().length]);
    return [...tabs, ...AircraftTabs.list(), ...DetailModuleCards.tabs(), ...DetailPersonTabs.tabs()];
  }

  const overview = document.querySelector('[data-pane="overview"]');

  function showPane(tab) {
    const wasOverviewHidden = overview.classList.contains('off-tab');
    for (const pane of document.querySelectorAll('#page [data-pane]')) {
      pane.classList.toggle('off-tab', pane.dataset.pane !== tab);
    }
    if (tab === 'overview' && wasOverviewHidden) DetailMap.redraw();
  }

  function draw() {
    if (!state.data) return;
    const tabs = tabList();
    // The tab of a module that is still loading: Overview until it shows
    const current = tabs.some(([key]) => key === state.tab) ? state.tab : 'overview';
    window.pageTabs($('pageTabs'), tabs, current, key => {
      if (key === current) return;
      state.tab = key;
      state.saveUrl(true);
      draw();
    });
    DetailPersonTabs.show(current);
    showPane(current);
  }

  return {draw};
})();
