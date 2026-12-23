// What the Home page knows (the account and the answers of the server) and how it saves a choice.
// Shared by the other home-*.js files. From the theme: api.

// Also for the handlers in the page's HTML
window.$ = id => document.getElementById(id);

window.HomeState = (() => {
  // Asked for at once, next to /api/me (not after it)
  const homeAnswer = api('/api/home');
  homeAnswer.catch(() => {});  // home-page.js shows the error

  const state = {
    me: null,  // the account, from /api/me
    flags: {},  // the whole answer of /api/me: also which features are on
    data: null,  // from /api/home
    place: null,  // id of the place of the weather card
    homeAnswer,
  };

  const showError = error => {
    $('err').textContent = error.message;
  };

  const sendJson = (method, url, body) => api(url, {
    method,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });

  // An Only mine choice is saved for the account at once
  async function saveOption(key, value) {
    state.data.cards = {...state.data.cards, [key]: value};
    try {
      const answer = await sendJson('PUT', '/api/home/cards', {[key]: value});
      state.data.cards = answer.cards;
    } catch (error) {
      showError(error);
    }
  }

  // A parameter of the page's URL, so Back returns to the same view; left out without a value
  function saveInUrl(name, value) {
    const params = new URLSearchParams(location.search);
    if (value) params.set(name, value);
    else params.delete(name);
    history.replaceState(history.state, '', location.pathname + (params.size ? '?' + params : ''));
  }

  // Trainings and documents are asked for once (theme-early-requests.js starts the trainings next to /api/home) and
  // shared by the cards
  let trainingsAnswer = null;
  let documentsAnswer = null;

  function trainings() {
    trainingsAnswer = trainingsAnswer || api('/api/trainings');
    return trainingsAnswer;
  }

  function documents() {
    documentsAnswer = documentsAnswer || api('/api/documents');
    return documentsAnswer;
  }

  return Object.assign(state, {documents, saveInUrl, saveOption, sendJson, showError, trainings});
})();
