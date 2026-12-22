// What the People page knows (the account, the people, the qualification types, the approval queue, the person whose
// dialog is open), its requests to the server and the page's URL. Shared by the other people-*.js files.

// Also for the handlers in the page's HTML
window.$ = id => document.getElementById(id);

window.PeopleState = (() => {
  const state = {
    me: null,  // the account, from /api/me
    mailOn: false,
    profileOn: false,  // profiles (LOGDB_PERSON_PROFILE)
    people: {users: [], unlinked: []},  // GET /api/admin/people, or for others GET /api/people-directory
    profiles: [],  // GET /api/profiles: the profiles this viewer may see
    roleOrder: [],  // role names in the order of Profile options
    types: [],  // qualification types
    pending: [],  // the approval queue: what waits for an administrator
    personId: null,  // the person in the Edit person dialog; null: none
    personTab: 'details',
  };

  const isAdmin = () => !!state.me?.is_admin;
  const nameOf = user => user.display_name || user.username;
  // "1 person", "3 people"
  const counted = (count, one, many = one + 's') => `${count} ${count === 1 ? one : many}`;

  // ---- The errors above the page: one per source, on screen until that source clears its own (an empty text)

  const errors = new Map();

  function showError(source, text) {
    if (text) errors.set(source, text);
    else errors.delete(source);
    $('err').textContent = [...errors.values()].join(' · ');
  }

  // ---- Requests

  // Signed out in the meantime: every request of the page leads to the login page
  const realFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await realFetch(...args);
    if (response.status === 401) location.href = '/login';
    return response;
  };

  const jsonRequest = (method, body) => ({
    method,
    headers: {'Content-Type': 'application/json'},
    body: body ? JSON.stringify(body) : undefined,
  });

  // The answer; throws the server's error
  async function request(url, options) {
    const response = await fetch(url, options);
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

  // ---- The page's URL: what is shown is kept in it, so Back returns to the same view

  const urlParam = name => new URLSearchParams(location.search).get(name) || '';

  // The page's URL with these parameters; an empty value removes one
  function urlWith(params) {
    const url = new URL(location.href);
    for (const [name, value] of Object.entries(params)) {
      if (value) url.searchParams.set(name, value);
      else url.searchParams.delete(name);
    }
    return url;
  }

  const pushUrl = url => history.pushState(history.state, '', url);

  // isNewStep: Back returns to the view before it
  function saveInUrl(params, isNewStep) {
    const url = urlWith(params);
    if (url.href === location.href) return;
    if (isNewStep) pushUrl(url);
    else history.replaceState(history.state, '', url);
  }

  // ---- Files

  function downloadCsv(text, name) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], {type: 'text/csv'}));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  return Object.assign(state, {
    counted, downloadCsv, isAdmin, jsonRequest, nameOf, pushUrl, request, saveInUrl, send, showError,
    urlParam, urlWith,
  });
})();
