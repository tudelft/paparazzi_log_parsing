// Edit training (administrators): the settings of a training in one dialog; Save sends them only when something
// changed. The reading PDF and pictures are in training-reading-files.js, the briefers in training-briefers.js.
// From training-state.js: TrainingState, $. From training-reading-files.js: TrainingReadingFiles.
// From training-briefers.js: TrainingBriefers. From training-detail.js: TrainingDetail.
// From training-page.js: TrainingPage. From the theme: api.
window.TrainingDetails = (() => {
  const state = TrainingState;
  const dialog = $('detailsDialog');
  const form = $('detailsForm');
  const fields = form.elements;
  let filledId = null;  // the training in the form, also after the dialog closed
  let hasUnsavedInput = false;

  const trainingId = () => filledId;
  const isDirty = () => hasUnsavedInput;
  const showError = text => {
    $('trainingError').textContent = text;
  };

  function setDirty(isOn) {
    hasUnsavedInput = isOn;
    $('detailsDirty').hidden = !isOn;
    if (isOn) $('detailsMsg').textContent = '';
  }

  // A part that is saved without the form: the page behind the dialog has to know it too
  function updateTraining(changes) {
    if (state.training?.id === filledId) Object.assign(state.training, changes);
  }

  // ---- Filling the form

  // The validity is the end date of the qualification, so it needs one
  function showValidity() {
    const hasType = !!fields.type_id.value;
    fields.valid_days.disabled = !hasType;
    $('validityField').title = hasType
      ? 'Each pass grants the qualification for this many days. '
        + 'When it expires, the person can take the training again.'
      : 'Choose a qualification first: without one a pass never expires.';
  }

  function fillPassing(training) {
    state.fillTypes(fields.type_id, training.type_id);
    fields.valid_days.value = training.valid_days || '';
    fields.pass_score.value = training.pass_score || '';
    fields.question_count.value = training.question_count || '';
    fields.shuffle_questions.checked = training.shuffle_questions;
    fields.needs_approval.checked = training.needs_approval;
    fields.ask_briefed_by.checked = training.ask_briefed_by;
    showValidity();
  }

  function fillAccessMail(training) {
    fields.access_mail_to.value = training.access_mail_to || '';
    fields.access_mail_cc_to.value = training.access_mail_cc_to || '';
    fields.access_question.value = training.access_question_text || '';
    fields.access_mail_text.value = training.access_mail_text || '';
    fields.access_mail_cc.checked = training.access_mail_cc;
    fields.access_extension.value = training.access_extension || 'off';
    $('accessState').textContent = training.access_mail_to ? '· on' : '';
    $('accessMailOff').hidden = training.mail_enabled;
    $('extensionProfilesOff').hidden = training.profiles_enabled;
  }

  function fill(training) {
    filledId = training.id;
    fields.name.value = training.name || '';
    fields.description.value = training.description || '';
    fields.reading.value = training.reading || '';
    fields.active.checked = training.active;
    TrainingReadingFiles.fill(training);
    fillPassing(training);
    fillAccessMail(training);
    TrainingBriefers.fill(training.briefers);
    showError('');
    setDirty(false);
  }

  // ---- The dialog

  function open() {
    fill(state.training);
    $('detailsTitle').textContent = `Edit training ${state.training.name}`;
    $('detailsHost').append(form);
    $('detailsMsg').textContent = '';
    dialog.showModal();
    fields.name.focus();
  }

  const numberOrNull = field => (field.value ? Number(field.value) : null);

  function body() {
    return {
      name: fields.name.value,
      description: fields.description.value,
      reading: fields.reading.value,
      type_id: numberOrNull(fields.type_id),
      valid_days: fields.type_id.value ? numberOrNull(fields.valid_days) : null,
      pass_score: numberOrNull(fields.pass_score),
      question_count: numberOrNull(fields.question_count),
      shuffle_questions: fields.shuffle_questions.checked,
      ask_briefed_by: fields.ask_briefed_by.checked,
      needs_approval: fields.needs_approval.checked,
      briefers: fields.ask_briefed_by.checked ? TrainingBriefers.ids() : [],
      access_mail_to: fields.access_mail_to.value,
      access_question: fields.access_question.value,
      access_mail_text: fields.access_mail_text.value,
      access_mail_cc: fields.access_mail_cc.checked,
      access_mail_cc_to: fields.access_mail_cc_to.value,
      access_extension: fields.access_extension.value,
      active: fields.active.checked,
    };
  }

  async function save(event) {
    event.preventDefault();
    if (!hasUnsavedInput) {
      dialog.close();
      return;
    }
    showError('');
    try {
      await api(`/api/admin/trainings/${filledId}`, state.jsonRequest('PUT', body()));
      setDirty(false);
      dialog.close();
      await TrainingPage.load();
      await TrainingDetail.load();
    } catch (error) {
      showError(error.message);
    }
  }

  // Files are saved at once, so choosing one leaves nothing to save
  function noteInput(event) {
    if (event.target.type !== 'file') setDirty(true);
  }

  form.addEventListener('input', noteInput);
  form.addEventListener('change', noteInput);
  form.onsubmit = save;
  dialog.addEventListener('close', () => {
    $('park').append(form);
    setDirty(false);
  });

  return {forget: () => setDirty(false), isDirty, open, setDirty, showError, showValidity, trainingId, updateTraining};
})();
