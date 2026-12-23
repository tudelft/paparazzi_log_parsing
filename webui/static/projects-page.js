// The Projects page itself: loads the account and the lists, draws the page and keeps its state in the URL.
// Last of the projects-*.js files.
// From the other projects-*.js files: what they draw. From the theme: viewState. From edit-dialogs.js: EditDialogs.

(() => {
  const plainFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await plainFetch(...args);
    if (response.status === 401) location.href = '/login';  // the session has expired
    return response;
  };
})();

window.ProjectsPage = (() => {
  const state = ProjectsState;

  const ADMIN_HINT = 'A project is a set of flight logs and members (also used for GitHub teams, courses and '
    + 'operations). Click a row to open the project page. Edit (in the row, or on the project page) changes its name, '
    + 'description, flight defaults and members in one dialog, and Delete… in that dialog deletes it (its logs stay). '
    + '⋯ → Archive project… moves an old project under Archived: it keeps its flights, logs and members but is no '
    + 'longer offered when choosing a project. Manage ▾ → Import CSV sets the members of many projects at once. '
    + 'Categories and Operators are only shown to administrators.';
  const MANAGER_HINT = 'Projects you belong to, with your role. Click a row to open the project page; on a project you '
    + 'manage, Edit (in the row, or on the project page) changes its members and default location (only administrators '
    + 'appoint managers).';
  const MEMBER_HINT = 'Projects you belong to, with your role. Click a row to open the project page with its flights.';

  // ---- Drawing

  function hint() {
    if (state.isAdmin()) return ADMIN_HINT;
    return state.projects.some(project => project.can_manage) ? MANAGER_HINT : MEMBER_HINT;
  }

  function render() {
    ProjectsTabs.render();
    ProjectsCategories.render();
    ProjectsAuthorisations.render();
    ProjectsOperators.render();
    ProjectsCrew.render();
    $('addProjectButton').hidden = !state.isAdmin();
    $('manageWrap').hidden = !state.isAdmin();
    $('hint').textContent = hint();
    ProjectsList.render();  // last: it scrolls back to where the reader was
  }

  // ---- Loading

  async function read(url) {
    const response = await fetch(url);
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || `Could not load (${response.status}).`);
    return answer;
  }

  async function loadProjects() {
    if (!state.isAdmin()) {
      state.projects = await read('/api/projects');
      state.people = [];  // External crew is for administrators
      return;
    }
    const [{projects}, {users}] = await Promise.all([read('/api/admin/projects'), read('/api/admin/people')]);
    state.projects = projects;
    state.people = users;
  }

  async function load() {
    try {
      await loadProjects();
      const {operators, countries = [], qualification_types: types = []} = await read('/api/operators');
      Object.assign(state, {operators, countries, qualificationTypes: types});
      const {authorisations, category_rules: categoryRules = {}} = await read('/api/authorisations');
      Object.assign(state, {authorisations, categoryRules});
      state.showError('');
      render();
    } catch (error) {
      state.showError(`Could not load projects: ${error.message}`);
    }
  }

  // The Edit dialog over the list; focus (optional): the part it starts at
  function editProject(id, focus) {
    EditDialogs.open('project', id, {focus, saved: load, deleted: load});
  }

  async function start() {
    const response = await fetch('/api/me');
    const {user} = await response.json();
    state.me = user;
    $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
    load();
  }

  // ---- The URL

  // Old links: ?open=<id> (the project once opened beside the list) and ?edit_project=<id> (its Edit dialog over the
  // list) open that project's page, where Edit project is
  function followOldLink() {
    const params = new URLSearchParams(location.search);
    const id = window.viewState.integer(params.get('open') || params.get('edit_project'), null);
    if (id) location.replace(`/projects/${id}`);
  }

  function restore(params) {
    ProjectsTabs.restore(params);
    ProjectsList.restore(params);
    ProjectsAuthorisations.restore(params);
  }

  function save(params) {
    ProjectsTabs.save(params);
    ProjectsList.save(params);
    ProjectsAuthorisations.save(params);
  }

  // ---- Start

  ProjectsColumns.onWidthChange(render);
  followOldLink();
  window.viewState.setup(restore, save, render);
  start();

  return {editProject, load};
})();
