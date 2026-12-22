// Dragging the questions into another order.
// Drag a question by its handle (or focus the handle and use the arrow keys); the new order is saved at once.
function bindQuestionOrder(panel) {
  if (!panel) return;
  let drag = null, before = '';
  const rows = () => [...panel.querySelectorAll('.q-row[data-id]')];
  const order = () => rows().map(c => +c.dataset.id);
  const save = async () => {
    const ids = order();
    rows().forEach((r, i) => { r.querySelector('.q-num').textContent = i + 1; });
    if (ids.join() === before) return;
    try {
      await api(`/api/admin/trainings/${selected}/question-order`, {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({question_ids: ids})});
      const byId = new Map(detail.questions.map(q => [q.id, q]));
      detail.questions = ids.map(id => byId.get(id));
      const head = $('qMain').querySelector('.q-main-head strong'), i = ids.indexOf(editQ);
      if (head && i >= 0) head.textContent = `Question ${i + 1} of ${ids.length}`;
    } catch (e) { $('err').textContent = e.message; loadDetail(); }
  };
  panel.addEventListener('keydown', event => {
    const handle = event.target.closest('.q-handle'), row = handle && handle.closest('.q-row');
    if (!row || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    before = order().join();
    const prev = row.previousElementSibling, next = row.nextElementSibling;
    if (event.key === 'ArrowUp' && prev && prev.dataset.id) panel.insertBefore(row, prev);
    else if (event.key === 'ArrowDown' && next && next.dataset.id) panel.insertBefore(row, next.nextElementSibling);
    handle.focus();
    save();
  });
  panel.addEventListener('pointerdown', event => {
    const handle = event.target.closest('.q-handle');
    if (!handle || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    drag = handle.closest('.q-row');
    before = order().join();
    drag.classList.add('dragging');
    panel.setPointerCapture(event.pointerId);
  });
  panel.addEventListener('pointermove', event => {
    if (!drag) return;
    const over = rows().find(c => {
      if (c === drag) return false;
      const box = c.getBoundingClientRect();
      return event.clientY >= box.top && event.clientY <= box.bottom;
    });
    if (!over) return;
    const mid = over.getBoundingClientRect().top + over.offsetHeight / 2;
    const target = event.clientY < mid ? over : over.nextElementSibling;
    if (target !== drag && target !== drag.nextElementSibling) panel.insertBefore(drag, target);
  });
  const end = event => {
    if (!drag) return;
    drag.classList.remove('dragging');
    drag = null;
    try { panel.releasePointerCapture(event.pointerId); } catch (_) {}
    save();
  };
  panel.addEventListener('pointerup', end);
  panel.addEventListener('pointercancel', end);
}
