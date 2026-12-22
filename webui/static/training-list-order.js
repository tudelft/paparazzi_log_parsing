// Dragging the trainings into another order.
// Drag a training card by its handle within the grid (or focus the handle and use the arrow keys); saved at once.
function bindTrainingOrder(grid) {
  let drag = null, before = '';
  const cards = () => [...grid.querySelectorAll('a.item[data-id]')];
  const order = () => cards().map(c => +c.dataset.id);
  const save = async () => {
    const ids = order();
    if (ids.join() === before) return;
    try {
      await api('/api/admin/trainings/order', {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({training_ids: ids})});
      const byId = new Map(trainings.map(t => [t.id, t]));
      trainings = ids.map(id => byId.get(id));
    } catch (e) { $('err').textContent = e.message; await load(); renderList(); }
  };
  grid.addEventListener('keydown', event => {
    const handle = event.target.closest('.t-handle'), card = handle && handle.closest('a.item');
    if (!card || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    before = order().join();
    const prev = card.previousElementSibling, next = card.nextElementSibling;
    if (['ArrowUp', 'ArrowLeft'].includes(event.key) && prev) grid.insertBefore(card, prev);
    else if (['ArrowDown', 'ArrowRight'].includes(event.key) && next) grid.insertBefore(card, next.nextElementSibling);
    handle.focus();
    save();
  });
  grid.addEventListener('pointerdown', event => {
    const handle = event.target.closest('.t-handle');
    if (!handle || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    drag = handle.closest('a.item');
    before = order().join();
    drag.classList.add('dragging');
    grid.setPointerCapture(event.pointerId);
  });
  grid.addEventListener('pointermove', event => {
    if (!drag) return;
    const over = cards().find(c => {
      if (c === drag) return false;
      const box = c.getBoundingClientRect();
      return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    });
    if (!over) return;
    const box = over.getBoundingClientRect();
    const target = event.clientX < box.left + box.width / 2 ? over : over.nextElementSibling;
    if (target !== drag && target !== drag.nextElementSibling) grid.insertBefore(drag, target);
  });
  const end = event => {
    if (!drag) return;
    drag.classList.remove('dragging');
    drag = null;
    try { grid.releasePointerCapture(event.pointerId); } catch (_) {}
    save();
  };
  grid.addEventListener('pointerup', end);
  grid.addEventListener('pointercancel', end);
}
bindTrainingOrder($('grid'));
