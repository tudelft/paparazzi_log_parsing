// Ranking questions: dragging the answers into order.
function rankHTML(q) {
  return `<ol class="rank" aria-label="Drag to order">${q.choices.map((c, i) =>
    `<li data-id="${c.id}" tabindex="0"><span class="rank-num">${i + 1}</span>
      <span class="rank-handle" aria-label="Drag to reorder">⋮⋮</span>
      <span class="rank-label" title="${esc(c.label)}">${esc(c.label)}</span></li>`).join('')}</ol>
    <p class="rank-hint">Drag the handle (or focus a row and use the arrow keys).</p>`;
}
function renumberRank(list) {
  [...list.children].forEach((li, i) => { li.querySelector('.rank-num').textContent = String(i + 1); });
}
function moveRankItem(list, item, before) {
  if (!item || item === before || item.nextElementSibling === before) return;
  list.insertBefore(item, before || null);
  renumberRank(list);
}
function bindRankList(list) {
  let drag = null;
  list.addEventListener('keydown', event => {
    const item = event.target.closest('li');
    if (!item || !list.contains(item)) return;
    if (event.key === 'ArrowUp' && item.previousElementSibling) {
      event.preventDefault();
      moveRankItem(list, item, item.previousElementSibling);
      item.focus();
    } else if (event.key === 'ArrowDown' && item.nextElementSibling) {
      event.preventDefault();
      moveRankItem(list, item, item.nextElementSibling.nextElementSibling);
      item.focus();
    }
  });
  const endDrag = event => {
    if (!drag) return;
    drag.classList.remove('dragging');
    drag = null;
    renumberRank(list);
    try { list.releasePointerCapture(event.pointerId); } catch (_) {}
  };
  list.addEventListener('pointermove', event => {
    if (!drag) return;
    const y = event.clientY;
    const over = [...list.children].find(row => {
      if (row === drag) return false;
      const box = row.getBoundingClientRect();
      return y >= box.top && y <= box.bottom;
    });
    if (!over) return;
    const mid = over.getBoundingClientRect().top + over.offsetHeight / 2;
    moveRankItem(list, drag, y < mid ? over : over.nextElementSibling);
  });
  list.addEventListener('pointerup', endDrag);
  list.addEventListener('pointercancel', endDrag);
  list.querySelectorAll('.rank-handle').forEach(handle => {
    handle.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      drag = handle.closest('li');
      if (!drag) return;
      drag.classList.add('dragging');
      list.setPointerCapture(event.pointerId);
    });
  });
}
