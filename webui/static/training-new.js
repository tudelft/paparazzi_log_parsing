// Add training: a small dialog for the name; the rest is set in Edit training, which opens after it.
// From training-state.js: TrainingState, $. From training-details.js: TrainingDetails.
// From training-page.js: TrainingPage. From the theme: api.
window.TrainingNew = (() => {
  const state = TrainingState;
  const EDIT_AFTER_MS = 300;  // the new training is loaded by then
  const form = $('newTrainingForm');

  function open() {
    form.reset();
    $('newTrainingError').textContent = '';
    $('trainingDialog').showModal();
  }

  async function create(event) {
    event.preventDefault();
    const {name, description} = form.elements;
    $('newTrainingError').textContent = '';
    try {
      const body = {name: name.value, description: description.value};
      const {id} = await api('/api/admin/trainings', state.jsonRequest('POST', body));
      $('trainingDialog').close();
      state.tab = 'training';
      state.questionId = 0;
      state.trainingId = id;
      state.saveUrl(true);
      await TrainingPage.load();
      TrainingPage.show();
      setTimeout(() => {
        if (state.training?.id === id) TrainingDetails.open();
      }, EDIT_AFTER_MS);
    } catch (error) {
      $('newTrainingError').textContent = error.message;
    }
  }

  form.onsubmit = create;

  return {open};
})();
