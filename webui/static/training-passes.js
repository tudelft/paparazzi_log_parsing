// The Passes tab (administrators): everyone who passed, with Reset. The approval queue links to one person's pass
// (pass_user=), which then shows its answers. Also loads the number on the tab.
// From training-state.js: TrainingState, $. From training-confirm.js: TrainingConfirm.
// From training-dates.js: TrainingDates. From training-detail.js: TrainingDetail.
// From training-editor.js: TrainingEditor. From the theme: api, esc.
window.TrainingPasses = (() => {
  const state = TrainingState;

  // ---- The answers of one pass: {question id: choice id, or a list of them}

  function answerText({kind, choices}, answer) {
    const labelOf = id => choices.find(choice => choice.id === id)?.label;
    if (Array.isArray(answer) && kind !== 'single') {
      return answer.map(id => labelOf(id) || id).join(kind === 'ranking' ? ' → ' : ', ');
    }
    return labelOf(answer) ?? (answer === null ? '—' : String(answer));
  }

  function answersHtml(answers) {
    // Questions replaced since then (replace-import) are left out
    const answered = (state.training.questions || []).filter(question => answers[question.id] !== undefined);
    if (!answered.length) return '<div class="mute">Answered questions that have since been replaced.</div>';
    return answered.map(question => `<div title="${esc(question.prompt)}">
      <span class="mute">${esc(question.prompt)}</span><br>${esc(answerText(question, answers[question.id]))}</div>`)
      .join('');
  }

  // ---- The table

  const OUTLINE = ' style="outline:2px solid var(--acc);outline-offset:-2px"';

  function rowHtml(pass, showsBriefer) {
    const {user_id: userId, person, attempts, current: isCurrent, answers} = pass;
    const briefer = esc(pass.briefed_by_name || '');
    const isPointedOut = state.passUserId === userId;
    const columnCount = showsBriefer ? 5 : 4;
    const reset =
      `<button type="button" class="sec" onclick="TrainingPasses.reset(${userId})">Reset</button>`;
    return `<tr id="pass-user-${userId}"${isPointedOut ? OUTLINE : ''}>
        <td title="${esc(person)}">${esc(person)}</td>${showsBriefer ? `<td title="${briefer}">${briefer}</td>` : ''}
        <td>${attempts}</td><td>${TrainingDates.exactTime(pass.passed_at)}${isCurrent ? '' : ' · expired'}</td>
        <td>${isCurrent ? reset : ''}</td></tr>
      ${isPointedOut && answers ? `<tr><td colspan="${columnCount}">${answersHtml(answers)}</td></tr>` : ''}`;
  }

  function tableHtml(passes) {
    if (!passes.length) return '<p class="mute">No passes yet.</p>';
    const showsBriefer = state.training.ask_briefed_by || passes.some(pass => pass.briefed_by_name);
    return `<table><thead><tr><th>Person</th>${showsBriefer ? '<th>Briefed by</th>' : ''}<th>Attempts</th>
      <th>Passed</th><th></th></tr></thead>
      <tbody>${passes.map(pass => rowHtml(pass, showsBriefer)).join('')}</tbody></table>`;
  }

  async function load() {
    const box = $('results');  // absent on the Training tab: only the number on the tab is needed then
    try {
      const {results: passes} = await api(`/api/admin/trainings/${state.trainingId}/results`);
      state.passCount = passes.length;
      TrainingEditor.paintTabs();
      if (!box?.isConnected) return;
      box.innerHTML = tableHtml(passes);
      if (state.passUserId) $(`pass-user-${state.passUserId}`)?.scrollIntoView({block: 'nearest'});
    } catch (error) {
      if (box) box.textContent = error.message;
    }
  }

  async function reset(userId) {
    if (!await TrainingConfirm.ask('Reset pass',
      'Clear this pass so the person can take the training again? The linked qualification is withdrawn.',
      'Reset pass')) return;
    try {
      await api(`/api/admin/trainings/${state.trainingId}/progress/${userId}`, {method: 'DELETE'});
      await TrainingDetail.load();
    } catch (error) {
      state.showError(error.message);
    }
  }

  return {load, reset};
})();
