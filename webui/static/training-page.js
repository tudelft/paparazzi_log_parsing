// The Training page: loading, the state in the URL, going from the list to a training and back, and the start.
// Loaded last. From training-state.js: TrainingState, $. From training-list.js: TrainingList.
// From training-detail.js: TrainingDetail. From training-details.js: TrainingDetails.
// From training-questions.js: TrainingQuestions. From the theme: api, viewState.
window.TrainingPage = (() => {
  const state = TrainingState;

  async function load() {
    const found = await api('/api/trainings');
    state.trainings = found.trainings || [];
    state.types = found.types || [];
    TrainingList.render();
  }

  // The list, or the training of the URL
  function show() {
    const isOpen = !!state.trainingId;
    state.showError('');
    $('listCard').hidden = isOpen;
    $('detailCard').hidden = !isOpen;
    if (isOpen) {
      TrainingDetail.load();
      return;
    }
    state.lastResult = null;
    state.quizStep = 0;
    state.isPractice = false;
    TrainingList.render();
  }

  function open(id) {
    state.trainingId = id;
    state.saveUrl(true);
    show();
  }

  // Back to the list; the next training starts with nothing of this one
  function close() {
    TrainingDetails.forget();
    TrainingQuestions.forget();
    state.tab = 'training';
    state.passCount = null;
    state.passUserId = 0;
    open(0);
  }

  // ---- The URL: q, id and, for an open training, qi, tab, question, pass_user, read and extend

  function tabOf(params) {
    if (state.passUserId) return 'passes';
    return ['questions', 'passes'].includes(params.get('tab')) ? params.get('tab') : 'training';
  }

  function readUrl(params) {
    const {integer} = window.viewState;
    state.query = params.get('q') || '';
    state.trainingId = integer(params.get('id'), 0, 1);
    const numberOf = (name, lowest) => (state.trainingId ? integer(params.get(name), 0, lowest) : 0);
    state.quizStep = numberOf('qi', 0);
    state.passUserId = numberOf('pass_user', 1);
    state.questionId = numberOf('question', 1);
    state.readingPageToOpen = numberOf('read', 1);
    state.tab = tabOf(params);
    state.opensExtension = !!state.trainingId && params.get('extend') === '1';
  }

  function writeUrl(params) {
    // Only with an open training, and only when it says something
    const setOfTraining = (name, value) =>
      window.viewState.set(params, name, (state.trainingId && value) || '', '');
    if (!state.opensExtension) params.delete('extend');
    window.viewState.set(params, 'q', state.query);
    setOfTraining('id', state.trainingId);
    setOfTraining('qi', state.quizStep);
    setOfTraining('pass_user', state.passUserId);
    setOfTraining('tab', state.tab === 'training' ? '' : state.tab);
    setOfTraining('question', state.questionId === state.NEW_QUESTION ? '' : state.questionId);
    setOfTraining('read', state.readingPage || state.readingPageToOpen);
  }

  // ---- The start

  async function start() {
    window.viewState.setup(readUrl, writeUrl, show);
    window.addEventListener('beforeunload', event => {
      if (!TrainingDetails.isDirty() && !TrainingQuestions.isDirty()) return;
      event.preventDefault();
      event.returnValue = '';  // older browsers ask only with this
    });
    try {
      const response = await fetch('/api/me');
      const {user} = await response.json();
      state.me = user;
      $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
      for (const id of ['addBtn', 'manageWrap', 'adminListHelp']) $(id).hidden = !user.is_admin;
      $('search').value = state.query;
      await load();
      show();
      if (user.is_admin) TrainingList.loadApprovals();
    } catch (error) {
      state.showError(error.message);
    }
  }

  return {close, load, open, show, start};
})();
TrainingPage.start();
