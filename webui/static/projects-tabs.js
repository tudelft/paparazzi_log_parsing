// The page tabs, kept in the URL with the rest of the view (Back returns to it).
// Categories and Operators are for administrators: others have only Projects, so no tab row (the data stays readable
// for Plan flight and Edit flight).
// From projects-state.js: ProjectsState, $. From the theme: pageTabs, tabsHead, viewState.
window.ProjectsTabs = (() => {
  const state = ProjectsState;

  // Each tab with its first card, which the tab row heads
  const FIRST_CARDS = {
    projects: 'projectsCard',
    authorisations: 'categoriesCard',  // the Categories tab: categories, then authorisations
    operators: 'operatorsCard',
  };

  let current = 'projects';

  // [key, label, count]; no count when it could not be loaded
  function shownTabs() {
    const projects = ['projects', 'Projects', state.projects.filter(project => !project.archived).length];
    if (!state.isAdmin()) return [projects];
    return [
      projects,
      ['authorisations', 'Categories', state.hasAuthorisations ? state.authorisations.length : null],
      ['operators', 'Operators', state.hasOperators ? state.operators.length : null],
    ];
  }

  function choose(key) {
    current = key;
    state.saveUrl(true);
    render();
  }

  function render() {
    if (!state.isAdmin()) current = 'projects';
    window.pageTabs($('pageTabs'), shownTabs(), current, choose);
    $('projectsCard').hidden = current !== 'projects';
    $('categoriesCard').hidden = current !== 'authorisations';
    $('authorisationsCard').hidden = current !== 'authorisations';
    $('operatorsCard').hidden = current !== 'operators';
    window.tabsHead($('pageTabs'), $(FIRST_CARDS[current]));
  }

  // ---- The URL

  function restore(params) {
    const key = params.get('tab');
    current = Object.keys(FIRST_CARDS).includes(key) ? key : 'projects';
  }

  function save(params) {
    window.viewState.set(params, 'tab', current, 'projects');
  }

  return {render, restore, save};
})();
