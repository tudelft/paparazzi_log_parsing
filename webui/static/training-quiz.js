// The test: one question at a time.
function quizHTML(questions) {
  const briefers = (detail.briefers || []).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  const ask = !detail.practice && !!(detail.ask_briefed_by || detail.access_question);
  const n = questions.length + (ask ? 1 : 0);
  quizStep = Math.max(0, Math.min(quizStep, Math.max(0, n - 1)));
  const pct = Math.round(((quizStep + 1) / n) * 100);
  return `<div class="quiz-shell"><div class="quiz-card">
    <div class="quiz-head"><h2 title="${esc(detail.name)}">${esc(detail.name)}</h2>
      <span class="step">${hasReading(detail) ? '<a href="#" onclick="openReading(false);return false">Material</a> · ' : ''}<span id="quizProgress">${stepLabel(quizStep, questions.length)}</span></span></div>
    <div class="quiz-bar" aria-hidden="true"><i id="quizBar" style="width:${pct}%"></i></div>${retakeNote()}
    <form id="quiz">
    ${questions.map((q, i) => `<div class="question quiz-pane" data-id="${q.id}" data-kind="${q.kind}"${i === quizStep ? '' : ' hidden'}>
    ${picsHTML(q.images)}
    <p class="prompt"><strong>${esc(q.prompt)}</strong> <span class="mute">${q.points} pt${q.kind === 'ranking' ? ' · drag to order' : ''}</span></p>
    ${q.kind === 'ranking' ? rankHTML(q) : choiceHTML(q)}</div>`).join('')}
    ${ask ? `<div class="quiz-pane final-step" id="finalStep"${quizStep === n - 1 ? '' : ' hidden'}>
    <p class="prompt"><strong>Before you submit</strong></p>` : ''}
    ${detail.ask_briefed_by && !detail.practice ? `<label class="field" id="briefedByField">Who delivered the briefing<select name="briefed_by" required>
      <option value="">Choose…</option>${briefers}</select></label>` : ''}
    ${detail.access_question && !detail.practice ? `<fieldset class="field access-question" id="accessQuestion">
      <legend title="${esc(detail.access_question)}">${esc(detail.access_question)}</legend>
      <label><input type="radio" name="access_answer" value="yes" required> Yes</label>
      <label><input type="radio" name="access_answer" value="no"> No</label></fieldset>` : ''}
    ${ask ? '</div>' : ''}
    <p class="mute" id="unansweredHint" hidden></p>
    <p id="quizMsg" role="status"></p>
    <div id="quizNav">
      <button type="button" class="sec" id="quizPrev"${quizStep === 0 ? ' hidden' : ''}>Previous</button>
      <span class="spacer"></span>
      <button type="button" id="quizNext"${quizStep === n - 1 ? ' hidden' : ''}>Next</button>
      <button type="submit" id="quizSubmit"${quizStep === n - 1 ? '' : ' hidden'} disabled>Submit answers</button>
    </div></form></div></div>`;
}
function choiceHTML(q) {
  const type = q.kind === 'multi' ? 'checkbox' : 'radio';
  return `<div class="choices">${q.choices.map(c => `<label><input type="${type}" name="q${q.id}" value="${c.id}"> <span title="${esc(c.label)}">${esc(c.label)}</span></label>`).join('')}</div>`;
}
function unansweredCount() {
  let n = 0;
  $('quiz').querySelectorAll('.question').forEach(q => {
    if (q.dataset.kind === 'ranking') return;
    if (q.dataset.kind === 'multi' || q.dataset.kind === 'single') {
      if (!q.querySelector('input:checked')) n += 1;
    }
  });
  return n;
}
// The steps of a test: one per question, then a last step for who briefed and the access question when asked.
function quizPanes() { return [...$('quiz').querySelectorAll('.quiz-pane')]; }
function stepLabel(step, questionCount) {
  return step < questionCount ? `Question ${step + 1} of ${questionCount}` : 'Last step';
}
function syncQuizStep() {
  const form = $('quiz');
  if (!form) return;
  const panes = quizPanes();
  const n = panes.length;
  if (!n) return;
  quizStep = Math.max(0, Math.min(quizStep, n - 1));
  panes.forEach((q, i) => { q.hidden = i !== quizStep; });
  const last = quizStep === n - 1;
  $('quizPrev').hidden = quizStep === 0;
  $('quizNext').hidden = last;
  $('quizSubmit').hidden = !last;
  $('quizSubmit').disabled = !last;
  $('quizProgress').textContent = stepLabel(quizStep, form.querySelectorAll('.question').length);
  $('quizBar').style.width = Math.round(((quizStep + 1) / n) * 100) + '%';
  const hint = $('unansweredHint');
  if (last) {
    const left = unansweredCount();
    hint.hidden = left === 0;
    hint.textContent = left ? left + ' question' + (left === 1 ? '' : 's') + ' still unanswered.' : '';
  } else hint.hidden = true;
  window.viewState.save();
}
function bindQuiz() {
  const form = $('quiz');
  form.onsubmit = submitQuiz;
  form.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    if (event.target.tagName === 'TEXTAREA' || event.target.tagName === 'SELECT') return;
    const n = quizPanes().length;
    if (quizStep < n - 1) {
      event.preventDefault();
      quizStep += 1;
      syncQuizStep();
    }
  });
  form.addEventListener('change', () => { if (quizStep === quizPanes().length - 1) syncQuizStep(); });
  $('quizPrev').onclick = () => { quizStep -= 1; syncQuizStep(); };
  $('quizNext').onclick = () => { quizStep += 1; syncQuizStep(); };
  form.querySelectorAll('.rank').forEach(bindRankList);
  syncQuizStep();
}
function collectAnswers() {
  const answers = {};
  $('quiz').querySelectorAll('.question').forEach(q => {
    const id = q.dataset.id;
    if (q.dataset.kind === 'ranking') answers[id] = [...q.querySelectorAll('li')].map(li => +li.dataset.id);
    else if (q.dataset.kind === 'multi') answers[id] = [...q.querySelectorAll('input:checked')].map(i => +i.value);
    else {
      const picked = q.querySelector('input:checked');
      if (picked) answers[id] = +picked.value;
    }
  });
  return answers;
}
function startPractice() {
  practice = true;
  quizStep = 0;
  lastResult = null;
  loadDetail();
}
async function submitQuiz(event) {
  event.preventDefault();
  if (quizStep !== quizPanes().length - 1) return;
  try {
    const payload = {answers: collectAnswers()};
    if (detail.practice) payload.practice = true;
    else {
      if (detail.ask_briefed_by) payload.briefed_by = +$('quiz').briefed_by.value || null;
      if (detail.access_question) payload.access_answer = ($('quiz').querySelector('[name=access_answer]:checked') || {}).value || null;
    }
    const retake = detail.extension_retake && !detail.practice, until = retake ? detail.extension.open.end_date : '';
    lastResult = await api('/api/trainings/' + selected + '/submit', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
    if (retake && lastResult.passed) extensionNote = lastResult.awaiting_approval
      ? `Your access extension until ${dayOnly(until)} is sent once an administrator approves the pass.`
      : `Access extension until ${dayOnly(until)} requested: your end date is changed and the request is sent.`;
    quizStep = 0;
    const failed = !lastResult.passed && !lastResult.practice;
    practice = false;
    await load();
    await loadDetail();
    if (failed) showFailed();
  } catch (e) { $('quizMsg').textContent = e.message; }
}
