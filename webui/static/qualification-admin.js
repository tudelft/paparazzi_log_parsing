// The actions on one qualification in the qualifications panel (qualifications.js): approve, reject, withdraw and
// delete, and the administrators' dialogs Edit number and dates and Revoke.
// manager is the QualificationManager of the panel.
window.QualificationAdmin = (() => {
  const urlOf = id => `/api/qualification-submissions/${id}`;
  const jsonRequest = (method, data) =>
    ({method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)});

  const dialogHtml = (manager, name, title, body) => `<dialog class="entry-dialog" data-${name}-dialog
      aria-labelledby="${name}Title-${manager.userId}">
    <div class="dialog-header"><h2 id="${name}Title-${manager.userId}">${title}</h2>
      <button type="button" data-close-${name} aria-label="Close">Close</button></div>
    <p class="dialog-error" data-dialog-error hidden role="alert"></p>
    ${body}
  </dialog>`;

  function html(manager) {
    return dialogHtml(manager, 'dates', 'Edit', `<form data-dates-form>
        <label class="field">Valid from <input type="date" name="valid_from"></label>
        <label class="field">Valid until <input type="date" name="valid_until"></label>
        <label class="field">Number <input name="number" maxlength="40"></label>
        <button type="submit">Save</button>
      </form>`)
      + dialogHtml(manager, 'revoke', 'Revoke', `<p class="mute">The qualification is no longer valid from now on.
        The record and its evidence are kept, and the person gets the reason by email.</p>
      <form data-revoke-form>
        <label class="field">Reason <input name="reason" maxlength="500" required></label>
        <button type="submit" class="danger">Revoke</button>
      </form>`);
  }

  // Opens a dialog of html() for one item; request(form fields) gives [url, options] of its submit
  function openDialog(manager, name, title, fill, request) {
    const dialog = manager.find(`[data-${name}-dialog]`);
    const form = dialog.querySelector('form');
    dialog.querySelector('h2').textContent = title;
    dialog.querySelector(`[data-close-${name}]`).onclick = () => dialog.close();
    fill(form);
    form.onsubmit = event => {
      event.preventDefault();
      manager.mutate(...request(form.elements));
    };
    manager.showError('');
    dialog.showModal();
    return form;
  }

  // An empty field clears it (the type may require it)
  function editDates(manager, item) {
    const names = ['valid_from', 'valid_until', 'number'];
    const fill = form => names.forEach(name => { form.elements[name].value = item[name] || ''; });
    const request = fields =>
      [urlOf(item.id), jsonRequest('PUT', Object.fromEntries(names.map(name => [name, fields[name].value])))];
    openDialog(manager, 'dates', `Edit · ${item.category}`, fill, request);
  }

  function revoke(manager, item) {
    const request = fields => [`${urlOf(item.id)}/revoke`, jsonRequest('POST', {reason: fields.reason.value})];
    const form = openDialog(manager, 'revoke', `Revoke · ${item.category}`, dialogForm => dialogForm.reset(), request);
    form.elements.reason.focus();
  }

  // ---- Review and delete: a question of the browser first

  function reject(manager, id) {
    // the optional reason is mailed to the person and shown next to the rejected item
    const reason = prompt('Reject this submission? Evidence is retained.\nOptional reason for the person:', '');
    if (reason === null) return;
    const data = reason ? {action: 'reject', reason} : {action: 'reject'};
    manager.mutate(`${urlOf(id)}/review`, jsonRequest('POST', data));
  }

  function review(manager, id, action) {
    if (action === 'reject') {
      reject(manager, id);
      return;
    }
    const question = action === 'approve'
      ? 'Approve this exact submission after checking its evidence (if required)?'
      : 'Withdraw this pending submission?';
    if (confirm(question)) manager.mutate(`${urlOf(id)}/review`, jsonRequest('POST', {action}));
  }

  function remove(manager, id, isEvidenceOnly) {
    const question = isEvidenceOnly
      ? 'Permanently delete this evidence file? The record and any approval remain.'
      : 'Permanently delete this record and its evidence? A minimal audit event remains.\n'
        + 'To take back an approval and keep its record, use Revoke instead.';
    if (confirm(question)) manager.mutate(urlOf(id) + (isEvidenceOnly ? '/evidence' : ''), {method: 'DELETE'});
  }

  // The buttons of the rows (qualification-row.js)
  function bind(manager) {
    const itemOf = id => manager.data.items.find(item => item.id === +id);
    const onClick = (name, run) => manager.findAll(`[data-${name}]`).forEach(button => {
      button.onclick = () => run(button.dataset);
    });
    onClick('review', data => review(manager, +data.id, data.review));
    onClick('dates', data => editDates(manager, itemOf(data.dates)));
    onClick('revoke', data => revoke(manager, itemOf(data.revoke)));
    onClick('delete', data => remove(manager, +data.id, data.delete === 'evidence'));
  }

  return {bind, html};
})();
