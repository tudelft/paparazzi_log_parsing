// What the Documents page knows (the answers of the server) and sending a change.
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
    editingId: null,  // the document or group whose dialog was opened last; null for a new one
  };

  const isAdmin = () => !!state.me?.is_admin;

  // groupId null: the documents without a group
  const documentsIn = groupId => state.data.documents.filter(item => item.group_id === groupId);

  // One change through the API; body is an object or FormData. False when it is refused: then the error is in
  // errorElement.
  async function send(url, method, body, errorElement) {
    const isForm = body instanceof FormData;
    const response = await fetch(url, {
      method,
      body: isForm ? body : JSON.stringify(body),
      headers: isForm ? {} : {'Content-Type': 'application/json'},
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) errorElement.textContent = answer.error || response.statusText;
    return response.ok;
  }

  // The same, and shows the new list when it worked
  async function sendAndReload(url, method, body, errorElement) {
    if (!await send(url, method, body, errorElement)) return false;
    await DocumentsPage.load();
    return true;
  }

  return Object.assign(state, {documentsIn, isAdmin, send, sendAndReload});
})();
