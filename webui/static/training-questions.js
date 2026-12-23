// The Questions tab (administrators): the list on the left, with a filter and dragging into another order; the chosen
// question on the right, in the form of training-question-form.js. The chosen question is the URL's question=.
// From training-state.js: TrainingState, $. From training-confirm.js: TrainingConfirm.
// From training-drag.js: TrainingDrag. From training-detail.js: TrainingDetail.
// From training-question-form.js: TrainingQuestionForm. From the theme: api, esc.
window.TrainingQuestions = (() => {
  const state = TrainingState;
  const {NEW_QUESTION} = state;
  let filterText = '';
  let hasUnsavedInput = false;

  const all = () => state.training.questions || [];
  const isNew = () => state.questionId === NEW_QUESTION;
  const chosen = () => all().find(question => question.id === state.questionId);
  const chosenIndex = () => all().findIndex(question => question.id === state.questionId);
  const filter = () => filterText;

  // ---- Unsaved input

  const isDirty = () => hasUnsavedInput;

  function setDirty(isOn) {
    hasUnsavedInput = isOn;
    $('questionDirty').hidden = !isOn;
    if (isOn) $('questionMsg').textContent = '';
  }

  // Asks first when there is unsaved input
  async function mayLeave() {
    if (!hasUnsavedInput) return true;
    return TrainingConfirm.ask('Unsaved question', 'Discard the unsaved changes to this question?',
      'Discard changes', {isDanger: false});
  }

  // Another training: without the input and the filter of the last one
  function clear() {
    setDirty(false);
    TrainingQuestionForm.forget();
    filterText = '';
  }

  function forget() {
    clear();
    state.questionId = 0;
  }

  // ---- The list

  const HANDLE_HTML = `<button type="button" class="q-handle" aria-label="Drag to reorder, or use the arrow keys"
    title="Drag to reorder (or focus and use ↑ ↓)">⋮⋮</button>`;
  const NO_ANSWER_HTML = '<span class="q-warn" title="No correct answer marked">!</span>';

  function isFound(question, text) {
    return question.prompt.toLowerCase().includes(text)
      || question.choices.some(choice => choice.label.toLowerCase().includes(text));
  }

  const lacksAnswer = ({kind, choices}) => kind !== 'ranking' && !choices.some(choice => choice.correct);

  function rowHtml(question, number, canDrag) {
    const current = question.id === state.questionId ? ' aria-current="true"' : '';
    return `<div class="q-row" data-id="${question.id}"${current}>
      ${canDrag ? HANDLE_HTML : ''}
      <button type="button" class="q-pick" onclick="TrainingQuestions.choose(${question.id})"
        title="${esc(question.prompt)}"><span class="q-num">${number}</span>
        <span class="q-text">${esc(question.prompt)}</span>
        ${lacksAnswer(question) ? NO_ANSWER_HTML : ''}</button></div>`;
  }

  function newRowHtml() {
    return `<div class="q-row" aria-current="true"><span class="q-pick">
      <span class="q-num">${all().length + 1}</span>
      <span class="q-text mute">New question</span></span></div>`;
  }

  function paintList() {
    const text = filterText.trim().toLowerCase();
    const canDrag = all().length > 1 && !text;  // only the whole list has an order to save
    const rows = all()
      .map((question, index) => ({question, number: index + 1}))
      .filter(({question}) => !text || isFound(question, text))
      .map(({question, number}) => rowHtml(question, number, canDrag));
    if (isNew()) rows.push(newRowHtml());
    const emptyText = all().length ? 'No matching questions.' : 'No questions yet.';
    $('qList').innerHTML = rows.join('') || `<p class="mute" style="margin:6px">${emptyText}</p>`;
  }

  // ---- The chosen question

  const titleText = () => (isNew() ? 'New question' : `Question ${chosenIndex() + 1} of ${all().length}`);

  function paintMain() {
    const index = isNew() ? all().length : chosenIndex();
    const isLast = index >= all().length - 1;
    $('park').append($('questionForm'));  // keep the form out of the innerHTML below
    $('qMain').innerHTML = `<div class="q-main-head"><strong>${titleText()}</strong>
      <span class="spacer"></span>
      <button type="button" class="sec" onclick="TrainingQuestions.step(-1)" aria-label="Previous question"
        ${index <= 0 ? 'disabled' : ''}>‹ Previous</button>
      <button type="button" class="sec" onclick="TrainingQuestions.step(1)" aria-label="Next question"
        ${isLast ? 'disabled' : ''}>Next ›</button></div>`;
    $('qMain').append($('questionForm'));
    TrainingQuestionForm.show();
  }

  function show(id) {
    state.questionId = id;
    state.saveUrl();
    paintList();
    paintMain();
  }

  async function choose(id) {
    if (id === state.questionId || !await mayLeave()) return;
    setDirty(false);
    show(id);
  }

  function step(count) {
    const index = isNew() ? all().length : chosenIndex();
    const next = all()[index + count];
    if (next) choose(next.id);
  }

  async function add() {
    if (!isNew()) {
      if (!await mayLeave()) return;
      setDirty(false);
    }
    show(NEW_QUESTION);
    $('questionForm').elements.prompt.focus();
  }

  // Discard changes, or Cancel of a new question
  function reset() {
    setDirty(false);
    if (isNew() && all().length) show(all()[0].id);
    else paintMain();
  }

  // ---- The order: saved at once

  function paintNumbers(ids) {
    $('qList').querySelectorAll('.q-row[data-id] .q-num').forEach((number, index) => {
      number.textContent = String(index + 1);
    });
    const title = $('qMain').querySelector('.q-main-head strong');
    const index = ids.indexOf(state.questionId);
    if (title && index >= 0) title.textContent = `Question ${index + 1} of ${ids.length}`;
  }

  async function saveOrder(ids) {
    paintNumbers(ids);
    state.showError('');
    try {
      await api(`/api/admin/trainings/${state.trainingId}/question-order`,
        state.jsonRequest('PUT', {question_ids: ids}));
      const byId = new Map(state.training.questions.map(question => [question.id, question]));
      state.training.questions = ids.map(id => byId.get(id));
    } catch (error) {
      await TrainingDetail.load();
      state.showError(error.message);
    }
  }

  // The tab is drawn: fill it
  function mount() {
    $('qFilter').oninput = () => {
      filterText = $('qFilter').value;
      paintList();
    };
    if (!isNew() && !chosen()) state.questionId = all().length ? all()[0].id : NEW_QUESTION;
    paintList();
    paintMain();
    TrainingDrag.bindSaved($('qList'), {
      itemSelector: '.q-row[data-id]', handleSelector: '.q-handle', save: saveOrder,
    });
  }

  return {
    add, all, choose, chosen, clear, filter, forget, isDirty, isNew, mayLeave, mount, reset, setDirty, step,
  };
})();
