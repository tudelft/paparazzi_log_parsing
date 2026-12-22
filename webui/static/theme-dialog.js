// The small dialog of a rare action: a title, HTML body and OK button. run(errorElement) does the action and returns
// true to close the dialog. Without okLabel the dialog only explains (Cancel closes it); danger makes OK red.
// The elements keep their ids (actDialog, actBody, ...) so a page can read the fields or widen the dialog.
(() => {
  const DIALOG = `
<dialog class="entry-dialog" id="actDialog" aria-labelledby="actTitle">
  <div class="dialog-header"><h2 id="actTitle"></h2><button type="button" data-close>Close</button></div>
  <form id="actForm" class="dialog-fields">
    <div id="actBody"></div>
    <p class="dialog-error" id="actError" role="alert"></p>
    <div class="row">
      <button type="submit" class="primary" id="actOk">OK</button>
      <button type="button" class="sec" data-close>Cancel</button>
    </div>
  </form>
</dialog>`;
  const byId = id => document.getElementById(id);

  function createDialog() {
    document.body.insertAdjacentHTML('beforeend', DIALOG);
    const dialog = byId('actDialog');
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      dialog.close();
    });
    for (const button of dialog.querySelectorAll('[data-close]')) button.onclick = () => dialog.close();
  }

  window.actDialog = function (title, body, okLabel, run, danger) {
    if (!byId('actForm')) createDialog();
    const dialog = byId('actDialog');
    const ok = byId('actOk');
    dialog.style.width = 'min(460px,calc(100% - 32px))';  // a page may widen it after this call
    byId('actTitle').textContent = title;
    byId('actBody').innerHTML = body;
    byId('actError').textContent = '';
    ok.textContent = okLabel || '';
    ok.hidden = !okLabel;
    ok.className = danger ? 'danger' : 'primary';
    byId('actForm').onsubmit = async event => {
      event.preventDefault();
      ok.disabled = true;
      try {
        if (await run(byId('actError'))) dialog.close();
      } finally {
        ok.disabled = false;
      }
    };
    dialog.showModal();
    byId('actBody').querySelector('input, select')?.focus();
  };
})();
