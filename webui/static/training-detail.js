// One training.
async function loadDetail() {
  try {
    detail = await api('/api/trainings/' + selected + (practice ? '?practice=1' : ''));
    if (passCountFor !== selected) { passCount = null; passCountFor = selected; extensionNote = ''; }  // not the previous training's
    paintDetail();
    if (readOnLoad && readingPages().length) {  // Back to an open reading page
      if ($('readingDialog').open) showReadingPage(readOnLoad); else openReading(true, readOnLoad);
    }
    readOnLoad = 0;
    if (extendOnLoad) {  // the end date reminder links here with extend=1
      extendOnLoad = false;
      window.viewState.save();
      if (detail.extension && !detail.extension_retake) openExtension();
    }
  } catch (e) { $('err').textContent = e.message; }
}
// A training: what the person sees (Training tab: reading, test, result); administrators also get the tabs Questions
// and Passes, Edit training (the details in one dialog) and ⋯ (Export, Delete training…).
function paintDetail() {
  const t = detail, admin = !!me.is_admin;
  if (!admin) editTab = 'training';
  const edit = admin && editTab !== 'training';
  // administrators: questions is the editor's list (with the answers), test_questions their own test as anyone takes it
  const questions = (admin ? t.test_questions : t.questions) || [];
  const taking = !edit && (t.practice || t.extension_retake || (!t.passed_at && !t.awaiting_approval)) && questions.length;
  parkForms();
  const result = !taking && !edit;
  let html = `<div class="toolbar">
    <button type="button" class="sec" onclick="goBack()">Back</button>
    ${admin ? `<h2 title="${esc(t.name)}">${esc(t.name)}</h2>` : ''}<span style="flex:1"></span>
    ${admin ? `<button type="button" class="sec" onclick="openDetails()">Edit training</button>
      <span class="menu-wrap"><button type="button" class="sec" id="moreBtn" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="Rare actions">⋯</button>
        <div class="menu-pop" id="moreMenu" role="menu" hidden>
          <a class="ext-item" role="menuitem" href="/api/admin/trainings/${t.id}/export">Export (JSON or ZIP)</a>
          <button type="button" class="ext-item danger-item" role="menuitem" onclick="removeTraining(${t.id})">Delete training…</button>
        </div></span>` : ''}
    <details><summary>Help</summary>${admin
      ? '<p><strong>Training</strong> is the training as you take it yourself. <strong>Edit training</strong> changes its name, reading material and pass rules (and the access mail) in one dialog. <strong>Questions</strong>: pick a question on the left to edit it on the right, and save it there; drag a handle (or focus it and use the arrow keys) to reorder, which is saved at once. <strong>Passes</strong>: everyone who passed; Reset lets a person take it again. ⋯ exports or deletes the training.</p>'
      : '<p>If the training has reading material, read it and confirm that you have read and understood it; the test opens after that. Answer one question at a time, then submit. Retry until you pass; failed answers are not stored. A pass may grant the qualification immediately or wait for admin approval, depending on the training. Some trainings end with a question, for example whether you already have access to a room; answering No sends an access request on your behalf when the pass is granted. When that qualification expires, a queued pass is rejected, or an administrator resets your pass, you can take it again. When a training offers it, <strong>Request extension…</strong> asks for access until a later expected end date: depending on the training it is sent at once, after an administrator approves it, or after you pass the test again; it also changes the end date in your profile.</p>'}</details></div>
    ${admin ? '<div class="page-tabs" id="editTabs" aria-label="Training sections"></div>' : ''}`;
  const gate = taking && !t.practice && t.must_read;
  if (gate) {
    html += `<div class="quiz-shell"><div class="quiz-card"><div class="quiz-head"><h2 title="${esc(t.name)}">${esc(t.name)}</h2></div>
      <p>Read the material first. When you confirm that you have read and understood it, the test starts.</p>${retakeNote()}
      <p><button type="button" onclick="openReading(true)">Open the reading material</button></p></div></div>`;
  } else if (taking) {
    html += quizHTML(questions);
  } else if (edit) {
    html += editorHTML();
  } else if (result) {
    html += resultCard(t, questions);
  }
  $('detailCard').innerHTML = html;
  if (gate) { if (readingShownFor !== t.id) { readingShownFor = t.id; openReading(true, readOnLoad || 1); } }
  else if (taking) bindQuiz();
  if (admin) { paintEditTabs(); bindMore(); }
  if (edit) { mountEditor(); loadResults(); }
  else if (admin && passCount === null) loadResults();
}
async function goBack() {
  if (practice) { practice = false; quizStep = 0; loadDetail(); return; }
  if (questionDirty && !await askConfirm('Unsaved question', 'Leave without saving the changes to this question?', 'Leave', false)) return;
  setDetailsDirty(false); setQuestionDirty(false);
  detailsFor = 0; questionFor = null; editQ = 0; qFilter = '';
  selected = 0; editTab = 'training'; passCount = null;
  window.viewState.save(true);
  show();
}
// Administrators: Questions (list left, the selected question right) and Passes. The forms live in #park and are moved
// into place on each paint, so unsaved input survives a repaint.
function editorHTML() {
  return `<div id="questionsPanel"${editTab === 'questions' ? '' : ' hidden'}><div class="q-split">
      <div class="q-side"><input type="search" id="qFilter" aria-label="Filter questions" placeholder="Filter questions" value="${esc(qFilter)}">
        <div class="q-list" id="qList"></div></div>
      <div class="q-main" id="qMain"></div></div></div>
    <div id="passesPanel"${editTab === 'passes' ? '' : ' hidden'}><div id="results">Loading…</div></div>`;
}
function parkForms() { $('park').append($('questionForm')); if (!$('detailsDialog').open) $('park').append($('detailsForm')); }
function mountEditor() {
  $('qFilter').oninput = () => { qFilter = $('qFilter').value; paintQuestionList(); };
  const qs = detail.questions || [];
  if (editQ !== -1 && !qs.some(q => q.id === editQ)) editQ = qs.length ? qs[0].id : -1;
  paintQuestionList();
  paintQuestionMain();
  bindQuestionOrder($('qList'));
}
function paintEditTabs() {
  const el = $('editTabs');
  if (!el) return;
  window.pageTabs(el, [['training', 'Training'], ['questions', 'Questions', (detail.questions || []).length], ['passes', 'Passes', passCount]], editTab, async key => {
    if (editTab === 'questions' && questionDirty && !await discardQuestion()) return paintEditTabs();
    const repaint = (editTab === 'training') !== (key === 'training');
    editTab = key;
    window.viewState.save();
    if (repaint) return paintDetail();
    $('questionsPanel').hidden = key !== 'questions';
    $('passesPanel').hidden = key !== 'passes';
    paintEditTabs();
  });
  if (editTab === 'questions') el.insertAdjacentHTML('beforeend',
    '<span class="tabs-end"><button type="button" onclick="newQuestion()">Add question</button></span>');
}
async function removeTraining(id) {
  if (!await askConfirm('Delete training', 'Delete this training and its questions? Passes already granted stay on the person.', 'Delete training')) return;
  try {
    await api('/api/admin/trainings/' + id, {method: 'DELETE'});
    selected = 0;
    window.viewState.save(true);
    await load();
    show();
  } catch (e) { $('err').textContent = e.message; }
}
