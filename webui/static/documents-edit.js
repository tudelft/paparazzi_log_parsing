// Add document and Edit document (administrators): the details, the limits, the file and Delete….
// From the other documents-*.js files: DocumentsState, $, DocumentsLimits; once the page runs: DocumentsPage. From the
// theme: actDialog, esc.
window.DocumentsEdit = (() => {
  const state = DocumentsState;
  const API = '/api/admin/documents';
  const NEW_DOCUMENT = {
    title: '',
    description: '',
    group_id: null,
    type_ids: [],
    admin_only: false,
    roles_limited: false,
    role_ids: [],
    sort_order: 0,
    valid_from: null,
    valid_until: null,
  };

  const form = $('docForm');

  const documentOf = id => state.data.documents.find(item => item.id === id);

  // ---- Opening

  function groupOptions() {
    const options = state.data.groups.map(group => `<option value="${group.id}">${esc(group.name)}</option>`);
    return `<option value="">(no group: General)</option>${options.join('')}`;
  }

  function fillFields(item) {
    form.group_id.innerHTML = groupOptions();
    form.title.value = item.title;
    form.description.value = item.description;
    form.sort_order.value = item.sort_order;
    form.group_id.value = item.group_id ?? '';
    form.valid_from.value = item.valid_from || '';
    form.valid_until.value = item.valid_until || '';
    form.file.value = '';
    DocumentsLimits.fill(item);
  }

  function groupName(id) {
    if (!id) return 'General';
    return state.data.groups.find(group => group.id === id)?.name || '';
  }

  function fillTexts(item, isNew) {
    $('docTitle').textContent = isNew ? 'Add document' : 'Edit document';
    $('docWhat').textContent = isNew
      ? 'A new document: title and file are required.'
      : `${item.filename} · ${groupName(item.group_id)}`;
    $('docWhat').hidden = false;
    $('fileLabel').textContent = isNew ? 'File' : `Replace file (optional; now ${item.filename})`;
    $('docError').textContent = '';
  }

  // Without id: a new one
  function open(id) {
    const item = documentOf(id) || NEW_DOCUMENT;
    state.editingId = id ?? null;
    const isNew = state.editingId == null;
    fillFields(item);
    fillTexts(item, isNew);
    $('docDelete').hidden = isNew;
    $('docDelete').onclick = () => remove(item);
    $('docDialog').showModal();
  }

  // ---- Saving

  function enteredFields() {
    const {type_ids, admin_only, roles_limited, role_ids} = DocumentsLimits.entered();
    return {
      title: form.title.value,
      description: form.description.value,
      group_id: form.group_id.value || null,
      type_ids,
      admin_only,
      roles_limited,
      role_ids,
      sort_order: parseInt(form.sort_order.value || '0', 10),
      valid_from: form.valid_from.value || null,
      valid_until: form.valid_until.value || null,
    };
  }

  // A value as text, to compare: ids in any order, the group of the form (text) like the saved one (a number)
  function comparable(name, value) {
    if (Array.isArray(value)) return JSON.stringify([...value].sort());
    if (name === 'group_id' && value != null) return JSON.stringify(Number(value));
    return JSON.stringify(value ?? null);
  }

  function isChanged(item, entered) {
    const saved = {
      ...item,
      description: item.description || '',
      valid_from: item.valid_from || null,
      valid_until: item.valid_until || null,
    };
    return Object.keys(entered).some(name => comparable(name, entered[name]) !== comparable(name, saved[name]));
  }

  // As form data: ids as repeated fields, booleans as 1 and 0, nothing for null
  function newDocumentData(entered, file) {
    const data = new FormData();
    for (const [name, value] of Object.entries(entered)) {
      if (Array.isArray(value)) value.forEach(id => data.append(name, id));
      else if (typeof value === 'boolean') data.append(name, value ? '1' : '0');
      else if (value != null) data.append(name, value);
    }
    data.append('file', file);
    return data;
  }

  async function saveNew(entered) {
    const [file] = form.file.files;
    if (!file) {
      $('docError').textContent = 'Choose a file.';
      return false;
    }
    return state.sendAndReload(API, 'POST', newDocumentData(entered, file), $('docError'));
  }

  // Sends only what changed: the details (one PUT with every field, as the endpoint expects) and/or the new file
  async function saveChanges(entered) {
    if (isChanged(documentOf(state.editingId), entered)) {
      const isSaved = await state.sendAndReload(`${API}/${state.editingId}`, 'PUT', entered, $('docError'));
      if (!isSaved) return false;
    }
    const [file] = form.file.files;
    if (!file) return true;
    const data = new FormData();
    data.append('file', file);
    return state.sendAndReload(`${API}/${state.editingId}/file`, 'POST', data, $('docError'));
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const entered = enteredFields();
    const isSaved = await (state.editingId == null ? saveNew(entered) : saveChanges(entered));
    if (isSaved) $('docDialog').close();
  };

  // ---- Delete…

  function remove({id, title}) {
    $('docDialog').close();
    const question = `<p style="margin:0">Delete <b>${esc(title)}</b> and its file? This cannot be undone.</p>`;
    actDialog('Delete document', question, 'Delete', async errorElement => {
      const isDeleted = await state.send(`${API}/${id}`, 'DELETE', {}, errorElement);
      await DocumentsPage.load();  // also when refused: someone else may have changed it
      return isDeleted;
    });
  }

  return {open};
})();
