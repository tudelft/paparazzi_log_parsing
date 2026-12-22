// A small confirmation dialog instead of the browser's confirm().
// From training-state.js: $.
window.TrainingConfirm = (() => {
  // Gives true on OK
  function ask(title, text, okLabel, {isDanger = true} = {}) {
    const dialog = $('confirmDialog');
    $('confirmTitle').textContent = title;
    $('confirmText').textContent = text;
    $('confirmOk').textContent = okLabel;
    $('confirmOk').className = isDanger ? 'danger' : 'primary';
    dialog.returnValue = '';
    dialog.showModal();
    $('confirmOk').focus();
    return new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), {once: true});
    });
  }

  return {ask};
})();
