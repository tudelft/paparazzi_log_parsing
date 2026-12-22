// Add training.
// Add training: a small dialog for the name; everything else is set on the training's own page.
function openNewTraining() {
  $('newTrainingForm').reset();
  $('newTrainingError').textContent = '';
  $('trainingDialog').showModal();
}
$('newTrainingForm').onsubmit = async event => {
  event.preventDefault();
  const f = event.target;
  $('newTrainingError').textContent = '';
  try {
    const d = await api('/api/admin/trainings', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name: f.name.value, description: f.description.value})});
    $('trainingDialog').close();
    selected = d.id;
    editTab = 'training';
    editQ = 0;
    window.viewState.save(true);
    await load();
    show();
    setTimeout(() => { if (detail && detail.id === d.id) openDetails(); }, 300);  // the rest is set in Edit training
  } catch (e) { $('newTrainingError').textContent = e.message; }
};
