// Add group, Edit group and Delete group… (administrators).
// From documents-state.js: DocumentsState, $. From the theme: actDialog, esc.
window.DocumentsGroups = (() => {
  const state = DocumentsState;
  const API = '/api/admin/document-groups';
  const NEW_GROUP = {name: '', description: '', sort_order: 0};

  const form = $('groupForm');

  const groupOf = id => state.data.groups.find(group => group.id === id);

  // Without id: a new one
  function open(id) {
    const group = groupOf(id) || NEW_GROUP;
    const isNew = id == null;
    form.name.value = group.name;
    form.description.value = group.description;
    form.sort_order.value = group.sort_order;
    $('groupTitle').textContent = isNew ? 'Add group' : 'Edit group';
    state.openDialog($('groupDialog'), () => save(id, isNew));
  }

  function save(id, isNew) {
    const entered = {
      name: form.name.value,
      description: form.description.value,
      sort_order: parseInt(form.sort_order.value || '0', 10),
    };
    return state.sendAndReload(isNew ? API : `${API}/${id}`, isNew ? 'POST' : 'PUT', entered);
  }

  // The server keeps a group that still holds documents
  function stillHoldsHtml({name}, count) {
    const isOne = count === 1;
    const them = isOne ? 'it' : 'them';
    return `<p style="margin:0"><b>${esc(name)}</b> still holds ${isOne ? 'a document' : `${count} documents`}: move
      ${them} to another group or delete ${them} first (✎ on the document: Group, or Delete…).</p>`;
  }

  function remove(id) {
    const group = groupOf(id);
    const count = state.documentsIn(id).length;
    if (count) {
      actDialog('Delete group', stillHoldsHtml(group, count), null);
      return;
    }
    const question = `<p style="margin:0">Delete the empty group <b>${esc(group.name)}</b>?</p>`;
    actDialog('Delete group', question, 'Delete', async errorElement => {
      errorElement.textContent = await state.sendAndReload(`${API}/${id}`, 'DELETE', {});
      return !errorElement.textContent;
    });
  }

  return {open, remove};
})();
