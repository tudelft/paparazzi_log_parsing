// Qualification types (administrators): a list with what each one asks for; clicking a type opens it, the handle reorders.
const TYPE_FLAGS = [['requires_evidence', 'Evidence'], ['requires_start', 'Valid from'], ['requires_expiry', 'Valid until'],
  ['requires_number', 'Number'], ['internal', 'Internal']];
// Inactive types are left out unless Show inactive (?inactive=1); they stay in the list, hidden, so a drag keeps
// their place in the saved order.
function typeInactiveUrl() {
  const url = new URL(location.href);
  if ($('typeInactive').checked) url.searchParams.set('inactive', '1'); else url.searchParams.delete('inactive');
  history.replaceState(history.state, '', url);
}
function renderTypes() {
  const editing = !!me?.is_admin;
  $('typeInactive').checked = new URLSearchParams(location.search).get('inactive') === '1';
  const showInactive = $('typeInactive').checked, inactive = qualificationTypes.filter(t => !t.active).length;
  $('typeInactiveLabel').hidden = !inactive;
  $('typeCount').textContent = `${qualificationTypes.length - inactive} type${qualificationTypes.length - inactive === 1 ? '' : 's'}`
    + (inactive ? ` · ${inactive} inactive${showInactive ? '' : ' hidden'}` : '');
  // under their group headings once types have groups (the order of the rows is the order a drag saves)
  const grouped = qualificationTypes.some(t => (t.grp || '').trim());
  const typeRow = t => `<div class="type-row${t.active ? '' : ' off'}" data-type-row data-id="${t.id}"${t.active || showInactive ? '' : ' hidden'}>
      ${editing ? '<button type="button" class="drag-handle" aria-label="Drag to reorder">↕</button>' : '<span></span>'}
      <div class="type-body" onclick="editType(${t.id})" title="Click to change"><strong>${esc(t.name)}</strong>${t.active ? '' : ' <span class="chip warn">inactive</span>'}
        <span class="type-desc" title="${esc(t.description || '')}">${t.description ? esc(t.description) : ''}</span></div>
      <div class="type-chips">${TYPE_FLAGS.filter(([k]) => t[k]).map(([, label]) => `<span class="chip">${label}</span>`).join('')}</div>
      <span></span>
    </div>`;
  // each group in its own block: a type is dragged within its group, a group by the handle on its heading
  $('typeSettings').innerHTML = `<div id="typeList">${(grouped
    ? window.typeGroups(qualificationTypes).map(g => {
      const shown = g.types.filter(t => t.active || showInactive).length;  // a group of only hidden types is hidden too
      const handle = editing && (g.types[0].grp || '').trim()  /* Other always comes last */
        ? '<button type="button" class="drag-handle" aria-label="Drag to move the whole group" title="Drag to move the whole group">↕</button>' : '';
      return `<div class="type-group" data-type-group${shown ? '' : ' hidden'}><div class="type-group-head">${handle}${esc(g.name)} <span class="n">${shown}</span></div>${
        g.types.map(typeRow).join('')}</div>`;
    }).join('')
    : qualificationTypes.map(typeRow).join('')) || '<p class="mute">No qualification types yet.</p>'}</div>`;
  if (editing) bindTypeDrag();
}
let editingTypeId = null;
function editType(id) {
  const t = qualificationTypes.find(x => x.id === id)
    || {name: '', description: '', requires_evidence: 1, requires_start: 1, requires_expiry: 1, requires_number: 0, internal: 0, active: 1};
  editingTypeId = id;
  const f = $('typeForm');
  f.name.value = t.name; f.description.value = t.description || ''; f.grp.value = t.grp || '';
  $('typeGroupList').innerHTML = [...new Set(qualificationTypes.map(x => x.grp).filter(Boolean))].map(g => `<option value="${esc(g)}">`).join('');
  for (const k of ['requires_evidence', 'requires_start', 'requires_expiry', 'requires_number', 'internal', 'active']) f[k].checked = !!t[k];
  $('typeTitle').textContent = id ? 'Edit qualification type' : 'Add qualification type';
  $('typeError').textContent = '';
  $('typeDialog').showModal();
  f.name.focus();
}
async function saveType(event) {
  event.preventDefault();
  const f = $('typeForm');
  const body = {name: f.name.value, description: f.description.value, grp: f.grp.value};
  for (const k of ['requires_evidence', 'requires_start', 'requires_expiry', 'requires_number', 'internal', 'active']) body[k] = f[k].checked;
  try {
    await adminApi(editingTypeId ? `/api/qualification-types/${editingTypeId}` : '/api/qualification-types',
      {method: editingTypeId ? 'PUT' : 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    $('typeDialog').close();
    await load();
  } catch (error) { $('typeError').textContent = error.message; }
}
