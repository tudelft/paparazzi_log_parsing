// The two dialogs of edit-*.js: Edit <item> and a small one for its rare actions.
window.EditFrame = (() => {
  const $ = id => document.getElementById(id);
  const escKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.close(); } };
  // ---- the two dialogs: Edit <item> and a small one for its rare actions ----
  function mount() {
    if ($('edDialog')) return;
    document.body.insertAdjacentHTML('beforeend', `
  <dialog class="entry-dialog" id="edDialog" aria-labelledby="edTitle">
    <div class="dialog-header"><h2 id="edTitle"></h2>
      <span class="menu-wrap" id="edMoreWrap" hidden><button type="button" class="sec" id="edMoreBtn" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="Rare actions">⋯</button>
        <div class="menu-pop" id="edMoreMenu" role="menu" hidden></div></span>
      <button type="button" id="edClose">Close</button></div>
    <form id="edForm" class="dialog-fields" novalidate>
      <p class="mute" id="edWhat" style="margin:0"></p>
      <div id="edFields"></div>
      <p class="dialog-error" id="edError" role="alert"></p>
      <div class="row"><button type="submit" class="primary" id="edSave">Save</button> <button type="button" class="sec" id="edCancel">Cancel</button>
        <button type="button" class="danger" id="edDelete" hidden style="margin-left:auto">Delete…</button></div>
    </form>
  </dialog>
  <dialog class="entry-dialog" id="edAct" aria-labelledby="edActTitle" style="width:min(460px,calc(100% - 32px))">
    <div class="dialog-header"><h2 id="edActTitle"></h2><button type="button" id="edActClose">Close</button></div>
    <form id="edActForm" class="dialog-fields">
      <div id="edActBody"></div>
      <p class="dialog-error" id="edActError" role="alert"></p>
      <div class="row"><button type="submit" class="primary" id="edActOk">OK</button> <button type="button" class="sec" id="edActCancel">Cancel</button></div>
    </form>
  </dialog>
  <datalist id="edPeopleNames"></datalist><datalist id="edManagerNames"></datalist>`);
    for (const d of ['edDialog', 'edAct']) $(d).addEventListener('keydown', escKey);
    $('edClose').onclick = $('edCancel').onclick = () => $('edDialog').close();
    $('edActClose').onclick = $('edActCancel').onclick = () => $('edAct').close();
    $('edMoreBtn').onclick = e => {
      e.stopPropagation();
      const open = $('edMoreMenu').hidden;
      $('edMoreMenu').hidden = !open;
      $('edMoreBtn').setAttribute('aria-expanded', String(open));
      if (open) $('edMoreMenu').querySelector('button')?.focus();
    };
    const closeMore = () => { $('edMoreMenu').hidden = true; $('edMoreBtn').setAttribute('aria-expanded', 'false'); };
    $('edDialog').addEventListener('click', e => { if (!e.target.closest('#edMoreWrap')) closeMore(); });
    $('edDialog').addEventListener('close', closeMore);
  }
  // The dialog: title, a line under it, the fields; save(out) returns the number of failed changes (out(key): the
  // error element of a field). more: [[label, run, danger]] in ⋯; remove: Delete… at the end of the buttons.
  function editDialog({title, what = '', fields, save, focus, remove, more = [], after, closed}) {
    mount();
    $('edDialog').onclose = closed || null;
    $('edDelete').hidden = !remove;
    $('edDelete').onclick = () => { $('edDialog').close(); remove(); };
    $('edMoreWrap').hidden = !more.length;
    $('edMoreMenu').innerHTML = more.map(([label, , danger], i) =>
      `<button type="button" class="ext-item${danger ? ' danger-item' : ''}" role="menuitem" data-more="${i}">${esc(label)}</button>`).join('');
    $('edMoreMenu').onclick = e => {
      const b = e.target.closest('[data-more]');
      if (!b) return;
      $('edDialog').close();
      more[+b.dataset.more][1]();
    };
    $('edTitle').textContent = title;
    $('edWhat').textContent = what;
    $('edWhat').hidden = !what;
    $('edFields').innerHTML = fields;
    $('edError').textContent = '';
    $('edDialog').style.width = '';
    $('edForm').onsubmit = async event => {
      event.preventDefault();
      if (!$('edForm').reportValidity()) return;
      $('edFields').querySelectorAll('[data-error]').forEach(el => { el.textContent = ''; });
      $('edError').textContent = '';
      $('edSave').disabled = true;
      try {
        const failed = await save(key => $('edFields').querySelector(`[data-error="${key}"]`) || $('edError'));
        if (failed) { $('edError').textContent ||= `${failed} change${failed > 1 ? 's were' : ' was'} not saved; see above.`; return; }
        $('edDialog').close();
      } finally { $('edSave').disabled = false; }
    };
    if (after) after();
    if (!$('edDialog').open) $('edDialog').showModal();
    const target = focus && $('edFields').querySelector(`[name="${focus}"], #${CSS.escape(focus)}`);
    (target || $('edFields').querySelector('input, select, textarea'))?.focus();
  }
  // A rare action: a small dialog; OK runs run(out) and closes when it returns true.
  function actDialog(title, body, okLabel, run, danger) {
    mount();
    $('edActTitle').textContent = title;
    $('edActBody').innerHTML = body;
    $('edActError').textContent = '';
    $('edActOk').textContent = okLabel;
    $('edActOk').className = danger ? 'danger' : 'primary';
    $('edActForm').onsubmit = async event => {
      event.preventDefault();
      $('edActOk').disabled = true;
      try { if (await run($('edActError'))) $('edAct').close(); } finally { $('edActOk').disabled = false; }
    };
    $('edAct').showModal();
    $('edActBody').querySelector('input, select')?.focus();
  }
  const field = (key, label, control, wide) =>
    `<label class="field${wide ? ' wide' : ''}">${label}${control}<span class="field-error" data-error="${key}"></span></label>`;
  const val = name => $('edFields').querySelector(`[name=${name}]`);
  const done = (opts, key) => { try { opts[key]?.(); } catch (e) { console.error(e); } };
  return {mount, editDialog, actDialog, field, val, done};
})();
