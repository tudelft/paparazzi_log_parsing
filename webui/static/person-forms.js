(function () {
  const $ = id => document.getElementById(id);
  // One small dialog for the ⋯ actions; OK runs the action (true closes it).
  function actDialog(title, body, okLabel, run) {
    $('pdActTitle').textContent = title;
    $('pdActBody').innerHTML = body;
    $('pdActError').textContent = '';
    $('pdActOk').textContent = okLabel;
    $('pdActForm').onsubmit = async event => {
      event.preventDefault();
      $('pdActOk').disabled = true;
      try { if (await run($('pdActError'))) $('pdActDialog').close(); } finally { $('pdActOk').disabled = false; }
    };
    $('pdActDialog').showModal();
    $('pdActBody').querySelector('input, select')?.focus();
  }

  // The Edit dialog: fields, then Save sends what changed; an error stays at its field and keeps the dialog open.
  // Password managers (LastPass, 1Password, Bitwarden, Dashlane) take a Username field for a sign-in form and fill in
  // the administrator's own login; these dialogs edit other people, so they are told to leave the fields alone. LastPass
  // ignores its own data-lpignore marker, but skips search fields: plain text fields become type=search (same look).
  function noAutofill(root) {
    root.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden])').forEach(input => {
      if (input.type === 'text') input.type = 'search';
      input.autocomplete = 'off';
      for (const [k, v] of [['data-lpignore', 'true'], ['data-1p-ignore', ''], ['data-bwignore', ''], ['data-form-type', 'other']])
        input.setAttribute(k, v);
    });
  }
  // LastPass still fills in the administrator's own username (it goes by the label, whatever the markers and type).
  // What a person types or pastes is a trusted input event, a password manager's fill is not: a field nobody typed in
  // goes back to the value the dialog opened with (its value attribute), on screen and before Save.
  let autofillTimer = 0;
  function undoAutofill(root) {
    const fields = [...root.querySelectorAll('input[type=search], input[type=email], input[type=text]')];
    fields.forEach(input => input.addEventListener('input', event => { if (event.isTrusted) input.dataset.typed = '1'; }));
    const undo = () => fields.forEach(input => {
      if (!input.dataset.typed && input.value !== input.defaultValue) input.value = input.defaultValue;
    });
    clearInterval(autofillTimer);
    autofillTimer = setInterval(() => { if ($('pdEditDialog').open) undo(); else clearInterval(autofillTimer); }, 200);
    return undo;
  }
  function editDialog(title, what, fields, save, focus) {
    $('pdEditTitle').textContent = title;
    $('pdEditWhat').textContent = what;
    $('pdEditFields').innerHTML = fields;
    noAutofill($('pdEditFields'));
    const undo = undoAutofill($('pdEditFields'));
    $('pdEditError').textContent = '';
    $('pdEditForm').onsubmit = async event => {
      event.preventDefault();
      undo();
      $('pdEditFields').querySelectorAll('[data-error]').forEach(el => { el.textContent = ''; });
      $('pdEditError').textContent = '';
      $('pdEditSave').disabled = true;
      try {
        const failed = await save(key => $('pdEditFields').querySelector(`[data-error="${key}"]`) || $('pdEditError'));
        if (failed) { $('pdEditError').textContent = `${failed} change${failed > 1 ? 's were' : ' was'} not saved; see above.`; await PD.load(); return; }
        $('pdEditDialog').close();
        await PD.load();
      } finally { $('pdEditSave').disabled = false; }
    };
    $('pdEditDialog').showModal();
    const target = focus && $('pdEditFields').querySelector(`[name="${focus}"], #${focus}`);
    (target || $('pdEditFields').querySelector('input, select, textarea'))?.focus();
  }
  const field = (key, label, control, wide) => `<label class="field${wide ? ' wide' : ''}">${label}${control}<span class="field-error" data-error="${key}"></span></label>`;
  const val = name => $('pdEditFields').querySelector(`[name=${name}]`);

  ['pdEditForm', 'pdActForm'].forEach(id => noAutofill($(id)));
  document.querySelectorAll('#mergeDialog form, #ssoDialog form').forEach(noAutofill);
  Object.assign(PD, {actDialog, editDialog, field, noAutofill, val});
})();
