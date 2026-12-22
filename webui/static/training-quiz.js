// Taking the test: one step at a time (in the URL as qi=), sending the answers, and the dialog after a failed attempt.
// From training-state.js: TrainingState, $. From training-dates.js: TrainingDates. From training-rank.js: TrainingRank.
// From training-extension.js: TrainingExtension. From training-detail.js: TrainingDetail.
// From training-page.js: TrainingPage. From the theme: api.
window.TrainingQuiz = (() => {
  const state = TrainingState;

  // ---- The steps

  const panes = () => [...$('quiz').querySelectorAll('.quiz-pane')];
  const questionPanes = () => [...$('quiz').querySelectorAll('.question')];
  const isLastStep = () => state.quizStep === panes().length - 1;

  function unansweredCount() {
    return questionPanes()
      .filter(pane => pane.dataset.kind !== 'ranking' && !pane.querySelector('input:checked'))
      .length;
  }

  function showUnanswered() {
    const hint = $('unansweredHint');
    const count = isLastStep() ? unansweredCount() : 0;
    hint.hidden = !count;
    hint.textContent = count ? `${state.counted(count, 'question')} still unanswered.` : '';
  }

  function showStep(step) {
    const steps = panes();
    const questionCount = questionPanes().length;
    state.quizStep = Math.max(0, Math.min(step, steps.length - 1));
    steps.forEach((pane, index) => {
      pane.hidden = index !== state.quizStep;
    });
    $('quizPrev').hidden = state.quizStep === 0;
    $('quizNext').hidden = isLastStep();
    $('quizSubmit').hidden = !isLastStep();
    $('quizSubmit').disabled = !isLastStep();
    $('quizProgress').textContent = state.quizStep < questionCount
      ? `Question ${state.quizStep + 1} of ${questionCount}` : 'Last step';
    $('quizBar').style.width = `${Math.round(((state.quizStep + 1) / steps.length) * 100)}%`;
    showUnanswered();
    state.saveUrl();
  }

  // Enter goes to the next step; on the last one it sends the answers
  function goOnWithEnter(event) {
    if (event.key !== 'Enter' || ['TEXTAREA', 'SELECT'].includes(event.target.tagName) || isLastStep()) return;
    event.preventDefault();
    showStep(state.quizStep + 1);
  }

  function bind() {
    const form = $('quiz');
    form.onsubmit = submit;
    form.addEventListener('keydown', goOnWithEnter);
    form.addEventListener('change', () => {
      if (isLastStep()) showStep(state.quizStep);
    });
    $('quizPrev').onclick = () => showStep(state.quizStep - 1);
    $('quizNext').onclick = () => showStep(state.quizStep + 1);
    form.querySelectorAll('.rank').forEach(list => TrainingRank.bind(list));
    showStep(state.quizStep);
  }

  function startPractice() {
    state.isPractice = true;
    state.quizStep = 0;
    state.lastResult = null;
    TrainingDetail.load();
  }

  // ---- Sending the answers

  // One choice id, or a list of them; undefined: a question with one answer that is left open
  function answerOf(pane) {
    if (pane.dataset.kind === 'ranking') {
      return [...pane.querySelectorAll('li')].map(row => Number(row.dataset.id));
    }
    const picked = [...pane.querySelectorAll('input:checked')].map(input => Number(input.value));
    return pane.dataset.kind === 'multi' ? picked : picked[0];
  }

  function body() {
    const {training} = state;
    const form = $('quiz');
    const answers = Object.fromEntries(questionPanes().map(pane => [pane.dataset.id, answerOf(pane)]));
    if (training.practice) return {answers, practice: true};
    const result = {answers};
    if (training.ask_briefed_by) result.briefed_by = Number(form.elements.briefed_by.value) || null;
    if (training.access_question) {
      result.access_answer = form.querySelector('[name=access_answer]:checked')?.value || null;
    }
    return result;
  }

  // The test was taken again for an access extension until this date
  function noteExtension(endDate, result) {
    if (!endDate || !result.passed) return;
    TrainingExtension.setNote(result.awaiting_approval
      ? `Your access extension until ${TrainingDates.dayOnly(endDate)} is sent once an administrator approves the pass.`
      : TrainingExtension.sentText(endDate));
  }

  async function submit(event) {
    event.preventDefault();
    if (!isLastStep()) return;
    const {training} = state;
    try {
      const isRetake = training.extension_retake && !training.practice;
      const extensionDate = isRetake ? training.extension.open.end_date : '';
      const result = await api(`/api/trainings/${state.trainingId}/submit`, state.jsonRequest('POST', body()));
      state.lastResult = result;
      noteExtension(extensionDate, result);
      state.quizStep = 0;
      state.isPractice = false;
      await TrainingPage.load();
      await TrainingDetail.load();
      if (!result.passed && !result.practice) showFailed();
    } catch (error) {
      $('quizMsg').textContent = error.message;
    }
  }

  // ---- A failed attempt: the test behind the dialog has started again

  function showFailed() {
    const {score, total, needed} = state.lastResult;
    const {attempts} = state.training;
    const need = `${needed} ${needed === 1 ? 'is' : 'are'} needed to pass`;
    const parts = [
      `You scored ${score} of ${state.counted(total, 'point')}; ${need}.`,
      'Your answers were not saved, so the test starts again from the first question.',
      attempts ? `Attempts so far: ${attempts}.` : '',
    ];
    $('failText').textContent = parts.filter(Boolean).join(' ');
    $('failDialog').showModal();
  }

  function retry() {
    $('failDialog').close();
    $('quiz')?.querySelector('.question:not([hidden]) input, .question:not([hidden]) li')?.focus();
  }

  function leave() {
    $('failDialog').close();
    TrainingPage.close();
  }

  return {bind, leave, retry, startPractice};
})();
