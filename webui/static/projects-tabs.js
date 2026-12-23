// The page tabs.
// ---- page tabs, kept in the URL with the rest of the view (Back returns to it) ----
// Categories and Operators are for administrators: others have only Projects, so no tab row (the data stays readable
// for Plan flight and Edit flight).
let tab = 'projects';
function paintTabs() {
  if (!isAdmin()) tab = 'projects';
  window.pageTabs($('pageTabs'), [['projects', 'Projects', projects.filter(p => !p.archived).length], ...isAdmin() ? [['authorisations', 'Categories', authorisations.length],
    ['operators', 'Operators', operators.length]] : []], tab, key => { tab = key; window.viewState.save(true); paintTabs(); });
  for (const t of ['projects', 'authorisations', 'operators']) $(t + 'Card').hidden = t !== tab;
  window.tabsHead($('pageTabs'), $(tab === 'authorisations' ? 'categoriesCard' : tab + 'Card'));
  $('categoriesCard').hidden = tab !== 'authorisations';
}
