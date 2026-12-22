// The form of one question (administrators): the text, the choices and the pictures; Save, Delete.
// From training-state.js: TrainingState, $. From training-confirm.js: TrainingConfirm.
// From training-pictures.js: TrainingPictures. From training-questions.js: TrainingQuestions.
// From training-detail.js: TrainingDetail. From the theme: api, esc.
window.TrainingQuestionForm = (() => {
  const state = TrainingState;
  const MAX_PICTURES = 6;
  const form = $('questionForm');
  const fields = form.elements;
  let filledFor = null;  // the id of the question in the form; null: fill it again

  const questionsUrl = () => `/api/admin/trainings/${state.trainingId}/questions`;
  const forget = () => {
    filledFor = null;
  };
  const showError = text => {
    $('questionError').textContent = text;
  };

  // ---- The choices

  function addChoice({label = '', correct = false} = {}) {
    const row = document.createElement('div');
    row.className = 'choice-row';
    row.innerHTML = `<input type="text" maxlength="400" placeholder="Choice" aria-label="Choice" value="${esc(label)}">
      <label class="mark"><input type="checkbox"${correct ? ' checked' : ''}> Correct</label>
      <button type="button" class="sec" aria-label="Remove choice" title="Remove choice"
        onclick="TrainingQuestionForm.removeChoice(this)">×</button>`;
    $('choiceList').append(row);
    showChoiceHint();
  }

  function removeChoice(button) {
    button.parentElement.remove();
    TrainingQuestions.setDirty(true);
  }

  // The Add choice button
  function addEmptyChoice() {
    addChoice();
    TrainingQuestions.setDirty(true);
  }

  function showChoiceHint() {
    const isRanking = fields.kind.value === 'ranking';
    $('choiceHint').textContent = isRanking ? 'Top to bottom is the correct order.' : 'Mark the correct answer(s).';
    for (const mark of $('choiceList').querySelectorAll('.mark')) mark.hidden = isRanking;
  }

  // ---- The pictures

  function pictureHtml(questionId, pictureId, number) {
    return `<span class="pic-thumb"><img src="${TrainingPictures.url(pictureId)}" alt="Picture ${number}" data-zoom>
      <button type="button" title="Remove picture" aria-label="Remove picture ${number}"
        onclick="TrainingQuestionForm.removePicture(${questionId}, ${pictureId})">×</button></span>`;
  }

  function picturesHtml(question) {
    if (!question) return '<span class="mute">Save the question to add pictures.</span>';
    const {id, images} = question;
    const label = images.length ? 'Add picture' : 'Add pictures';
    return [
      ...images.map((pictureId, index) => pictureHtml(id, pictureId, index + 1)),
      images.length < MAX_PICTURES
        ? `<button type="button" class="sec" onclick="TrainingQuestionForm.addPictures(${id})">${label}</button>` : '',
      images.length ? '' : '<span class="mute">JPEG or PNG, up to 6; several show side by side.</span>',
    ].join('');
  }

  async function uploadPictures(questionId, files) {
    if (!files.length) return;
    const data = new FormData();
    for (const file of files) data.append('image', file);
    try {
      await api(`${questionsUrl()}/${questionId}/image`, {method: 'POST', body: data});
      await TrainingDetail.load();
    } catch (error) {
      showError(error.message);
    }
  }

  function addPictures(questionId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,.jpg,.jpeg,.png';
    input.multiple = true;
    input.onchange = () => uploadPictures(questionId, [...input.files]);
    input.click();
  }

  async function removePicture(questionId, pictureId) {
    if (!await TrainingConfirm.ask('Remove picture', 'Remove this picture from the question?',
      'Remove picture')) return;
    try {
      await api(`${questionsUrl()}/${questionId}/images/${pictureId}`, {method: 'DELETE'});
      await TrainingDetail.load();
    } catch (error) {
      showError(error.message);
    }
  }

  // ---- Filling the form

  function fill() {
    const isNew = TrainingQuestions.isNew();
    const question = TrainingQuestions.chosen() || {kind: 'single', points: 1, choices: []};
    fields.prompt.value = question.prompt || '';
    fields.kind.value = question.kind || 'single';
    fields.points.value = question.points || 1;
    $('choiceList').innerHTML = '';
    const choices = question.choices.length ? question.choices : [{}, {}];
    choices.forEach(choice => addChoice(choice));
    showError('');
    $('questionMsg').textContent = '';
    $('questionSave').textContent = isNew ? 'Add question' : 'Save question';
    $('questionReset').textContent = isNew ? 'Cancel' : 'Discard changes';
    $('questionDelete').hidden = isNew;
    filledFor = state.questionId;
    TrainingQuestions.setDirty(false);
  }

  // Shows the chosen question; unsaved input for it stays
  function show() {
    if (filledFor !== state.questionId || !TrainingQuestions.isDirty()) fill();
    $('qImage').innerHTML = picturesHtml(TrainingQuestions.chosen());
  }

  // ---- Save and Delete

  function body() {
    const choices = [...$('choiceList').querySelectorAll('.choice-row')].map(row => ({
      label: row.querySelector('input[type=text]').value,
      correct: row.querySelector('input[type=checkbox]').checked,
    }));
    return {prompt: fields.prompt.value, kind: fields.kind.value, points: Number(fields.points.value), choices};
  }

  // The question is saved or gone: show another one, or the same as the server has it now
  async function reload(questionId) {
    state.questionId = questionId;
    TrainingQuestions.setDirty(false);
    forget();
    state.saveUrl();
    await TrainingDetail.load();
  }

  async function save(event) {
    event.preventDefault();
    const isNew = TrainingQuestions.isNew();
    showError('');
    try {
      const url = isNew ? questionsUrl() : `${questionsUrl()}/${state.questionId}`;
      const saved = await api(url, state.jsonRequest(isNew ? 'POST' : 'PUT', body()));
      await reload(isNew ? saved.id : state.questionId);
      $('questionMsg').textContent = isNew ? 'Added.' : 'Saved.';
    } catch (error) {
      showError(error.message);
    }
  }

  async function remove() {
    const id = state.questionId;
    if (!await TrainingConfirm.ask('Delete question', 'Delete this question? Passes already granted stay.',
      'Delete question')) return;
    try {
      await api(`${questionsUrl()}/${id}`, {method: 'DELETE'});
      const questions = TrainingQuestions.all();
      const index = questions.findIndex(question => question.id === id);
      const next = questions[index + 1] || questions[index - 1];
      await reload(next ? next.id : state.NEW_QUESTION);
    } catch (error) {
      showError(error.message);
    }
  }

  fields.kind.onchange = showChoiceHint;
  form.addEventListener('input', () => TrainingQuestions.setDirty(true));
  form.addEventListener('change', () => TrainingQuestions.setDirty(true));
  form.onsubmit = save;

  return {addEmptyChoice, addPictures, forget, remove, removeChoice, removePicture, show};
})();
