// What the Logs page knows (the account, the page and the filters, what is opened) and small helpers.
// Shared by the other logs-*.js files.
// From theme-view-state.js: viewState.

// Also for the handlers in the page's HTML
window.$ = id => document.getElementById(id);

window.LogsState = (() => {
  const state = {
    me: null,  // the account, from /api/me
    projects: [],
    startFailure: '',  // why the account or the projects are missing; stands above the list

    // In the page's URL or its history entry, see logs-page.js
    page: 0,  // from 0; from 1 in the URL
    pageSize: 20,
    onlyLog: null,  // the id of the only log to show, from /logs#log<id>
    openLogs: new Set(),  // ids of the opened logs
  };

  const isAdmin = () => !!state.me?.is_admin;

  const saveUrl = isNewStep => window.viewState.save(isNewStep);

  // The first page, after a filter changed
  function startOver() {
    state.page = 0;
    saveUrl(true);
  }

  // Shows every log again, not the one of a link
  function forgetOnlyLog() {
    state.onlyLog = null;
    history.replaceState(history.state, '', location.pathname + location.search);  // without #log<id>
  }

  const sendJson = (method, url, body) => fetch(url, {
    method,
    headers: {'Content-Type': 'application/json'},
    body: body && JSON.stringify(body),
  });

  // Why the server refused a request
  async function refusal(response, fallback) {
    const answer = await response.json().catch(() => ({}));
    return answer.error || fallback;
  }

  return Object.assign(state, {forgetOnlyLog, isAdmin, refusal, saveUrl, sendJson, startOver});
})();
