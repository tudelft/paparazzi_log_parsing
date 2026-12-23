// What the Documents page knows (the answers of the server), sending a change and the dialogs that save one.
// Shared by the other documents-*.js files.
// From documents-page.js, once the page runs: DocumentsPage.

// Also for the handlers in the page's HTML
window.$ = id => document.getElementById(id);

window.DocumentsState = (() => {
  const state = {
    me: null,  // who is signed in, once known
    // The answer of /api/documents: intro, groups, documents and qualifications; for administrators also types, roles
    // and profiles (whether person profiles are on)
    data: null,
  };

  const isAdmin = () => !!state.me?.is_admin;

  // groupId null: the documents without a group
  const documentsIn = groupId => state.data.documents.filter(item => item.group_id === groupId);

  // One change through the API; body is an object or FormData. The error as text, '' when it worked.
  async function send(url, method, body) {
    const isForm = body instanceof FormData;
    try {
      const response = await fetch(url, {
        method,
        body: isForm ? body : JSON.stringify(body),
        headers: isForm ? {} : {'Content-Type': 'application/json'},
      });
      const answer = await response.json().catch(() => ({}));
      return response.ok ? '' : answer.error || response.statusText || `Request failed (${response.status}).`;
    } catch (error) {
      return `No answer from the server: ${error.message}`;
    }
  }

  // The same, and shows the new list when it worked
  async function sendAndReload(url, method, body) {
    const error = await send(url, method, body);
    if (!error) await DocumentsPage.load();
    return error;
  }

  // Opens a dialog with a form. save() returns the error as text, or '' when all went well: then the dialog closes.
  // Saves once at a time. The dialog may be closed and opened again, for another item, while it saves: then it is left
  // alone.
  function openDialog(dialog, save) {
    const form = dialog.querySelector('form');
    const errorElement = dialog.querySelector('.dialog-error');
    const saveButton = dialog.querySelector('[type=submit]');

    async function submit(event) {
      event.preventDefault();
      saveButton.disabled = true;
      const error = await save();
      if (form.onsubmit !== submit) return;
      saveButton.disabled = false;
      errorElement.textContent = error;
      if (!error) dialog.close();
    }

    form.onsubmit = submit;
    saveButton.disabled = false;
    errorElement.textContent = '';
    dialog.showModal();
  }

  return Object.assign(state, {documentsIn, isAdmin, openDialog, send, sendAndReload});
})();
