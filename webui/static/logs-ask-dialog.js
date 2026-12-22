// A small dialog instead of confirm()/alert(): resolves true on OK (okLabel empty: a message with only Close).
function ask(title, text, okLabel, danger = false, reason = false) {
  $('askTitle').textContent = title;
  $('askText').textContent = text;
  $('askReasonLabel').hidden = !reason;
  $('askReason').value = '';
  $('askOk').hidden = !okLabel;
  $('askOk').textContent = okLabel || '';
  $('askOk').className = danger ? 'danger' : 'primary';
  $('askCancel').textContent = okLabel ? 'Cancel' : 'Close';
  $('askDialog').returnValue = '';
  $('askDialog').showModal();
  return new Promise(resolve => $('askDialog').addEventListener('close', () => resolve($('askDialog').returnValue === 'yes'), {once: true}));
}
