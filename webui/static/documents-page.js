// The Documents page itself: loads the account and the documents, draws the page and keeps its state in the URL.
// Last of the documents-*.js files.
// From the other documents-*.js files: DocumentsState, $, DocumentsTabs, DocumentsList. From the theme: viewState.
window.DocumentsPage = (() => {
  const state = DocumentsState;

  // ---- Loading

  async function read(url) {
    const response = await fetch(url);
    const answer = await response.json().catch(() => null);
    if (!response.ok) throw new Error(answer?.error || response.statusText || `Could not load (${response.status}).`);
    if (!answer) throw new Error('The answer of the server could not be read.');
    return answer;
  }

  // A list that was loaded before stays
  function showError(text) {
    $('err').textContent = text;
    if (!state.data) $('content').textContent = '';  // no longer "Loading…"
  }

  let latestLoad = 0;

  // Shows its own error: a change that was saved stays saved when the new list cannot be read
  async function load() {
    latestLoad += 1;
    const thisLoad = latestLoad;
    let answer = null;
    let message = '';
    try {
      answer = await read('/api/documents');
    } catch (error) {
      message = error.message;
    }
    if (thisLoad !== latestLoad) return;  // a later load has a newer answer
    if (!answer) {
      const what = state.data ? 'The list below is not up to date' : 'Could not load the documents';
      showError(`${what} (reload the page): ${message}`);
      return;
    }
    $('err').textContent = '';
    state.data = answer;
    DocumentsList.render();
  }

  async function start() {
    try {
      const {user} = await read('/api/me');
      state.me = user;
      $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
    } catch (error) {
      showError(`Could not load your account (reload the page): ${error.message}`);
      return;
    }
    load();
  }

  // ---- The URL

  function restore(params) {
    DocumentsTabs.restore(params);
    DocumentsList.restore(params);
  }

  function save(params) {
    DocumentsTabs.save(params);
    DocumentsList.save(params);
  }

  function redraw() {
    if (state.data) DocumentsList.render();
  }

  // ---- Start

  window.viewState.setup(restore, save, redraw);
  start();

  return {load};
})();
