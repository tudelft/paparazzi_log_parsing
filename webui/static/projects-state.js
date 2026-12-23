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
    // What was loaded at least once. Without it the tables that need it stay empty and nothing can be changed there: a
    // dialog without its choices would clear them on Save.
    hasProjects: false,
    hasOperators: false,  // with the countries and qualification types
    hasAuthorisations: false,  // with the category rules
  };

  const isAdmin = () => !!state.me?.is_admin;

  const saveUrl = (isNewStep = false) => window.viewState.save(isNewStep);

  // '' when it works after all
  function showError(text) {
    $('err').textContent = text;
  }

  // A change through the API; the answer when it worked, else null. Its error goes to errorElement, or with errorOf (of
  // the edit dialog) to the field the server names.
  async function send(method, url, body, errorElement, errorOf) {
    const headers = {'Content-Type': 'application/json'};
    try {
      const response = await fetch(url, {method, headers, body: JSON.stringify(body || {})});
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = answer.error || `Request failed (${response.status}).`;
        throw Object.assign(new Error(message), {field: answer.field});
      }
      errorElement.textContent = '';
      return answer;
    } catch (error) {
      const element = errorOf && error.field ? errorOf(error.field) : errorElement;
      element.textContent = error.message;
      return null;
    }
  }

  return Object.assign(state, {isAdmin, saveUrl, send, showError});
})();
