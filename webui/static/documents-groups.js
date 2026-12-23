function editGroup(id) {
  const g = data.groups.find(x => x.id === id) || {name: '', description: '', sort_order: 0};
  editingId = id ?? null;
  const f = $('groupForm');
  f.name.value = g.name; f.description.value = g.description; f.sort_order.value = g.sort_order;
  $('groupTitle').textContent = editingId == null ? 'Add group' : 'Edit group';
  $('groupError').textContent = '';
  $('groupDialog').showModal();
}
$('groupForm').onsubmit = async e => {
  e.preventDefault();
  const f = $('groupForm');
  const body = {name: f.name.value, description: f.description.value, sort_order: parseInt(f.sort_order.value || '0', 10)};
  const ok = editingId == null ? await send('/api/admin/document-groups', 'POST', body, 'groupError')
    : await send(`/api/admin/document-groups/${editingId}`, 'PUT', body, 'groupError');
  if (ok) $('groupDialog').close();
};
function removeGroup(id) {
  const g = data.groups.find(x => x.id === id), n = docsOf(id).length;
  if (n) {  // the server keeps a group that still holds documents
    actDialog('Delete group', `<p style="margin:0"><b>${esc(g.name)}</b> still holds ${n === 1 ? 'a document' : n + ' documents'}: move ${n === 1 ? 'it' : 'them'} to another group
      or delete ${n === 1 ? 'it' : 'them'} first (✎ on the document: Group, or Delete…).</p>`, null);
    return;
  }
  actDialog('Delete group', `<p style="margin:0">Delete the empty group <b>${esc(g.name)}</b>?</p>`,
    'Delete', async out => { if (!await call(`/api/admin/document-groups/${id}`, 'DELETE', {}, out)) return false; await load(); return true; });
}
