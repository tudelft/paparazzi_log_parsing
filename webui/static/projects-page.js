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
    // Before the first answer: the tab and page of the URL would be lost
    if (!state.hasProjects) return;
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
    const answer = await response.json().catch(() => null);
    if (!response.ok) throw new Error(answer?.error || `Could not load (${response.status}).`);
    if (!answer) throw new Error('The answer of the server could not be read.');
    return answer;
  }

  let latestLoad = 0;

  // Reads all lists at once and draws them. Without the projects nothing is drawn; without another list its tables say
  // so, or keep what was loaded before.
  async function load() {
    latestLoad += 1;
    const thisLoad = latestLoad;
    const isAdmin = state.isAdmin();
    const [projects, people, operators, authorisations] = await Promise.allSettled([
      read(isAdmin ? '/api/admin/projects' : '/api/projects'),
      isAdmin ? read('/api/admin/people') : {users: []},  // for the external crew, only shown to administrators
      read('/api/operators'),
      read('/api/authorisations'),
    ]);
    if (thisLoad !== latestLoad) return;  // a later load has newer answers
    if (!projects.value) {
      state.showError(`Could not load projects: ${projects.reason.message}`);
      return;
    }
    state.projects = isAdmin ? projects.value.projects : projects.value;
    state.hasProjects = true;
    if (people.value) state.people = people.value.users;
    if (operators.value) takeOperators(operators.value);
    if (authorisations.value) takeAuthorisations(authorisations.value);
    showFailures({people, operators, authorisations});
    render();
  }

  function takeOperators({operators, countries = [], qualification_types: types = []}) {
    Object.assign(state, {operators, countries, qualificationTypes: types, hasOperators: true});
  }

  function takeAuthorisations({authorisations, category_rules: categoryRules = {}}) {
    Object.assign(state, {authorisations, categoryRules, hasAuthorisations: true});
  }

  function showFailures(results) {
    const failures = Object.entries(results)
      .filter(([, result]) => result.status === 'rejected')
      .map(([what, result]) => `Could not load the ${what}: ${result.reason.message}`);
    state.showError(failures.join(' · '));
  }

  // The Edit dialog over the list; focus (optional): the part it starts at
  function editProject(id, focus) {
    EditDialogs.open('project', id, {focus, saved: load, deleted: load});
  }

  async function start() {
    try {
      const {user} = await read('/api/me');
      state.me = user;
      $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
    } catch (error) {
      state.showError(`Could not load your account (reload the page): ${error.message}`);
      return;
    }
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
