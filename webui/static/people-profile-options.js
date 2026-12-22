async function loadProfileOptions() {
  try {
    profileOptions = (await adminApi('/api/profile')).options;
  } catch (error) { $('profileOptionsStatus').textContent = error.message; return; }
  $('roleRows').innerHTML = profileOptions.roles.map(r => optionRow('role', r)).join('');
  $('deptRows').innerHTML = profileOptions.departments.map(d => optionRow('dept', d)).join('');
}
function optionRow(kind, item = {}) {
  const remove = '<td><button type="button" class="danger" aria-label="Remove" onclick="this.closest(\'tr\').remove()">×</button></td>';
  const handle = '<td><button type="button" class="drag-handle" aria-label="Drag to reorder" title="Drag to reorder; Save keeps the order">↕</button></td>';
  if (kind === 'role') return `<tr data-id="${item.id || ''}">${handle}<td><input name="name" maxlength="120" value="${esc(item.name || '')}"></td>
    <td><input type="checkbox" name="can_supervise"${item.can_supervise ? ' checked' : ''}></td>
    <td><input type="checkbox" name="needs_supervisor"${item.needs_supervisor ? ' checked' : ''}></td>
    <td><input type="number" name="max_years" min="1" max="50" step="1" style="width:4.5em" value="${item.max_years ?? ''}" aria-label="Max years"></td>
    <td><input type="checkbox" name="allow_indefinite"${item.allow_indefinite ?? !item.id ? ' checked' : ''}></td>${remove}</tr>`;
  return `<tr data-id="${item.id || ''}">${handle}<td><input name="name" maxlength="120" value="${esc(item.name || '')}"></td>
    <td><input name="grp" maxlength="120" value="${esc(item.grp || '')}"></td>${remove}</tr>`;
}
function addOptionRow(kind) {
  const body = $(kind === 'role' ? 'roleRows' : 'deptRows');
  body.insertAdjacentHTML('beforeend', optionRow(kind));
  body.lastElementChild.querySelector('input').focus();
}
// "name,group" lines (quotes allowed, a header line skipped) become department rows; Save stores them.
async function importDepartments(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  const cells = line => {
    const out = []; let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c; }
      else if (c === '"') quoted = true;
      else if (c === ',' || c === ';') { out.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    out.push(cur.trim());
    return out;
  };
  const have = new Set([...$('deptRows').querySelectorAll('input[name=name]')].map(i => i.value.trim().toLowerCase()));
  let added = 0;
  for (const [i, line] of (await file.text()).split(/\r?\n/).entries()) {
    const [name, group] = cells(line);
    if (!name || (i === 0 && /^(name|department|section)$/i.test(name)) || have.has(name.toLowerCase())) continue;
    have.add(name.toLowerCase());
    $('deptRows').insertAdjacentHTML('beforeend', optionRow('dept', {name: name.slice(0, 120), grp: (group || '').slice(0, 120)}));
    added++;
  }
  $('profileOptionsStatus').textContent = added ? `${added} added; Save to keep them.` : 'Nothing new in that file.';
}
// Roles and departments are dragged by their handle; the order of the rows is what Save stores (sort_order), and roles
// are sorted in that order everywhere on this page (Role column and filter, Supervision).
for (const id of ['roleRows', 'deptRows']) {
  const body = $(id);
  let dragged = null;
  body.addEventListener('mousedown', e => { const tr = e.target.closest('.drag-handle')?.closest('tr'); if (tr) tr.draggable = true; });
  body.addEventListener('dragstart', e => { dragged = e.target.closest('tr'); dragged.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
  body.addEventListener('dragend', () => { if (dragged) { dragged.draggable = false; dragged.classList.remove('dragging'); } dragged = null; });
  body.addEventListener('dragover', e => {
    const tr = e.target.closest('tr');
    if (!dragged || !tr || tr === dragged) return;
    e.preventDefault();
    const r = tr.getBoundingClientRect();
    tr.parentNode.insertBefore(dragged, e.clientY > r.top + r.height / 2 ? tr.nextSibling : tr);
  });
}
async function saveProfileOptions() {
  const rows = id => [...$(id).querySelectorAll('tr')].map(tr => {
    const out = tr.dataset.id ? {id: +tr.dataset.id} : {};
    tr.querySelectorAll('input').forEach(i => { out[i.name] = i.type === 'checkbox' ? i.checked : i.value; });
    return out;
  });
  $('profileOptionsStatus').textContent = '';
  try {
    await adminApi('/api/admin/profile-options', {method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({roles: rows('roleRows'), departments: rows('deptRows')})});
    await loadProfileOptions();
    load();  // roles sort in the new order
    $('profileOptionsStatus').textContent = 'Saved.';
  } catch (error) { $('profileOptionsStatus').textContent = error.message; }
}
