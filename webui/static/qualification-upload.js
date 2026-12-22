// The Add qualification dialog of the qualifications panel (qualifications.js): the chosen type decides which fields
// show, and the chosen evidence fills them.
// From qualification-covers.js: QualificationCovers. From qualification-evidence.js: QualificationEvidence.
// From the theme: esc, typeOptions.
window.QualificationUpload = (() => {
  const optionHtml = type =>
    `<option value="${type.id}">${esc(type.name)}${type.internal ? ' (internal)' : ''}</option>`;

  function formHtml(types) {
    return `<form data-submit>
      <label class="field">Qualification
        <select name="type_id" required>${window.typeOptions(types, optionHtml)}</select></label>
      <p class="mute" data-type-desc style="margin:-4px 0 0;font-size:12px"></p>
      <label class="field" data-field="valid_from">Valid from <input type="date" name="valid_from"></label>
      <label class="field" data-field="valid_until">Valid until <input type="date" name="valid_until"></label>
      <label class="field" data-field="number">Number
        <input name="number" maxlength="40" placeholder="e.g. NLD-RP-… (read from the evidence when empty)"></label>
      <label class="field" data-field="evidence">Evidence
        <input name="evidence" type="file" accept=".pdf,.jpg,.jpeg,.png"></label>
      <p class="mute" data-proof-hint></p>
      <div data-read-result style="font-size:12px" hidden aria-live="polite"></div>
      ${QualificationCovers.html}
      <button type="submit" data-submit-button>Submit for approval</button>
    </form>`;
  }

  function html(manager, types) {
    const titleId = `uploadTitle-${manager.userId}`;
    const forWhom = manager.isAdmin && manager.name ? ` for ${manager.name}` : '';
    return `<dialog class="entry-dialog" data-upload-dialog aria-labelledby="${titleId}">
      <div class="dialog-header"><h2 id="${titleId}">Add qualification${esc(forWhom)}</h2>
        <button type="button" data-close-upload aria-label="Close">Close</button></div>
      <p class="dialog-error" data-dialog-error hidden role="alert"></p>
      <p class="mute">Every submission needs admin approval. Your current approval remains active during renewal review.
        Only the fields required by the chosen type are shown. Past validity periods can be recorded; flight
        eligibility is not checked.</p>
      ${formHtml(types)}
    </dialog>`;
  }

  // ---- The fields of the chosen type

  function showField(form, name, isShown) {
    form.querySelector(`[data-field="${name}"]`).hidden = !isShown;
    if (!isShown) form.elements[name].value = '';
  }

  // Empty dates may stay empty when evidence is chosen: the server reads them from it on submit
  function setRequired(form, type) {
    const hasFile = form.elements.evidence.files.length > 0;
    form.elements.valid_from.required = !!type.requires_start && !hasFile;
    form.elements.valid_until.required = !!type.requires_expiry && !hasFile;
    form.elements.evidence.required = !!type.requires_evidence;
  }

  function showType(form, type) {
    showField(form, 'valid_from', type.requires_start);
    showField(form, 'valid_until', type.requires_expiry);
    showField(form, 'number', type.requires_number);
    const description = form.querySelector('[data-type-desc]');
    description.textContent = type.description || '';
    description.hidden = !type.description;
    form.querySelector('[data-proof-hint]').textContent =
      `Evidence is ${type.requires_evidence ? 'required' : 'optional'}. One PDF, JPEG or PNG, up to 20 MiB.`;
    setRequired(form, type);
  }

  // ---- Submit

  function submit(manager, {form, covers, filled}) {
    const file = form.elements.evidence.files[0];
    if (file && file.size > manager.data.max_evidence_bytes) {
      manager.showError('Evidence must be at most 20 MiB.');
      return;
    }
    const body = new FormData(form);
    const claims = QualificationEvidence.claims({form, filled});
    if (Object.keys(claims).length) body.append('read_from', JSON.stringify(claims));
    const alsoTypes = covers.addedIds();
    if (alsoTypes.length) body.append('also_type_ids', JSON.stringify(alsoTypes));
    // uploading and checking the evidence can take a while: say so on the button
    const button = form.querySelector('[data-submit-button]');
    const label = button.textContent;
    button.textContent = file ? 'Uploading and checking…' : 'Submitting…';
    manager.mutate(`/api/users/${manager.userId}/qualifications`, {method: 'POST', body}).finally(() => {
      if (button.isConnected) button.textContent = label;
    });
  }

  function bind(manager, types) {
    const dialog = manager.find('[data-upload-dialog]');
    const form = dialog.querySelector('[data-submit]');
    const {type_id: typeInput, evidence, valid_from: from, valid_until: until} = form.elements;
    const covers = QualificationCovers.bind(form, types);
    const upload = {form, covers, filled: {}};
    const chosenType = () => types.find(type => type.id === +typeInput.value);

    manager.find('[data-open-upload]').onclick = () => dialog.showModal();
    dialog.querySelector('[data-close-upload]').onclick = () => dialog.close();
    typeInput.onchange = () => {
      showType(form, chosenType());
      covers.drop(+typeInput.value);
      covers.paint();
    };
    evidence.onchange = () => {
      setRequired(form, chosenType());
      manager.readEvidence(upload);
    };
    from.onchange = () => { until.min = from.value; };
    until.onchange = () => { from.max = until.value; };
    form.onsubmit = event => {
      event.preventDefault();
      submit(manager, upload);
    };
    covers.paint();
    showType(form, chosenType());
  }

  return {bind, html};
})();
