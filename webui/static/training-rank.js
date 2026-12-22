// The answers of a ranking question: dragged into order by their handle, or moved with the arrow keys.
// From training-drag.js: TrainingDrag. From the theme: esc.
window.TrainingRank = (() => {
  function rowHtml(choice, index) {
    return `<li data-id="${choice.id}" tabindex="0"><span class="rank-num">${index + 1}</span>
      <span class="rank-handle" aria-label="Drag to reorder">⋮⋮</span>
      <span class="rank-label" title="${esc(choice.label)}">${esc(choice.label)}</span></li>`;
  }

  function html(question) {
    return `<ol class="rank" aria-label="Drag to order">${question.choices.map(rowHtml).join('')}</ol>
      <p class="rank-hint">Drag the handle (or focus a row and use the arrow keys).</p>`;
  }

  function bind(list) {
    function move(row, next) {
      list.insertBefore(row, next);
      [...list.children].forEach((item, index) => {
        item.querySelector('.rank-num').textContent = String(index + 1);
      });
    }

    TrainingDrag.bindPointer(list, {itemSelector: 'li', handleSelector: '.rank-handle', move});

    list.addEventListener('keydown', event => {
      const row = event.target.closest('li');
      const isUp = event.key === 'ArrowUp';
      if (!row || (!isUp && event.key !== 'ArrowDown')) return;
      const neighbour = isUp ? row.previousElementSibling : row.nextElementSibling;
      if (!neighbour) return;
      event.preventDefault();
      move(row, isUp ? neighbour : neighbour.nextElementSibling);
      row.focus();
    });
  }

  return {bind, html};
})();
