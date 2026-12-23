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
    optionReverted: () => {},  // set by home-page.js: draws the cards again
  };

  const pageErrors = new Map();  // what could not be done -> its message

  // '' when it works after all
  function showError(source, text) {
    pageErrors.set(source, text);
    $('err').textContent = [...pageErrors.values()].filter(Boolean).join(' · ');
  }

  const sendJson = (method, url, body) => api(url, {
    method,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });

  // ---- The choices of the cards, saved for the account

  let lastSave = Promise.resolve();

  // One after the other, so the server keeps the last choice
  function saveCards(change) {
    const answer = lastSave.then(() => sendJson('PUT', '/api/home/cards', change));
    lastSave = answer.catch(() => {});
    return answer;
  }

  const savedOptions = {};  // what the server has of the options changed here
  const lastChanges = {};  // of each option, to know whether it was changed again meanwhile

  const setOption = (key, value) => {
    state.data.cards = {...state.data.cards, [key]: value};
  };

  // An Only mine choice is saved at once (also those of modules); it goes back when that fails
  async function saveOption(key, value) {
    if (!(key in savedOptions)) savedOptions[key] = state.data.cards[key];
    const change = {key, value};
    lastChanges[key] = change;
    setOption(key, value);
    let errorText = '';
    try {
      await saveCards({[key]: value});
      savedOptions[key] = value;
    } catch (error) {
      errorText = `Could not save your choice: ${error.message}`;
    }
    if (lastChanges[key] !== change) return;
    showError('option', errorText);
    if (!errorText) return;
    setOption(key, savedOptions[key]);
    state.optionReverted();
  }

  // A parameter of the page's URL, so Back returns to the same view; left out without a value
  function saveInUrl(name, value) {
    const params = new URLSearchParams(location.search);
    if (value) params.set(name, value);
    else params.delete(name);
    history.replaceState(history.state, '', location.pathname + (params.size ? '?' + params : ''));
  }

  // Trainings and documents are asked for once (theme-early-requests.js starts the trainings next to /api/home) and
  // shared by the cards. null when that fails: the page says so, and the next one to need them asks again.
  function askedOnce(url, name) {
    let answer = null;

    async function ask() {
      try {
        const data = await api(url);
        showError(name, '');
        return data;
      } catch (error) {
        answer = null;
        showError(name, `Could not load the ${name} (reload to try again): ${error.message}`);
        return null;
      }
    }

    return () => {
      answer = answer || ask();
      return answer;
    };
  }

  const trainings = askedOnce('/api/trainings', 'trainings');
  const documents = askedOnce('/api/documents', 'documents');

  return Object.assign(state, {documents, saveCards, saveInUrl, saveOption, sendJson, showError, trainings});
})();
