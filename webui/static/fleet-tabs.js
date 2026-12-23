// The tabs of the page. Administrators: Unlinked names (when there are any) and Shared names stand next to the fleet.
// From fleet-state.js: FleetState, $. From fleet-page.js: FleetPage. From the theme: pageTabs, tabsHead.
window.FleetTabs = (() => {
  const state = FleetState;
  const KEYS = ['fleet', 'unlinked', 'shared'];

  function tabs() {
    const {drones, unlinked, ambiguous} = state.data;
    const shown = [['fleet', 'Aircraft', drones.length]];
    if (!state.isAdmin()) return shown;
    // Also with HIDE_UNLINKED_AIRCRAFT: administrators link them here
    if (unlinked.length) shown.push(['unlinked', 'Unlinked names', unlinked.length]);
    shown.push(['shared', 'Shared names', (ambiguous || []).length]);
    return shown;
  }

  function choose(key) {
    state.tab = key;
    state.saveUrl(true);
    FleetPage.render();
  }

  function render() {
    const shown = tabs();
    if (!shown.some(([key]) => key === state.tab)) state.tab = 'fleet';
    window.pageTabs($('pageTabs'), shown, state.tab, choose);
    for (const key of KEYS) $(key + 'Card').hidden = key !== state.tab;
    window.tabsHead($('pageTabs'), $(state.tab + 'Card'));
  }

  const restore = key => {
    state.tab = KEYS.includes(key) ? key : 'fleet';
  };

  return {render, restore};
})();
