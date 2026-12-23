// What the Aircraft page knows (the account, the answer of /api/drones, and what is shown) and small helpers.
// Shared by the other fleet-*.js files; those of the page of one aircraft are aircraft-*.js.
// From fleet-page.js, once the page runs: FleetPage. From theme-view-state.js: viewState.

// Also for the handlers in the page's HTML
window.$ = id => document.getElementById(id);

window.FleetState = (() => {
  const state = {
    me: null,  // the account, from /api/me
    data: {drones: [], unlinked: [], projects: []},  // from /api/drones; administrators get more

    // In the page's URL, see fleet-page.js
    tab: 'fleet',  // or 'unlinked', 'shared'
    page: 0,  // from 0; from 1 in the URL
    unlinkedPage: 0,  // of Unlinked names, also from 0
    pageSize: 20,
    sortKey: 'serial',  // see fleet-columns.js
    isDescending: true,
    openSharedName: '',  // the shared name whose boards are shown below its row
  };

  const isAdmin = () => !!state.me?.is_admin;

  const saveUrl = isNewStep => window.viewState.save(isNewStep);

  const sendJson = (method, url, body) => fetch(url, {
    method,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body || {}),
  });

  // Why the server refused a request
  async function refusal(response, fallback) {
    const answer = await response.json().catch(() => ({}));
    return answer.error || fallback;
  }

  const pageErrors = new Map();  // what went wrong on the page itself ('account', 'list', 'action'): its text

  // '' when it works after all
  function showError(source, text) {
    pageErrors.set(source, text);
    $('err').textContent = [...pageErrors.values()].filter(Boolean).join(' · ');
  }

  // Why the server did not make a change; '' when it did
  async function errorOf(method, url, body, fallback) {
    try {
      const response = await sendJson(method, url, body);
      return response.ok ? '' : await refusal(response, fallback);
    } catch (error) {
      return `Could not reach the server: ${error.message}`;
    }
  }

  // Sends one change; true when the server accepted it. The error goes to errorElement (of a dialog), or to the page.
  async function send(method, url, body, errorElement, fallback = 'failed') {
    const error = await errorOf(method, url, body, fallback);
    if (errorElement) errorElement.textContent = error;
    else showError('action', error);
    return !error;
  }

  // Sends the change of a dialog's form; a second click or Enter meanwhile does nothing
  async function sendForm(form, ...change) {
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    try {
      return await send(...change);
    } finally {
      button.disabled = false;
    }
  }

  async function sendAndReload(method, url, body, errorElement) {
    const isAccepted = await send(method, url, body, errorElement);
    if (isAccepted) await FleetPage.load();
    return isAccepted;
  }

  return Object.assign(state, {isAdmin, saveUrl, send, sendAndReload, sendForm, showError});
})();
