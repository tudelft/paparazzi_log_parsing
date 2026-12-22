// After a drag: save the new order (the bulk save keeps every other field and the descriptions).
async function saveTypeOrder() {
  const ids = [...document.querySelectorAll('#typeList [data-type-row]')].map(r => +r.dataset.id);
  const byId = new Map(qualificationTypes.map(t => [t.id, t]));
  const types = ids.map(id => byId.get(id)).map(t => ({id: t.id, name: t.name, requires_evidence: !!t.requires_evidence,
    requires_start: !!t.requires_start, requires_expiry: !!t.requires_expiry, requires_number: !!t.requires_number,
    internal: !!t.internal, active: !!t.active}));
  try {
    await adminApi('/api/admin/qualification-types', {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({types})});
    $('typeStatus').textContent = 'Order saved';
    await load();
  } catch (error) { $('err').textContent = error.message; }
}

// Drag a type within its own group (dropping it among another group's types would not stick: the saved order is
// shown grouped again), or a whole group by the handle on its heading among the other groups.
function bindTypeDrag() {
  const list = $('typeList');
  if (!list) return;
  let dragged = null;
  const items = [...list.querySelectorAll('[data-type-row]'), ...list.querySelectorAll('[data-type-group]')];
  items.forEach(item => {
    const handle = item.matches('[data-type-group]') ? item.querySelector('.type-group-head .drag-handle')
      : item.querySelector('.drag-handle');
    if (!handle) return;
    handle.addEventListener('mousedown', () => { item.draggable = true; });
    item.addEventListener('dragstart', event => {
      event.stopPropagation();  // a type's drag is not also its group's
      dragged = item;
      item.classList.add('dragging');
      event.dataTransfer.setData('text/plain', item.dataset.id || '');
      event.dataTransfer.effectAllowed = 'move';
    });
    item.addEventListener('dragend', event => {
      event.stopPropagation();
      item.draggable = false;
      item.classList.remove('dragging');
      dragged = null;
      saveTypeOrder();
    });
    item.addEventListener('dragover', event => {
      event.preventDefault();
      if (!dragged || dragged === item || dragged.parentElement !== item.parentElement
          || dragged.matches('[data-type-group]') !== item.matches('[data-type-group]')) return;
      event.stopPropagation();
      const box = item.getBoundingClientRect();
      item.parentElement.insertBefore(dragged, event.clientY < box.top + box.height / 2 ? item : item.nextSibling);
    });
  });
}
