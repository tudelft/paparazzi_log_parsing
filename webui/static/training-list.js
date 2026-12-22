// The list of trainings.
function onSearch() {
  query = $('search').value;
  window.viewState.save();
  renderList();
}
function filtered() {
  const q = query.trim().toLowerCase();
  return trainings.filter(t => !q || t.name.toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q));
}
function statusLine(t) {
  if (t.passed_at) return `✓ Passed ${Times.date(t.passed_at)} · ${t.attempts} attempt${t.attempts === 1 ? '' : 's'}`;
  if (t.awaiting_approval) return `Waiting for approval · ${t.attempts} attempt${t.attempts === 1 ? '' : 's'}`;
  if (t.expired_pass) return `Expired · retake available · ${t.attempts} attempt${t.attempts === 1 ? '' : 's'}`;
  if (t.attempts) return `${t.attempts} attempt${t.attempts === 1 ? '' : 's'}`;
  return t.type_name ? 'Grants ' + t.type_name : 'No qualification';
}
// Admins: how many training passes wait for approval, linking to the queue on People.
async function loadApprovals() {
  const pending = await api('/api/admin/qualification-pending').catch(() => null);
  const n = pending ? (pending.submissions || []).filter(s => s.training_id).length : 0;
  $('approvalsLink').textContent = n ? `${n} pass${n === 1 ? '' : 'es'} to approve` : '';
  $('approvalsLink').hidden = !n;
}
function renderList() {
  const items = filtered();
  // admins drag the cards (or use the arrow keys on a handle) to set the order everyone sees
  const sortable = me && me.is_admin && !query.trim() && items.length > 1;
  $('count').textContent = items.length === trainings.length ? String(items.length) : `${items.length} of ${trainings.length}`;
  $('grid').innerHTML = items.map(t =>
    `<a class="item${t.passed_at ? ' passed' : ''}${sortable ? ' sortable' : ''}" href="/training?id=${t.id}" data-id="${t.id}" title="${esc(t.name)}"><h3>${esc(t.name)}</h3>
     ${sortable ? '<button type="button" class="t-handle" aria-label="Drag to reorder, or use the arrow keys" title="Drag to reorder (or focus and use the arrow keys)">⋮⋮</button>' : ''}
     <p class="${t.passed_at ? 'ok' : 'mute'}" title="${esc(statusLine(t))}">${esc(statusLine(t))}</p>
     <p title="${esc(t.description || '')}">${esc(t.description || '')}</p></a>`).join('')
    || '<p class="mute">No trainings yet.</p>';
  $('grid').querySelectorAll('a.item').forEach(a => a.onclick = event => {
    event.preventDefault();
    if (event.target.closest('.t-handle')) return;
    selected = +a.dataset.id;
    window.viewState.save(true);
    show();
  });
}
