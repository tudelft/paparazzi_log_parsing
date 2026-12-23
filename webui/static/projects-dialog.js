// The edit dialog of categories, authorisations, operators and external crew (that of projects: edit-dialogs.js), and
// what their tables share: a click on a row and Delete….
// From projects-state.js: ProjectsState, $. From projects-page.js, once the page runs: ProjectsPage. From the theme:
// actDialog, esc.
window.ProjectsDialog = (() => {
  const NOT_SAVED = '1 change was not saved; see above.';

  const fields = $('editFields');

  // ---- Fields

  function fieldHtml(name, label, controlHtml, {isWide = false} = {}) {
    return `<label class="field${isWide ? ' wide' : ''}">${label}${controlHtml}<span class="field-error"
      data-error="${name}"></span></label>`;
  }

  function optionHtml(value, label, selected) {
    return `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`;
  }

  const control = name => fields.querySelector(`[name=${name}]`);

  // Where the error of a field goes
  const errorOf = name => fields.querySelector(`[data-error="${name}"]`) || $('editError');

  // ---- The dialog

  // save(errorOf) sends what changed and returns true when all went well (or nothing changed).
  // remove (optional): the rare action Delete…, at the end of the buttons, with its own confirmation
  function open({title, intro = '', fieldsHtml, save, remove}) {
    $('editTitle').textContent = title;
    $('editWhat').textContent = intro;
    fields.innerHTML = fieldsHtml;
    $('editError').textContent = '';
    $('editDelete').hidden = !remove;
    $('editDelete').onclick = () => {
      $('editDialog').close();
      remove();
    };
    $('editForm').onsubmit = event => {
      event.preventDefault();
      return submit(save);
    };
    $('editDialog').showModal();
    fields.querySelector('input, select, textarea')?.focus();
  }

  async function submit(save) {
    for (const element of fields.querySelectorAll('[data-error]')) element.textContent = '';
    $('editSave').disabled = true;
    try {
      if (await save(errorOf)) $('editDialog').close();
      else $('editError').textContent = NOT_SAVED;
      await ProjectsPage.load();
    } finally {
      $('editSave').disabled = false;
    }
  }

  // ---- For the tables

  // A click on a row opens its dialog; the row's own links still work. Without openItem: rows that only show.
  function onRowClick(body, openItem) {
    body.onclick = event => {
      const row = event.target.closest('tr[data-id]');
      if (!row || !openItem || event.target.closest('a, input, button')) return;
      openItem(Number(row.dataset.id));
    };
  }

  function confirmDelete(kind, {name}, url) {
    const body = `<p style="margin:0">Delete <b>${esc(name)}</b>? One that is still set on flights, projects or
      locations is not deleted: the message says where to change it first.</p>`;
    actDialog(`Delete ${kind}`, body, 'Delete', async errorElement => {
      if (!await ProjectsState.send('DELETE', url, null, errorElement)) return false;
      await ProjectsPage.load();
      return true;
    }, true);
  }

  return {confirmDelete, control, fieldHtml, onRowClick, open, optionHtml};
})();
