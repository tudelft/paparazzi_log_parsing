// The confirmation dialog.
// A small confirmation dialog instead of the browser's confirm(): resolves true on OK.
function askConfirm(title, text, okLabel, danger = true) {
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmOk').textContent = okLabel;
  $('confirmOk').className = danger ? 'danger' : 'primary';
  $('confirmDialog').returnValue = '';
  $('confirmDialog').showModal();
  $('confirmOk').focus();
  return new Promise(resolve => $('confirmDialog').addEventListener('close', () => resolve($('confirmDialog').returnValue === 'yes'), {once: true}));
}
