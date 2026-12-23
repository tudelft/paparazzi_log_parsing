// A small dialog instead of confirm() and alert().
// From logs-state.js: $.
window.LogsAskDialog = (() => {
  function open({title, text, okLabel = '', isDanger = false, needsReason = false}) {
    $('askTitle').textContent = title;
    $('askText').textContent = text;
    $('askReasonLabel').hidden = !needsReason;
    $('askReason').value = '';
    $('askOk').hidden = !okLabel;
    $('askOk').textContent = okLabel;
    $('askOk').className = isDanger ? 'danger' : 'primary';
    $('askCancel').hidden = !okLabel;  // a message has the Close at the top
    $('askDialog').returnValue = '';
    $('askDialog').showModal();
  }

  // True after a click on the button with okLabel
  function ask(question) {
    open(question);
    return new Promise(resolve => {
      const answer = () => resolve($('askDialog').returnValue === 'yes');
      $('askDialog').addEventListener('close', answer, {once: true});
    });
  }

  // A message with only Close
  const tell = (title, text) => open({title, text});

  // What was filled in after ask() with needsReason
  const reason = () => $('askReason').value.trim();

  return {ask, reason, tell};
})();
