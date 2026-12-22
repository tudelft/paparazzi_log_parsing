// The small dialog of a rare action: a title, HTML body and OK button. run(errorElement) does the action and returns
// true to close the dialog. Without okLabel the dialog only explains (Cancel closes it); danger makes OK red.
// The elements keep their ids (actDialog, actBody, ...) so a page can read the fields or widen the dialog.
window.actDialog = function (title, body, okLabel, run, danger) {
  const $ = id => document.getElementById(id);
  if (!$('actForm')) {
    document.body.insertAdjacentHTML('beforeend', `
<dialog class="entry-dialog" id="actDialog" aria-labelledby="actTitle">
  <div class="dialog-header"><h2 id="actTitle"></h2><button type="button" data-close>Close</button></div>
  <form id="actForm" class="dialog-fields">
    <div id="actBody"></div>
    <p class="dialog-error" id="actError" role="alert"></p>
    <div class="row"><button type="submit" class="primary" id="actOk">OK</button> <button type="button" class="sec" data-close>Cancel</button></div>
  </form>
</dialog>`);
    const dialog = $('actDialog');
    dialog.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); dialog.close(); } });
    dialog.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => dialog.close(); });
  }
  $('actDialog').style.width = 'min(460px,calc(100% - 32px))';  // a page may widen it after this call
  $('actTitle').textContent = title;
  $('actBody').innerHTML = body;
  $('actError').textContent = '';
  $('actOk').textContent = okLabel || '';
  $('actOk').hidden = !okLabel;
  $('actOk').className = danger ? 'danger' : 'primary';
  $('actForm').onsubmit = async event => {
    event.preventDefault();
    $('actOk').disabled = true;
    try { if (await run($('actError'))) $('actDialog').close(); } finally { $('actOk').disabled = false; }
  };
  $('actDialog').showModal();
  $('actBody').querySelector('input, select')?.focus();
};
