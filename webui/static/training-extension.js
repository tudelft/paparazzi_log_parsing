// Request extension…: access until a later expected end date (and an optional note) for a current pass. The training
// decides whether it is sent at once, waits for an administrator, or waits for a new pass of the test.
// From training-state.js: TrainingState, $. From training-confirm.js: TrainingConfirm.
// From training-dates.js: TrainingDates. From training-detail.js: TrainingDetail. From the theme: api, esc.
window.TrainingExtension = (() => {
  const state = TrainingState;
  const {dayOnly, nextDay} = TrainingDates;
  const WAYS = {
    direct: {
      text: 'Saves your new end date and sends the access request.',
      button: 'Send request',
    },
    approval: {
      text: 'An administrator approves it first; then your new end date is saved and the access request is sent.',
      button: 'Send for approval',
    },
    retake: {
      text: 'Take the test again first. When you pass, your new end date is saved and the access request is sent.',
      button: 'Start test',
    },
  };
  let noteText = '';  // what became of the request, shown with the result

  const note = () => noteText;
  const setNote = text => {
    noteText = text;
  };
  const sentText = date =>
    `Access extension until ${dayOnly(date)} requested: your end date is changed and the request is sent.`;

  // ---- What the page says about it

  // Rows for the result card, only with a current pass
  function rows({extension}) {
    if (!extension) return [];
    const access = `${esc(dayOnly(extension.end_date) || '—')} <span class="mute">(your expected end date)</span>`;
    const result = [['Access until', access]];
    if (extension.open?.status === 'pending') {
      result.push(['Extension', `until ${esc(dayOnly(extension.open.end_date))} · waiting for approval ·
        <a href="#" onclick="TrainingExtension.withdraw();return false">Withdraw</a>`]);
    }
    return result;
  }

  // Above the test that is taken again for an extension
  function retakeHtml() {
    const {extension, extension_retake: isRetake, practice} = state.training;
    if (!isRetake || practice || !extension?.open) return '';
    return `<p class="mute retake-note">Access extension until ${esc(dayOnly(extension.open.end_date))}: when you pass,
      the request is sent. <a href="#" onclick="TrainingExtension.withdraw();return false">Cancel</a></p>`;
  }

  // ---- The dialog

  function open() {
    const {extension, name} = state.training;
    if (!extension) return;
    const {end_date: dateField, note: noteField} = $('extForm').elements;
    const lastDate = [extension.end_date, extension.today].filter(Boolean).sort().pop();
    dateField.min = nextDay(lastDate);
    dateField.max = extension.latest || '';
    dateField.value = '';
    noteField.value = '';
    const limit = extension.latest ? `At most ${dayOnly(extension.latest)} for your role. ` : '';
    $('extDateField').title = `${limit}Also changes the expected end date in your profile.`;
    $('extWhat').innerHTML =
      `${esc(name)} · access until <strong>${esc(dayOnly(extension.end_date) || '—')}</strong>`;
    $('extHow').textContent = WAYS[extension.mode].text;
    $('extOk').textContent = WAYS[extension.mode].button;
    $('extError').textContent = '';
    $('extDialog').showModal();
    dateField.focus();
  }

  function openFromUrl() {
    if (!state.opensExtension) return;
    state.opensExtension = false;
    state.saveUrl();
    if (state.training.extension && !state.training.extension_retake) open();
  }

  async function send(event) {
    event.preventDefault();
    const {id, extension} = state.training;
    const {end_date: dateField, note: noteField} = $('extForm').elements;
    const endDate = dateField.value;
    $('extError').textContent = '';
    try {
      const body = {end_date: endDate, note: noteField.value};
      await api(`/api/trainings/${id}/extension`, state.jsonRequest('POST', body));
    } catch (error) {
      $('extError').textContent = error.message;
      return;
    }
    $('extDialog').close();
    // approval: the Extension row says it waits; retake: the test opens with its own note
    setNote(extension.mode === 'direct' ? sentText(endDate) : '');
    state.lastResult = null;
    state.quizStep = 0;
    await TrainingDetail.load();
  }

  // ---- Taking it back

  function confirmWithdrawal(isRetake) {
    if (isRetake) {
      return TrainingConfirm.ask('Cancel extension',
        'Cancel the access extension? The test closes again and your pass stays as it is.',
        'Cancel extension', {isDanger: false});
    }
    return TrainingConfirm.ask('Withdraw extension', 'Withdraw your access extension request?',
      'Withdraw', {isDanger: false});
  }

  async function withdraw() {
    if (!await confirmWithdrawal(state.training.extension_retake)) return;
    try {
      await api(`/api/trainings/${state.training.id}/extension`, {method: 'DELETE'});
    } catch (error) {
      state.showError(error.message);
      return;
    }
    setNote('');
    state.quizStep = 0;
    await TrainingDetail.load();
  }

  $('extForm').onsubmit = send;

  return {note, open, openFromUrl, retakeHtml, rows, sentText, setNote, withdraw};
})();
