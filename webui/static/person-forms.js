// The two small dialogs over Edit person, filled by the other person-*.js files: Edit … (openEdit) with fields and
// Save, and a question of the ⋯ menu (ask) with OK. Also the HTML of a field in them and of a value on the tabs.
// From person-*.js: PersonState, PersonAutofill.
window.PersonForms = (() => {
  const $ = id => document.getElementById(id);
  const ESCAPE_CLOSES = `onkeydown="if(event.key==='Escape'){event.preventDefault();this.close();}"`;
  const NO_VALUE = '<span class="mute">—</span>';

  document.body.insertAdjacentHTML('beforeend', `
    <dialog class="entry-dialog" id="pdEditDialog" aria-labelledby="pdEditTitle" ${ESCAPE_CLOSES}>
      <div class="dialog-header"><h2 id="pdEditTitle"></h2>
        <button type="button" onclick="this.closest('dialog').close()">Close</button></div>
      <form id="pdEditForm" class="dialog-fields">
        <p class="mute" id="pdEditWhat" style="margin:0"></p>
        <div id="pdEditFields"></div>
        <p class="dialog-error" id="pdEditError" role="alert"></p>
        <div class="row"><button type="submit" class="primary" id="pdEditSave">Save</button>
          <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
      </form>
    </dialog>
    <dialog class="entry-dialog" id="pdActDialog" aria-labelledby="pdActTitle"
      style="width:min(460px,calc(100% - 32px))" ${ESCAPE_CLOSES}>
      <div class="dialog-header"><h2 id="pdActTitle"></h2>
        <button type="button" onclick="this.closest('dialog').close()">Close</button></div>
      <form id="pdActForm" class="dialog-fields">
        <div id="pdActBody"></div>
        <p class="dialog-error" id="pdActError" role="alert"></p>
        <div class="row"><button type="submit" class="primary" id="pdActOk">OK</button>
          <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
      </form>
    </dialog>`);
  PersonAutofill.off($('pdEditForm'));
  PersonAutofill.off($('pdActForm'));

  // ---- A question; run(errorBox) does it after OK, true closes the dialog

  function ask(title, bodyHtml, okLabel, run) {
    $('pdActTitle').textContent = title;
    $('pdActBody').innerHTML = `<p style="margin:0">${bodyHtml}</p>`;
    $('pdActError').textContent = '';
    $('pdActOk').textContent = okLabel;
    $('pdActForm').onsubmit = async event => {
      event.preventDefault();
      $('pdActOk').disabled = true;
      try {
        if (await run($('pdActError'))) $('pdActDialog').close();
      } finally {
        $('pdActOk').disabled = false;
      }
    };
    $('pdActDialog').showModal();
  }

  // ---- The Edit dialog; an error stays at its field and keeps the dialog open

  const control = name => $('pdEditFields').querySelector(`[name="${name}"]`);
  const errorBox = key => $('pdEditFields').querySelector(`[data-error="${key}"]`) || $('pdEditError');

  function clearErrors() {
    for (const box of $('pdEditFields').querySelectorAll('[data-error]')) box.textContent = '';
    $('pdEditError').textContent = '';
  }

  // save() sends what changed and gives the number of changes that failed; focus: the name or id of a field
  function openEdit({title, hint, fields, save, focus}) {
    $('pdEditTitle').textContent = title;
    $('pdEditWhat').textContent = hint;
    $('pdEditFields').innerHTML = fields;
    PersonAutofill.off($('pdEditFields'));
    const undoAutofill = PersonAutofill.watch($('pdEditFields'), () => $('pdEditDialog').open);
    $('pdEditError').textContent = '';
    $('pdEditForm').onsubmit = async event => {
      event.preventDefault();
      undoAutofill();
      clearErrors();
      $('pdEditSave').disabled = true;
      try {
        await finish(await save());
      } finally {
        $('pdEditSave').disabled = false;
      }
    };
    $('pdEditDialog').showModal();
    const focused = focus && $('pdEditFields').querySelector(`[name="${focus}"], #${focus}`);
    (focused || $('pdEditFields').querySelector('input, select, textarea'))?.focus();
  }

  async function finish(failed) {
    const changes = failed > 1 ? 'changes were' : 'change was';
    if (failed) $('pdEditError').textContent = `${failed} ${changes} not saved; see above.`;
    else $('pdEditDialog').close();
    await PersonState.reload();
  }

  // [key of the field with the error, method, url, body] one after the other; the number that failed
  async function sendAll(requests) {
    let failed = 0;
    for (const [key, method, url, body] of requests) {
      if (!await PersonState.send(method, url, body, errorBox(key))) failed++;
    }
    return failed;
  }

  // ---- HTML

  const fieldHtml = (key, label, controlHtml) =>
    `<label class="field">${label}${controlHtml}<span class="field-error" data-error="${key}"></span></label>`;

  // A line of a tab; a click on it opens the Edit dialog at that field (person-panel.js)
  function editRowHtml(key, label, valueHtml) {
    const opens = `data-edit-field="${key}" title="Click to change"`;
    // nothing between the two: a space would show on pages without the .kv grid (Aircraft, Projects)
    return `<span class="mute edit-key" ${opens}>${label}</span>`
      + `<span class="edit-val" ${opens}>${valueHtml || NO_VALUE}</span>`;
  }

  const plainRowHtml = (label, valueHtml) => `<span class="mute">${label}</span><span>${valueHtml || NO_VALUE}</span>`;

  return {ESCAPE_CLOSES, ask, control, editRowHtml, errorBox, fieldHtml, openEdit, plainRowHtml, sendAll};
})();
