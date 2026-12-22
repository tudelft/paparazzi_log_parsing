// What the Edit person dialog shows (the person, the tab, the people list) and its requests to the server.
// Shared by the other person-*.js files.
// From person-panel.js: PersonPanel.
window.PersonState = (() => {
  const $ = id => document.getElementById(id);

  const state = {
    options: {},  // what the page gave: the ctx of PersonDialog.open and .attach (person-dialog.js)
    people: {users: []},  // GET /api/admin/people
    me: null,
    personId: null,  // the person shown; null: none
    tab: 'details',
    paints: 0,  // goes up at every repaint, so a late answer for an earlier one is dropped
  };

  const find = id => state.people.users.find(user => user.id === id);
  const shown = () => find(state.personId);
  const nameOf = user => user.display_name || user.username;
  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b));

  function readPage() {
    state.people = state.options.people?.() || state.people;
    state.me = state.options.me?.() || state.me;
  }

  function usePage(options) {
    state.options = options;
    readPage();
  }

  // Another person, or none (null)
  function select(id) {
    state.personId = id;
    state.tab = 'details';
    state.options.select?.(id);
  }

  function tabsOf(user) {
    const hasProfile = state.options.profileOn && !user?.is_external;
    return ['details', ...(hasProfile ? ['profile'] : []), 'qualifications', 'api', 'aliases'];
  }

  // After a change: the page reads its data again, then the open person is shown with it
  async function reload() {
    await state.options.reload?.();
    readPage();
    if ($('personDialog').open || state.options.target) PersonPanel.render();
    await state.options.changed?.();  // the person page: its header and tab labels follow
  }

  // ---- Requests

  const jsonRequest = (method, body) => ({
    method,
    headers: {'Content-Type': 'application/json'},
    body: body ? JSON.stringify(body) : undefined,
  });

  // The answer; throws the server's error
  async function request(url, options) {
    const response = await fetch(url, options);
    if (response.status === 401) {
      location.href = '/login';
      throw new Error('Please sign in again.');
    }
    const data = await response.json().catch(() => {
      throw new Error(`Invalid server response (${response.status}). Reload before retrying.`);
    });
    if (!response.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  // A change: the error goes to errorBox; true when it worked (the caller reloads)
  async function send(method, url, body, errorBox) {
    try {
      await request(url, jsonRequest(method, body));
      errorBox.textContent = '';
      return true;
    } catch (error) {
      errorBox.textContent = error.message;
      return false;
    }
  }

  // {data, error} with the server's error, or this fallback; '' when it worked
  async function answer(url, options, fallback) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));
    return {data, error: response.ok ? '' : data.error || fallback};
  }

  return Object.assign(state, {
    answer, byName, find, jsonRequest, nameOf, reload, request, select, send, shown, tabsOf, usePage,
  });
})();
