// What the Projects page knows (the answers of the server) and small helpers.
// Shared by the other projects-*.js files; the page of one project is in detail-*.js.
// From theme-view-state.js: viewState.

// Also for the handlers in the page's HTML
window.$ = id => document.getElementById(id);

window.ProjectsState = (() => {
  const state = {
    me: null,  // who is signed in, once known
    projects: [],  // administrators: all; others: their own
    people: [],  // for the external crew; stays empty for others than administrators
    operators: [],
    countries: [],  // [code, name], for the operators
    qualificationTypes: [],
    authorisations: [],
    categoryRules: {},  // category: the qualification types that may choose it
  };

  const isAdmin = () => !!state.me?.is_admin;

  const saveUrl = (isNewStep = false) => window.viewState.save(isNewStep);

  // '' when it works after all
  function showError(text) {
    $('err').textContent = text;
  }

  // A change through the API; true when it worked. Its error goes to errorElement.
  async function send(method, url, body, errorElement) {
    const headers = {'Content-Type': 'application/json'};
    try {
      const response = await fetch(url, {method, headers, body: JSON.stringify(body || {})});
      if (!response.ok) {
        const answer = await response.json().catch(() => ({}));
        throw new Error(answer.error || `Request failed (${response.status}).`);
      }
      errorElement.textContent = '';
      return true;
    } catch (error) {
      errorElement.textContent = error.message;
      return false;
    }
  }

  return Object.assign(state, {isAdmin, saveUrl, send, showError});
})();
