// The edit dialog of categories, authorisations and operators, and the click on their rows.
// ---- the edit dialog of categories, authorisations and operators (Edit project: edit-dialogs.js) ----
// remove: an optional rare action of the item (Delete…), at the end of the buttons, with its own confirmation
function editDialog(title, what, fields, save, focus, remove) {
  $('editDelete').hidden = !remove;
  $('editDelete').onclick = () => { $('editDialog').close(); remove(); };
  $('editTitle').textContent = title;
  $('editWhat').textContent = what;
  $('editFields').innerHTML = fields;
  $('editError').textContent = '';
  $('editForm').onsubmit = async event => {
    event.preventDefault();
    $('editFields').querySelectorAll('[data-error]').forEach(el => { el.textContent = ''; });
    $('editSave').disabled = true;
    try {
      const failed = await save(key => $('editFields').querySelector(`[data-error="${key}"]`) || $('editError'));
      if (failed) { $('editError').textContent = `${failed} change${failed > 1 ? 's were' : ' was'} not saved; see above.`; await load(); return; }
      $('editDialog').close();
      await load();
    } finally { $('editSave').disabled = false; }
  };
  $('editDialog').showModal();
  const target = focus && $('editFields').querySelector(`[name="${focus}"], #${focus}`);
  (target || $('editFields').querySelector('input, select, textarea'))?.focus();
}
const field = (key, label, control, wide) => `<label class="field${wide ? ' wide' : ''}">${label}${control}<span class="field-error" data-error="${key}"></span></label>`;
const val = name => $('editFields').querySelector(`[name=${name}]`);
// ---- Authorisations and Operators: read-only tables; administrators click a row to edit, tick rows to delete ----
// A click on a row opens it (administrators); the row's own links still work.
function openRows(body, open) {
  body.onclick = e => { const tr = e.target.closest('tr[data-id]'); if (tr && open && !e.target.closest('a, input, button')) open(+tr.dataset.id); };
}
function deleteItem(kind, x, url) {
  actDialog(`Delete ${kind}`, `<p style="margin:0">Delete <b>${esc(x.name)}</b>? One that is still set on flights, projects or locations
    is not deleted: the message says where to change it first.</p>`, 'Delete', async out => {
    if (!await call('DELETE', url, null, out)) return false;
    await load();
    return true;
  }, true);
}
