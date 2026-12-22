// One training. Everyone sees the Training tab: the reading material, the test or the result. Administrators also get
// the tabs Questions and Passes (training-editor.js), Edit training (training-details.js) and ⋯.
// From training-state.js: TrainingState, $. From training-confirm.js: TrainingConfirm.
// From training-menu.js: TrainingMenu. From training-page.js: TrainingPage. From the theme: api, esc.
// Also from the other training-*.js files: TrainingDetails, TrainingEditor, TrainingExtension, TrainingPasses,
// TrainingQuestions, TrainingQuiz, TrainingQuizForm, TrainingReading, TrainingResult.
window.TrainingDetail = (() => {
  const state = TrainingState;
  let loadedId = 0;  // whose number of passes and extension note are kept

  async function load() {
    try {
      const practice = state.isPractice ? '?practice=1' : '';
      state.training = await api(`/api/trainings/${state.trainingId}${practice}`);
      if (loadedId !== state.trainingId) {
        loadedId = state.trainingId;
        state.passCount = null;
        TrainingExtension.setNote('');
      }
      paint();
      TrainingReading.openFromUrl();
      TrainingExtension.openFromUrl();
    } catch (error) {
      state.showError(error.message);
    }
  }

  // ---- The toolbar

  const HELP_HTML = `<p>If the training has reading material, read it and confirm that you have read and understood it;
    the test opens after that. Answer one question at a time, then submit. Retry until you pass; failed answers are not
    stored. A pass may grant the qualification immediately or wait for admin approval, depending on the training. Some
    trainings end with a question, for example whether you already have access to a room; answering No sends an access
    request on your behalf when the pass is granted. When that qualification expires, a queued pass is rejected, or an
    administrator resets your pass, you can take it again. When a training offers it, <strong>Request
    extension…</strong> asks for access until a later expected end date: depending on the training it is sent at once,
    after an administrator approves it, or after you pass the test again; it also changes the end date in your
    profile.</p>`;
  const ADMIN_HELP_HTML = `<p><strong>Training</strong> is the training as you take it yourself. <strong>Edit
    training</strong> changes its name, reading material and pass rules (and the access mail) in one dialog.
    <strong>Questions</strong>: pick a question on the left to edit it on the right, and save it there; drag a handle
    (or focus it and use the arrow keys) to reorder, which is saved at once. <strong>Passes</strong>: everyone who
    passed; Reset lets a person take it again. ⋯ exports or deletes the training.</p>`;

  function adminActionsHtml({id}) {
    return `<button type="button" class="sec" onclick="TrainingDetails.open()">Edit training</button>
      <span class="menu-wrap"><button type="button" class="sec" id="moreBtn" aria-haspopup="menu" aria-expanded="false"
          aria-label="More actions" title="Rare actions">⋯</button>
        <div class="menu-pop" id="moreMenu" role="menu" hidden>
          <a class="ext-item" role="menuitem" href="/api/admin/trainings/${id}/export">Export (JSON or ZIP)</a>
          <button type="button" class="ext-item danger-item" role="menuitem"
            onclick="TrainingDetail.remove(${id})">Delete training…</button>
        </div></span>`;
  }

  function toolbarHtml(training) {
    const isAdmin = state.isAdmin();
    return `<div class="toolbar">
      <button type="button" class="sec" onclick="TrainingDetail.goBack()">Back</button>
      ${isAdmin ? `<h2 title="${esc(training.name)}">${esc(training.name)}</h2>` : ''}<span style="flex:1"></span>
      ${isAdmin ? adminActionsHtml(training) : ''}
      <details><summary>Help</summary>${isAdmin ? ADMIN_HELP_HTML : HELP_HTML}</details></div>
      ${isAdmin ? '<div class="page-tabs" id="editTabs" aria-label="Training sections"></div>' : ''}`;
  }

  // ---- What is below it: the editor (Questions, Passes), the reading material to confirm, the test or the result

  // Administrators get the test in test_questions: their questions are the editor's list, with the answers
  function questionsToTake({test_questions: testQuestions, questions}) {
    return (state.isAdmin() ? testQuestions : questions) || [];
  }

  function viewOf(training) {
    if (state.tab !== 'training') return 'editor';
    const hasPassed = training.passed_at || training.awaiting_approval;
    const isOpen = training.practice || training.extension_retake || !hasPassed;
    if (!isOpen || !questionsToTake(training).length) return 'result';
    return !training.practice && training.must_read ? 'reading' : 'quiz';
  }

  function readFirstHtml(training) {
    return `<div class="quiz-shell"><div class="quiz-card">
      <div class="quiz-head"><h2 title="${esc(training.name)}">${esc(training.name)}</h2></div>
      <p>Read the material first. When you confirm that you have read and understood it, the test starts.</p>
      ${TrainingExtension.retakeHtml()}
      <p><button type="button" onclick="TrainingReading.open({toConfirm: true})">Open the reading material</button></p>
      </div></div>`;
  }

  const VIEWS = {
    editor: {html: () => TrainingEditor.html(), bind: () => TrainingEditor.mount()},
    reading: {html: readFirstHtml, bind: () => TrainingReading.openBeforeTest()},
    quiz: {
      html: training => TrainingQuizForm.html(training, questionsToTake(training)),
      bind: () => TrainingQuiz.bind(),
    },
    result: {html: training => TrainingResult.html(training, questionsToTake(training)), bind: () => {}},
  };

  function paint() {
    const {training} = state;
    if (!state.isAdmin()) state.tab = 'training';
    const name = viewOf(training);
    const view = VIEWS[name];
    TrainingEditor.parkForms();
    $('detailCard').innerHTML = toolbarHtml(training) + view.html(training);
    view.bind();
    if (!state.isAdmin()) return;
    TrainingEditor.paintTabs();
    TrainingMenu.bind($('moreBtn'), $('moreMenu'), {focusesFirst: true});
    if (name === 'editor' || state.passCount === null) TrainingPasses.load();
  }

  // ---- Leaving and deleting

  // From practice to the result, else to the list
  async function goBack() {
    if (state.isPractice) {
      state.isPractice = false;
      state.quizStep = 0;
      load();
      return;
    }
    if (TrainingQuestions.isDirty() && !await TrainingConfirm.ask('Unsaved question',
      'Leave without saving the changes to this question?', 'Leave', {isDanger: false})) return;
    TrainingDetails.forget();
    TrainingQuestions.forget();
    TrainingPage.close();
  }

  async function remove(id) {
    if (!await TrainingConfirm.ask('Delete training',
      'Delete this training and its questions? Passes already granted stay on the person.', 'Delete training')) return;
    try {
      await api(`/api/admin/trainings/${id}`, {method: 'DELETE'});
      state.trainingId = 0;
      state.saveUrl(true);
      await TrainingPage.load();
      TrainingPage.show();
    } catch (error) {
      state.showError(error.message);
    }
  }

  return {goBack, load, paint, remove};
})();
