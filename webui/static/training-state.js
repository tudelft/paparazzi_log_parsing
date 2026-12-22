// What the Training page knows (the account, the trainings, the open training and what is shown of it) and small
// helpers. Shared by the other training-*.js files.
// From the theme: api, esc, typeOptions.

// Also for the handlers in the page's HTML
window.$ = id => document.getElementById(id);

window.TrainingState = (() => {
  const state = {
    me: null,  // the account, from /api/me
    trainings: [],  // GET /api/trainings
    types: [],  // qualification types a training can grant (administrators)
    people: [],  // GET /api/people, loaded when first needed (administrators)
    training: null,  // the open training, GET /api/trainings/<id>
    lastResult: null,  // the answer to the last test sent in; null: none in this view
    isPractice: false,  // answering the questions again after a pass
    passCount: null,  // for the Passes tab; null: not known yet

    // In the page's URL, see training-page.js
    query: '',
    trainingId: 0,  // 0: the list
    quizStep: 0,
    passUserId: 0,  // whose pass the Passes tab points out; 0: nobody's
    tab: 'training',  // training, questions or passes
    questionId: 0,  // the question in the editor; NEW_QUESTION: one that is not saved yet
    readingPage: 0,  // the open page of the reading material, from 1; 0: none
    readingPageToOpen: 0,  // asked for in the URL, until the training is loaded
    opensExtension: false,  // the same for Request extension…: the end date reminder links here with extend=1
  };
  const NEW_QUESTION = -1;

  const isAdmin = () => !!state.me?.is_admin;
  const saveUrl = isNewStep => window.viewState.save(isNewStep);
  // "1 attempt", "3 attempts"
  const counted = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;

  // The error above the page
  function showError(text) {
    $('err').textContent = text;
  }

  const jsonRequest = (method, body) => ({
    method,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });

  async function loadPeople() {
    if (state.people.length) return;
    state.people = await api('/api/people').catch(() => []);
  }

  function fillTypes(select, currentId) {
    const optionHtml = type =>
      `<option value="${type.id}"${type.id === currentId ? ' selected' : ''}>${esc(type.name)}</option>`;
    select.innerHTML = '<option value="">None</option>' + window.typeOptions(state.types, optionHtml);
  }

  return Object.assign(state, {
    NEW_QUESTION, counted, fillTypes, isAdmin, jsonRequest, loadPeople, saveUrl, showError,
  });
})();
