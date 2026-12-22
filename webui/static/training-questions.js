// The Questions tab (administrators): the list.
function setQuestionDirty(on) { questionDirty = on; $('questionDirty').hidden = !on; if (on) $('questionMsg').textContent = ''; }
function needsKey(q) { return q.kind !== 'ranking' && !q.choices.some(c => c.correct); }
function paintQuestionList() {
  const qs = detail.questions || [], f = qFilter.trim().toLowerCase();
  const canDrag = qs.length > 1 && !f;
  const rows = qs.map((q, i) => ({q, i})).filter(({q}) => !f || q.prompt.toLowerCase().includes(f)
    || q.choices.some(c => c.label.toLowerCase().includes(f)));
  $('qList').innerHTML = rows.map(({q, i}) => `<div class="q-row" data-id="${q.id}"${q.id === editQ ? ' aria-current="true"' : ''}>
      ${canDrag ? '<button type="button" class="q-handle" aria-label="Drag to reorder, or use the arrow keys" title="Drag to reorder (or focus and use ↑ ↓)">⋮⋮</button>' : ''}
      <button type="button" class="q-pick" onclick="pickQuestion(${q.id})" title="${esc(q.prompt)}"><span class="q-num">${i + 1}</span>
        <span class="q-text">${esc(q.prompt)}</span>${needsKey(q) ? '<span class="q-warn" title="No correct answer marked">!</span>' : ''}</button></div>`).join('')
    + (editQ === -1 ? `<div class="q-row" aria-current="true"><span class="q-pick"><span class="q-num">${qs.length + 1}</span><span class="q-text mute">New question</span></span></div>` : '')
    || `<p class="mute" style="margin:6px">${qs.length ? 'No matching questions.' : 'No questions yet.'}</p>`;
}
function paintQuestionMain() {
  const qs = detail.questions || [], i = qs.findIndex(q => q.id === editQ);
  $('park').append($('questionForm'));  // keep the form out of the innerHTML below
  $('qMain').innerHTML = `<div class="q-main-head"><strong>${editQ === -1 ? 'New question' : `Question ${i + 1} of ${qs.length}`}</strong>
    <span class="spacer"></span>
    <button type="button" class="sec" onclick="stepQuestion(-1)" aria-label="Previous question"${(editQ === -1 ? qs.length : i) <= 0 ? ' disabled' : ''}>‹ Previous</button>
    <button type="button" class="sec" onclick="stepQuestion(1)" aria-label="Next question"${editQ === -1 || i >= qs.length - 1 ? ' disabled' : ''}>Next ›</button></div>`;
  $('qMain').append($('questionForm'));
  if (questionFor !== editQ || !questionDirty) fillQuestion();
  paintQuestionImage();
}
const discardQuestion = () => askConfirm('Unsaved question', 'Discard the unsaved changes to this question?', 'Discard changes', false);
async function pickQuestion(id) {
  if (id === editQ) return;
  if (questionDirty && !await discardQuestion()) return;
  editQ = id;
  setQuestionDirty(false);
  window.viewState.save();
  paintQuestionList();
  paintQuestionMain();
}
function stepQuestion(step) {
  const qs = detail.questions || [], i = editQ === -1 ? qs.length : qs.findIndex(q => q.id === editQ);
  const next = qs[i + step];
  if (next) pickQuestion(next.id);
}
async function newQuestion() {
  if (editQ !== -1 && questionDirty && !await discardQuestion()) return;
  if (editQ !== -1) { editQ = -1; setQuestionDirty(false); }
  window.viewState.save();
  paintQuestionList();
  paintQuestionMain();
  $('questionForm').prompt.focus();
}
function resetQuestion() {
  setQuestionDirty(false);
  if (editQ === -1 && (detail.questions || []).length) { editQ = detail.questions[0].id; window.viewState.save(); paintQuestionList(); }
  paintQuestionMain();
}
function paintQuestionImage() {
  const q = (detail.questions || []).find(x => x.id === editQ);
  $('qImage').innerHTML = !q ? '<span class="mute">Save the question to add pictures.</span>'
    : q.images.map((id, i) => `<span class="pic-thumb"><img src="${picURL(id)}" alt="Picture ${i + 1}" data-zoom>
      <button type="button" title="Remove picture" aria-label="Remove picture ${i + 1}" onclick="removeImage(${q.id}, ${id})">×</button></span>`).join('')
      + (q.images.length < 6 ? `<button type="button" class="sec" onclick="attachImage(${q.id})">${q.images.length ? 'Add picture' : 'Add pictures'}</button>` : '')
      + (q.images.length ? '' : '<span class="mute">JPEG or PNG, up to 6; several show side by side.</span>');
}
