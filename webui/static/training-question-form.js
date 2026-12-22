// The form of one question.
function addChoiceRow(label = '', correct = false) {
  const row = document.createElement('div');
  row.className = 'choice-row';
  row.innerHTML = `<input type="text" maxlength="400" placeholder="Choice" aria-label="Choice" value="${esc(label)}">
    <label class="mark"><input type="checkbox"${correct ? ' checked' : ''}> Correct</label>
    <button type="button" class="sec" aria-label="Remove choice" title="Remove choice" onclick="this.parentElement.remove(); setQuestionDirty(true)">×</button>`;
  $('choiceList').append(row);
  syncChoiceHint();
}
function syncChoiceHint() {
  const ranking = $('questionForm').kind.value === 'ranking';
  $('choiceHint').textContent = ranking ? 'Top to bottom is the correct order.' : 'Mark the correct answer(s).';
  $('choiceList').querySelectorAll('.mark').forEach(el => { el.hidden = ranking; });
}
// The question pane: filled from the selected question (or empty for a new one) unless it has unsaved input.
function fillQuestion() {
  const q = (detail.questions || []).find(x => x.id === editQ) || {kind: 'single', points: 1, choices: []};
  const f = $('questionForm');
  f.prompt.value = q.prompt || '';
  f.kind.value = q.kind || 'single';
  f.points.value = q.points || 1;
  $('choiceList').innerHTML = '';
  (q.choices.length ? q.choices : [{}, {}]).forEach(c => addChoiceRow(c.label || '', !!c.correct));
  $('questionError').textContent = '';
  $('questionMsg').textContent = '';
  $('questionSave').textContent = editQ === -1 ? 'Add question' : 'Save question';
  $('questionReset').textContent = editQ === -1 ? 'Cancel' : 'Discard changes';
  $('questionDelete').hidden = editQ === -1;
  questionFor = editQ;
  setQuestionDirty(false);
}
$('questionForm').kind.onchange = syncChoiceHint;
$('questionForm').addEventListener('input', () => setQuestionDirty(true));
$('questionForm').addEventListener('change', () => setQuestionDirty(true));
$('questionForm').onsubmit = async event => {
  event.preventDefault();
  const f = event.target;
  const choices = [...$('choiceList').querySelectorAll('.choice-row')].map(row => ({
    label: row.querySelector('input[type=text]').value,
    correct: row.querySelector('input[type=checkbox]').checked,
  }));
  const body = {prompt: f.prompt.value, kind: f.kind.value, points: +f.points.value, choices};
  const created = editQ === -1;
  $('questionError').textContent = '';
  try {
    const url = '/api/admin/trainings/' + selected + '/questions' + (created ? '' : '/' + editQ);
    const d = await api(url, {method: created ? 'POST' : 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    if (created) editQ = d.id;
    setQuestionDirty(false);
    questionFor = null;
    window.viewState.save();
    await loadDetail();
    $('questionMsg').textContent = created ? 'Added.' : 'Saved.';
  } catch (e) { $('questionError').textContent = e.message; }
};
async function attachImage(id) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,.jpg,.jpeg,.png';
  input.multiple = true;
  input.onchange = async () => {
    if (!input.files.length) return;
    const data = new FormData();
    [...input.files].forEach(f => data.append('image', f));
    try {
      await api(`/api/admin/trainings/${selected}/questions/${id}/image`, {method: 'POST', body: data});
      await loadDetail();
    } catch (e) { $('questionError').textContent = e.message; }
  };
  input.click();
}
async function removeImage(qid, id) {
  if (!await askConfirm('Remove picture', 'Remove this picture from the question?', 'Remove picture')) return;
  try {
    await api(`/api/admin/trainings/${selected}/questions/${qid}/images/${id}`, {method: 'DELETE'});
    await loadDetail();
  } catch (e) { $('questionError').textContent = e.message; }
}
async function removeQuestion(id) {
  if (!await askConfirm('Delete question', 'Delete this question? Passes already granted stay.', 'Delete question')) return;
  try {
    await api(`/api/admin/trainings/${selected}/questions/${id}`, {method: 'DELETE'});
    const qs = detail.questions || [], i = qs.findIndex(q => q.id === id);
    const next = qs[i + 1] || qs[i - 1];
    editQ = next ? next.id : -1;
    setQuestionDirty(false);
    questionFor = null;
    window.viewState.save();
    await loadDetail();
  } catch (e) { $('questionError').textContent = e.message; }
}
