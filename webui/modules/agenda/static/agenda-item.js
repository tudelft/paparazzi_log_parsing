function syncItemForm() {
  const f = $('itemForm'), opsItem = !!(editingItem && isOps(item(editingItem)));
  $('modeField').hidden = !f.type_id.value;
  $('ruleField').hidden = !opsItem;
  $('typeRow').hidden = $('needsField').hidden = $('flagSection').hidden = opsItem;
  $('approverField').hidden = !opsItem && !f.needs_approval.checked;
}
// Outdoor operations: the qualification types that may plan, each booking directly or needing approval.
function addRuleRow(rule = {}) {
  const row = document.createElement('div');
  row.className = 'op-rule';
  row.innerHTML = `<select aria-label="Qualification">${window.typeOptions(data.types || [], q =>
      `<option value="${q.id}"${q.id === rule.type_id ? ' selected' : ''}>${esc(q.name)}</option>`)}</select>
    <select aria-label="Approval"><option value="0">Books directly</option><option value="1"${rule.needs_approval ? ' selected' : ''}>Needs approval</option></select>
    <button type="button" class="sec" aria-label="Remove" onclick="this.parentElement.remove()">✕</button>`;
  $('ruleRows').append(row);
}
// Approvers: ticked people first, the rest filtered by the search (administrators always approve; not listed).
let approverIds = new Set();
function paintApprovers() {
  const q = $('approverSearch').value.trim().toLowerCase();
  const all = data.people || [];
  const shown = all.filter(x => approverIds.has(x.id) || (q && x.name.toLowerCase().includes(q))).slice(0, 40);
  $('approverPicks').innerHTML = shown.map(x => `<label class="flag-chip"><input type="checkbox" value="${x.id}"${approverIds.has(x.id) ? ' checked' : ''}
    onchange="if (this.checked) approverIds.add(${x.id}); else approverIds.delete(${x.id})">${esc(x.name)}</label>`).join('')
    || `<span class="mute" style="font-size:12px">${q ? 'Nobody found.' : 'None: only administrators approve. Search to add someone.'}</span>`;
}
function addFlagRow(flag = {}) {
  const row = document.createElement('div');
  row.className = 'flag-row';
  if (flag.id) row.dataset.id = flag.id;
  row.innerHTML = `<input type="text" maxlength="40" placeholder="Option, e.g. No others or Demo" value="${esc(flag.label || '')}" aria-label="Option label">
    <label class="check" title="Colour of bookings with this option"><input type="checkbox" class="use"${flag.colour ? ' checked' : ''}> Colour</label>
    <input type="color" value="${esc(flag.colour || '#2da44e')}" aria-label="Option colour"${flag.colour ? '' : ' disabled'}>
    <label class="check" title="A booking with this option never overlaps another booking; without it the option is only a label"><input type="checkbox" class="blocks"${flag.blocks_overlap ? ' checked' : ''}> Blocks overlaps</label>
    <button type="button" class="sec" onclick="this.parentElement.remove()">Remove</button>`;
  row.querySelector('.use').onchange = e => { row.querySelector('input[type=color]').disabled = !e.target.checked; };
  $('flagRows').append(row);
}
function openItem(id) {
  const t = id ? item(id) : {active: true, sort_order: data.things.length, flags: [], qualification_for: 'booking'};
  editingItem = id || null;
  const f = $('itemForm');
  $('itemTitle').textContent = id ? 'Edit bookable item' : 'New bookable item';
  f.name.value = t.name || '';
  f.description.value = t.description || '';
  f.type_id.innerHTML = '<option value="">None</option>' + window.typeOptions(data.types || [], q =>
    `<option value="${q.id}"${q.id === t.type_id ? ' selected' : ''}>${esc(q.name)}</option>`);
  f.qualification_for.value = t.qualification_for;
  // a new item starts with a colour no other item has (as db.ITEM_COLOURS)
  const free = ['#4493f8', '#2da44e', '#e5534b', '#f0883e', '#a371f7', '#db61a2', '#1f9eb3', '#c69026', '#768390']
    .find(c => !data.things.some(x => (x.colour || '').toLowerCase() === c));
  f.colour.value = t.colour || free || '#4493f8';
  f.active.checked = t.active;
  f.needs_approval.checked = !!t.needs_approval;
  f.exclusive.value = t.exclusive ? '1' : '0';
  f.ops_visibility.value = t.qualification_for === 'viewing' ? 'viewing' : 'booking';
  approverIds = new Set(t.approver_ids || []);
  $('approverSearch').value = '';
  paintApprovers();
  $('flagRows').innerHTML = '';
  t.flags.forEach(addFlagRow);
  $('ruleRows').innerHTML = '';
  (t.rules || []).forEach(addRuleRow);
  $('itemError').textContent = '';
  syncItemForm();
  $('itemDialog').showModal();
}
$('itemForm').onsubmit = async event => {
  event.preventDefault();
  const f = event.target;
  const body = {name: f.name.value, description: f.description.value,
    type_id: f.type_id.value ? +f.type_id.value : null,
    qualification_for: editingItem && isOps(item(editingItem)) ? f.ops_visibility.value : f.qualification_for.value,
    colour: f.colour.value,
    active: f.active.checked, sort_order: editingItem ? item(editingItem).sort_order : data.things.length,
    needs_approval: f.needs_approval.checked, approver_ids: f.needs_approval.checked ? [...approverIds] : [],
    exclusive: f.exclusive.value === '1',
    flags: [...$('flagRows').children].map(row => ({id: row.dataset.id ? +row.dataset.id : null,
      label: row.querySelector('input[type=text]').value,
      colour: row.querySelector('.use').checked ? row.querySelector('input[type=color]').value : null,
      blocks_overlap: row.querySelector('.blocks').checked}))};
  if (editingItem && isOps(item(editingItem))) {
    body.flags = [];
    body.approver_ids = [...approverIds];
    body.rules = [...$('ruleRows').children].map(row => ({type_id: +row.children[0].value, needs_approval: row.children[1].value === '1'}));
  }
  try {
    const d = await api('/api/admin/booking-things' + (editingItem ? '/' + editingItem : ''), json(editingItem ? 'PUT' : 'POST', body));
    $('itemDialog').close();
    if (!editingItem) tab = String(d.id);
    window.viewState.save();
    load();
  } catch (e) { $('itemError').textContent = e.message; }
};
function removeItem(id) {
  const t = item(id);
  actDialog('Delete bookable item', `<p style="margin:0">Delete <b>${esc(t.name)}</b>? To only stop new bookings, untick
    <em>Open for bookings</em> in Edit item instead.</p>`, 'Delete', async out => {
    try { await api('/api/admin/booking-things/' + id, {method: 'DELETE'}); } catch (e) { out.textContent = e.message; return false; }
    tab = 'all';
    window.viewState.save();
    load();
    return true;
  });
}
