// The Documents page itself: loads the account and the documents, draws the page and keeps its state in the URL.
// Last of the documents-*.js files.
// From the other documents-*.js files: DocumentsState, $, DocumentsTabs, DocumentsList. From the theme: viewState.
window.DocumentsPage = (() => {
  const state = DocumentsState;

  // ---- Loading

  async function load() {
    const response = await fetch('/api/documents');
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || response.statusText);
    state.data = answer;
    DocumentsList.render();
  }

  async function start() {
    try {
      const response = await fetch('/api/me');
      const answer = await response.json();
      state.me = answer.user;
      $('who').textContent = state.me.display_name + (state.me.is_admin ? ' (admin)' : '');
      await load();
    } catch (error) {
      $('err').textContent = error.message;
    }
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
