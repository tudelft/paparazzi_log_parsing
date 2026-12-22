// The training as a person sees it when not taking the test: the same centred card as the test, with the result
// (passed, waiting for approval, not passed) in a coloured block, what the pass grants, and the actions.
// From training-state.js: TrainingState. From training-dates.js: TrainingDates.
// From training-extension.js: TrainingExtension. From training-reading.js: TrainingReading. From the theme: esc.
window.TrainingResult = (() => {
  const state = TrainingState;
  const {ago, day, exactTime} = TrainingDates;

  const iconHtml = (strokeWidth, shape) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round"
    aria-hidden="true">${shape}</svg>`;
  const ICONS = {
    check: iconHtml(3, '<path stroke-linejoin="round" d="M20 6L9 17l-5-5"/>'),
    clock: iconHtml(2.5, '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    info: iconHtml(2.5, '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  };

  const attemptsText = count => (count === 1 ? 'first attempt' : `${count} attempts`);
  const joined = parts => parts.filter(Boolean).join(' · ');

  // ---- What happened: {kind, icon, label, details, noteHtml}

  function practiceNote({score, total, passed, needed}) {
    const verdict = passed ? 'enough to pass' : `${needed} needed to pass`;
    return `Practice: ${score} / ${total} · ${verdict}. Your pass is unchanged.`;
  }

  function passedOutcome(training, scoreText) {
    const practice = state.lastResult?.practice ? state.lastResult : null;
    return {
      kind: 'passed',
      icon: ICONS.check,
      label: `Passed on ${day(training.passed_at)}`,
      details: joined([attemptsText(training.attempts), scoreText]),
      noteHtml: practice ? practiceNote(practice) : esc(TrainingExtension.note()),
    };
  }

  function waitingOutcome(training, scoreText) {
    const last = state.lastResult;
    const sentAt = training.submitted_at || last?.passed_at;
    const lastScore = last ? `score ${last.score} / ${last.needed}` : '';
    const what = training.type_name ? `The qualification ${esc(training.type_name)} is` : 'It is';
    return {
      kind: 'waiting',
      icon: ICONS.clock,
      label: 'Waiting for approval',
      details: joined([sentAt && `submitted ${day(sentAt)}`, scoreText || lastScore]),
      noteHtml: `You passed. ${what} added once an administrator approves it.`,
    };
  }

  function openNote(questions) {
    const last = state.lastResult;
    if (last && !last.passed) return `Not passed (${last.score} / ${last.needed}). Try again.`;
    return questions.length ? '' : 'No questions yet.';
  }

  function outcomeOf(training, questions) {
    const scoreText = training.pass_score_text ? `score ${training.pass_score_text.replace('/', ' / ')}` : '';
    if (training.passed_at) return passedOutcome(training, scoreText);
    if (training.awaiting_approval) return waitingOutcome(training, scoreText);
    return {
      kind: '',
      icon: ICONS.info,
      label: training.expired_pass ? 'Pass expired' : 'Not passed yet',
      details: training.attempts ? `${attemptsText(training.attempts)} so far` : '',
      noteHtml: openNote(questions),
    };
  }

  // ---- What the pass grants: [name, html] per row

  function validityRow(training) {
    if (!training.type_name) return null;
    if (training.passed_at) {
      if (!training.valid_until) return ['Valid until', 'No end date'];
      return ['Valid until',
        `${esc(day(training.valid_until))} <span class="mute">(the training opens again after that)</span>`];
    }
    return training.valid_days ? ['Valid for', `${training.valid_days} days after a pass`] : null;
  }

  function rowsOf(training) {
    return [
      training.type_name && ['Qualification', esc(training.type_name)],
      validityRow(training),
      training.briefed_by_name && ['Briefed by', esc(training.briefed_by_name)],
      ...(training.passed_at ? TrainingExtension.rows(training) : []),
    ].filter(Boolean);
  }

  // ---- Drawing

  function actionsHtml(training, questions) {
    const canPractice = training.passed_at && (questions.length || training.total_points);
    return [
      training.passed_at && training.extension && `<button type="button" class="sec" onclick="TrainingExtension.open()"
        title="Ask for access until a later expected end date">Request extension…</button>`,
      TrainingReading.isIn(training)
        && '<button type="button" class="sec" onclick="TrainingReading.open()">Reading material</button>',
      canPractice && `<button type="button" class="sec" onclick="TrainingQuiz.startPractice()"
        title="Answer the questions again; the result changes nothing">Practice again</button>`,
    ].filter(Boolean).join('');
  }

  function outcomeHtml(training, {kind, icon, label, details}) {
    const passedAt = training.passed_at;
    const tip = passedAt ? `Passed ${exactTime(passedAt)} (${ago(passedAt)})` : '';
    return `<div class="t-result ${kind}" title="${esc(tip)}">${icon}
      <div><strong>${esc(label)}</strong>${details ? `<div class="t-sub">${esc(details)}</div>` : ''}</div></div>`;
  }

  const rowHtml = ([name, valueHtml]) => `<span class="mute">${name}</span><span>${valueHtml}</span>`;

  function html(training, questions) {
    const outcome = outcomeOf(training, questions);
    const rows = rowsOf(training);
    const actions = actionsHtml(training, questions);
    return `<div class="quiz-shell"><div class="quiz-card">
      <div class="quiz-head"><h2 title="${esc(training.name)}">${esc(training.name)}</h2></div>
      ${training.description ? `<p class="t-desc">${esc(training.description)}</p>` : ''}
      ${outcomeHtml(training, outcome)}
      ${outcome.noteHtml ? `<p class="mute" role="status" style="margin:10px 0 0">${outcome.noteHtml}</p>` : ''}
      ${rows.length ? `<div class="t-kv">${rows.map(rowHtml).join('')}</div>` : ''}
      ${actions ? `<div class="t-actions">${actions}</div>` : ''}</div></div>`;
  }

  return {html};
})();
