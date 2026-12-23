const docBody = (d, changes = {}) => ({title: d.title, description: d.description || '', group_id: d.group_id, type_ids: d.type_ids,
  admin_only: d.admin_only, roles_limited: d.roles_limited, role_ids: d.role_ids, sort_order: d.sort_order,
  valid_from: d.valid_from || null, valid_until: d.valid_until || null, ...changes});
function deleteDocument(d) {
  $('docDialog').close();
  actDialog('Delete document', `<p style="margin:0">Delete <b>${esc(d.title)}</b> and its file? This cannot be undone.</p>`, 'Delete', async out => {
    if (!await call(`/api/admin/documents/${d.id}`, 'DELETE', {}, out)) { await load(); return false; }
    await load();
    return true;
  });
}
function syncDocForm() {
  const f = $('docForm');
  $('otherLimits').hidden = f.admin_only.checked;
  $('roleList').hidden = !f.roles_limited.checked;
  const ticked = [...$('roleList').querySelectorAll('input:checked')].length;
  $('roleNote').textContent = !f.roles_limited.checked ? ''
    : !data.profiles ? 'Person profiles are off: only administrators see this document.'
    : !ticked ? 'No role chosen: only administrators see this document.' : '';
}
function editDocument(id) {
  const d = data.documents.find(x => x.id === id)
    || {title: '', description: '', group_id: null, type_ids: [], admin_only: false, roles_limited: false, role_ids: [], sort_order: 0,
        valid_from: null, valid_until: null};
  editingId = id ?? null;
  const f = $('docForm');
  f.group_id.innerHTML = '<option value="">(no group: General)</option>'
    + data.groups.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('');
  // active types, plus the document's own types that are no longer active, so saving never drops a limit
  const shownTypes = (data.types || []).filter(t => t.active || d.type_ids.includes(t.id));
  const typeCheck = t => `<label class="check"><input type="checkbox" value="${t.id}"${d.type_ids.includes(t.id) ? ' checked' : ''}> ${
    esc(t.name)}${t.active ? '' : ' (inactive)'}</label>`;
  $('typeList').innerHTML = shownTypes.some(t => (t.grp || '').trim())
    ? window.typeGroups(shownTypes).map(g => `<div class="type-group-head">${esc(g.name)}</div>${g.types.map(typeCheck).join('')}`).join('')
    : shownTypes.map(typeCheck).join('');
  f.title.value = d.title; f.description.value = d.description; f.sort_order.value = d.sort_order;
  f.group_id.value = d.group_id ?? '';
  f.valid_from.value = d.valid_from || ''; f.valid_until.value = d.valid_until || '';
  f.admin_only.checked = d.admin_only;
  f.roles_limited.checked = d.roles_limited;
  $('roleLimit').hidden = !data.profiles && !d.roles_limited;
  $('roleList').innerHTML = (data.roles || []).map(r => `<label class="check"><input type="checkbox" value="${r.id}" onchange="syncDocForm()"${
    d.role_ids.includes(r.id) ? ' checked' : ''}> ${esc(r.name)}</label>`).join('');
  f.file.value = '';
  $('fileLabel').textContent = editingId == null ? 'File' : `Replace file (optional; now ${d.filename})`;
  $('docTitle').textContent = editingId == null ? 'Add document' : 'Edit document';
  $('docWhat').textContent = editingId == null ? 'A new document: title and file are required.' : `${d.filename}${d.group_id ? ' · ' + (data.groups.find(g => g.id === d.group_id)?.name || '') : ' · General'}`;
  $('docWhat').hidden = false;
  $('docError').textContent = '';
  $('docDelete').hidden = editingId == null;
  $('docDelete').onclick = () => deleteDocument(d);
  syncDocForm();
  $('docDialog').showModal();
}
$('docForm').onsubmit = async e => {
  e.preventDefault();
  const f = $('docForm');
  const roles = f.roles_limited.checked ? [...$('roleList').querySelectorAll('input:checked')].map(x => +x.value) : [];
  const fields = {title: f.title.value, description: f.description.value, group_id: f.group_id.value || null,
    type_ids: [...$('typeList').querySelectorAll('input:checked')].map(x => +x.value), admin_only: f.admin_only.checked, roles_limited: f.roles_limited.checked,
    role_ids: roles, sort_order: parseInt(f.sort_order.value || '0', 10),
    valid_from: f.valid_from.value || null, valid_until: f.valid_until.value || null};
  let ok;
  if (editingId == null) {
    if (!f.file.files.length) { $('docError').textContent = 'Choose a file.'; return; }
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'role_ids' || k === 'type_ids') v.forEach(r => form.append(k, r));
      else if (v != null) form.append(k, typeof v === 'boolean' ? (v ? '1' : '0') : v);
    }
    form.append('file', f.file.files[0]);
    ok = await send('/api/admin/documents', 'POST', form, 'docError');
  } else {
    // Save sends only what changed: the details (one PUT with every field, as the endpoint expects) and/or the new file
    const before = docBody(data.documents.find(x => x.id === editingId));
    const same = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].sort() : a ?? null) === JSON.stringify(Array.isArray(b) ? [...b].sort() : b ?? null);
    const changed = Object.keys(fields).some(k => !same(k === 'group_id' && fields[k] != null ? +fields[k] : fields[k], before[k]));
    ok = !changed || await send(`/api/admin/documents/${editingId}`, 'PUT', fields, 'docError');
    if (ok && f.file.files.length) {
      const form = new FormData();
      form.append('file', f.file.files[0]);
      ok = await send(`/api/admin/documents/${editingId}/file`, 'POST', form, 'docError');
    }
  }
  if (ok) $('docDialog').close();
};
