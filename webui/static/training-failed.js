// The dialog after a failed attempt.
// A failed attempt: say so in a dialog and offer a fresh start (the quiz behind it is already reset).
function showFailed() {
  const r = lastResult, n = detail.attempts;
  $('failText').textContent = `You scored ${r.score} of ${r.total} point${r.total === 1 ? '' : 's'}; ${r.needed} ${r.needed === 1 ? 'is' : 'are'} needed to pass.`
    + ` Your answers were not saved, so the test starts again from the first question.${n ? ` Attempts so far: ${n}.` : ''}`;
  $('failDialog').showModal();
}
function retryQuiz() {
  $('failDialog').close();
  const first = $('quiz') && $('quiz').querySelector('.question:not([hidden]) input, .question:not([hidden]) li');
  if (first) first.focus();
}
function leaveQuiz() {
  $('failDialog').close();
  selected = 0; editTab = 'training'; passCount = null;
  window.viewState.save(true);
  show();
}
