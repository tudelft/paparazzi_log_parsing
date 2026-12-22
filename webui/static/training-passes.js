// The Passes tab (administrators).
function formatPassAnswers(answers) {
  if (!answers || !detail || !detail.questions) return '';
  // only the questions this pass answered: questions replaced since then (replace-import) are left out
  const answered = detail.questions.filter(q => (answers[q.id] ?? answers[String(q.id)]) !== undefined);
  if (!answered.length) return '<div class="mute">Answered questions that have since been replaced.</div>';
  return answered.map(q => {
    const raw = answers[q.id] ?? answers[String(q.id)];
    let picked = '';
    if (q.kind === 'ranking' && Array.isArray(raw)) {
      picked = raw.map(id => (q.choices.find(c => c.id === id) || {}).label || id).join(' → ');
    } else if (q.kind === 'multi' && Array.isArray(raw)) {
      picked = raw.map(id => (q.choices.find(c => c.id === id) || {}).label || id).join(', ');
    } else {
      const choice = q.choices.find(c => c.id === raw);
      picked = choice ? choice.label : (raw == null ? '—' : String(raw));
    }
    return `<div title="${esc(q.prompt)}"><span class="mute">${esc(q.prompt)}</span><br>${esc(picked)}</div>`;
  }).join('');
}
async function loadResults() {
  const box = $('results');  // absent on the Training tab: then only the count on the Passes tab is updated
  try {
    const d = await api('/api/admin/trainings/' + selected + '/results');
    if (!box || !box.isConnected) { passCount = d.results.length; paintEditTabs(); return; }
    const showBriefer = detail.ask_briefed_by || d.results.some(r => r.briefed_by_name);
    const cols = 4 + (showBriefer ? 1 : 0);
    passCount = d.results.length;
    paintEditTabs();
    box.innerHTML = d.results.length
      ? `<table><thead><tr><th>Person</th>${showBriefer ? '<th>Briefed by</th>' : ''}<th>Attempts</th><th>Passed</th><th></th></tr></thead><tbody>${
          d.results.map(r => {
            const focus = passUser === r.user_id;
            return `<tr id="pass-user-${r.user_id}"${focus ? ' style="outline:2px solid var(--acc);outline-offset:-2px"' : ''}>
              <td title="${esc(r.person)}">${esc(r.person)}</td>${
              showBriefer ? `<td title="${esc(r.briefed_by_name || '')}">${esc(r.briefed_by_name || '')}</td>` : ''
            }<td>${r.attempts}</td><td>${fmt(r.passed_at)}${r.current ? '' : ' · expired'}</td>
              <td>${r.current ? `<button type="button" class="sec" onclick="resetProgress(${r.user_id})">Reset</button>` : ''}</td></tr>
              ${focus && r.answers ? `<tr><td colspan="${cols}">${formatPassAnswers(r.answers)}</td></tr>` : ''}`;
          }).join('')
        }</tbody></table>`
      : '<p class="mute">No passes yet.</p>';
    if (passUser) {
      const row = document.getElementById('pass-user-' + passUser);
      if (row) row.scrollIntoView({block: 'nearest'});
    }
  } catch (e) { if (box) box.textContent = e.message; }
}
async function resetProgress(userId) {
  if (!await askConfirm('Reset pass', 'Clear this pass so the person can take the training again? The linked qualification is withdrawn.', 'Reset pass')) return;
  try {
    await api(`/api/admin/trainings/${selected}/progress/${userId}`, {method: 'DELETE'});
    await loadDetail();
  } catch (e) { $('err').textContent = e.message; }
}
