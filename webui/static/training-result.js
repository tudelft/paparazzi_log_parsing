// The result of a training as the person sees it.
const ICON = {
  check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>',
  clock: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
};
// The training as a person sees it when not taking the test: the same centred card as the test, with the result
// (passed / waiting for approval / not passed) in a coloured block, what the pass grants, and the actions.
function resultCard(t, questions) {
  let kind = '', icon = ICON.info, label, sub = '', note = '';
  const score = t.pass_score_text ? 'score ' + t.pass_score_text.replace('/', ' / ') : '';
  if (t.passed_at) {
    kind = 'passed'; icon = ICON.check; label = 'Passed on ' + day(t.passed_at);
    sub = [attemptsText(t.attempts), score].filter(Boolean).join(' · ');
    if (lastResult && lastResult.practice) note = `Practice: ${lastResult.score} / ${lastResult.total}${lastResult.passed ? ' · enough to pass' : ` · ${lastResult.needed} needed to pass`}. Your pass is unchanged.`;
  } else if (t.awaiting_approval) {
    kind = 'waiting'; icon = ICON.clock; label = 'Waiting for approval';
    const sent = t.submitted_at || (lastResult && lastResult.passed_at) || '';
    sub = [sent ? 'submitted ' + day(sent) : '', score || (lastResult ? `score ${lastResult.score} / ${lastResult.needed}` : '')].filter(Boolean).join(' · ');
    note = `You passed. ${t.type_name ? 'The qualification ' + esc(t.type_name) + ' is' : 'It is'} added once an administrator approves it.`;
  } else {
    label = t.expired_pass ? 'Pass expired' : 'Not passed yet';
    sub = t.attempts ? attemptsText(t.attempts) + ' so far' : '';
    if (lastResult && !lastResult.passed) note = `Not passed (${lastResult.score} / ${lastResult.needed}). Try again.`;
    else if (!questions.length) note = 'No questions yet.';
  }
  const rows = [];
  if (t.type_name) rows.push(['Qualification', esc(t.type_name)]);
  if (t.passed_at && t.type_name) rows.push(['Valid until', t.valid_until ? `${esc(day(t.valid_until))} <span class="mute">(the training opens again after that)</span>` : 'No end date']);
  else if (t.type_name && t.valid_days) rows.push(['Valid for', `${t.valid_days} days after a pass`]);
  if (t.briefed_by_name) rows.push(['Briefed by', esc(t.briefed_by_name)]);
  const ext = t.passed_at && t.extension;
  if (ext) rows.push(['Access until', `${esc(dayOnly(ext.end_date) || '—')} <span class="mute">(your expected end date)</span>`]);
  if (ext && ext.open && ext.open.status === 'pending') rows.push(['Extension', `until ${esc(dayOnly(ext.open.end_date))} · waiting for approval · <a href="#" onclick="withdrawExtension();return false">Withdraw</a>`]);
  if (t.passed_at && extensionNote && !(lastResult && lastResult.practice)) note = esc(extensionNote);
  const actions = [ext ? '<button type="button" class="sec" onclick="openExtension()" title="Ask for access until a later expected end date">Request extension…</button>' : '',
    hasReading(t) ? '<button type="button" class="sec" onclick="openReading(false)">Reading material</button>' : '',
    t.passed_at && (questions.length || t.total_points) ? '<button type="button" class="sec" onclick="startPractice()" title="Answer the questions again; the result changes nothing">Practice again</button>' : ''].join('');
  return `<div class="quiz-shell"><div class="quiz-card">
    <div class="quiz-head"><h2 title="${esc(t.name)}">${esc(t.name)}</h2></div>
    ${t.description ? `<p class="t-desc">${esc(t.description)}</p>` : ''}
    <div class="t-result ${kind}" title="${t.passed_at ? esc('Passed ' + fmt(t.passed_at) + ' (' + ago(t.passed_at) + ')') : ''}">${icon}<div><strong>${esc(label)}</strong>${sub ? `<div class="t-sub">${esc(sub)}</div>` : ''}</div></div>
    ${note ? `<p class="mute" role="status" style="margin:10px 0 0">${note}</p>` : ''}
    ${rows.length ? `<div class="t-kv">${rows.map(([k, v]) => `<span class="mute">${k}</span><span>${v}</span>`).join('')}</div>` : ''}
    ${actions ? `<div class="t-actions">${actions}</div>` : ''}</div></div>`;
}
