// The page tabs: All, General (documents without a group), one per group and My qualifications; kept in the URL.
// Empty ones only for administrators.
// From documents-state.js: DocumentsState, $. From documents-list.js, once the page runs: DocumentsList. From the
// theme: esc, pageTabs, viewState.
window.DocumentsTabs = (() => {
  const state = DocumentsState;

  let current = 'all';  // 'all', 'general', 'mine' or the id of a group, as text

  // [key, label, count]
  function shownTabs() {
    const {groups, qualifications} = state.data;
    const generalCount = state.documentsIn(null).length;
    const tabs = [['all', 'All', null]];
    if (generalCount || (state.isAdmin() && groups.length)) tabs.push(['general', 'General', generalCount]);
    for (const group of groups) {
      const count = state.documentsIn(group.id).length;
      if (count || state.isAdmin()) tabs.push([String(group.id), esc(group.name), count]);
    }
    tabs.push(['mine', 'My qualifications', qualifications.length]);
    return tabs;
  }

  function choose(key) {
    current = key;
    window.viewState.save(true);
    DocumentsList.render();
  }

  // A tab that is not there (any more): All, also in the URL
  function render() {
    const tabs = shownTabs();
    if (!tabs.some(([key]) => key === current)) {
      current = 'all';
      window.viewState.save();
    }
    window.pageTabs($('tabs'), tabs, current, choose);
  }

  // ---- The URL

  function restore(params) {
    current = params.get('tab') || 'all';
  }

  function save(params) {
    window.viewState.set(params, 'tab', current === 'all' ? '' : current, '');
  }

  return {current: () => current, render, restore, save};
})();
