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

  // Sends one change; true when the server accepted it. The error goes to errorElement (of a dialog), or to the page.
  async function send(method, url, body, errorElement = $('err')) {
    const response = await sendJson(method, url, body);
    errorElement.textContent = response.ok ? '' : await refusal(response, 'failed');
    return response.ok;
  }

  async function sendAndReload(method, url, body, errorElement) {
    const isAccepted = await send(method, url, body, errorElement);
    if (isAccepted) await FleetPage.load();
    return isAccepted;
  }

  return Object.assign(state, {isAdmin, refusal, saveUrl, send, sendAndReload, sendJson});
})();
