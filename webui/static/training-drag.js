// Dragging the items of a list into another order by their handle: the trainings, the questions in the editor, the
// answers of a ranking question and the charts of a flight.
window.TrainingDrag = (() => {
  const isInside = (position, start, end) => position >= start && position <= end;

  // The list needs the names (selectors) of its items and their handles. isGrid: items also lie next to each other.
  // move(item, next) puts an item before another one (null: at the end); picked and dropped are optional.
  function bindPointer(list, {itemSelector, handleSelector, isGrid = false, move, picked, dropped}) {
    let dragged = null;

    function isOver(event, box) {
      if (!isInside(event.clientY, box.top, box.bottom)) return false;
      return !isGrid || isInside(event.clientX, box.left, box.right);
    }

    function isInFirstHalf(event, box) {
      if (isGrid) return event.clientX < box.left + box.width / 2;
      return event.clientY < box.top + box.height / 2;
    }

    list.addEventListener('pointerdown', event => {
      const handle = event.target.closest(handleSelector);
      const isOtherButton = event.pointerType === 'mouse' && event.button !== 0;
      if (!handle || isOtherButton) return;
      event.preventDefault();
      dragged = handle.closest(itemSelector);
      picked?.();
      dragged.classList.add('dragging');
      list.setPointerCapture(event.pointerId);
    });

    list.addEventListener('pointermove', event => {
      if (!dragged) return;
      const over = [...list.querySelectorAll(itemSelector)]
        .find(item => item !== dragged && isOver(event, item.getBoundingClientRect()));
      if (!over) return;
      const next = isInFirstHalf(event, over.getBoundingClientRect()) ? over : over.nextElementSibling;
      const isThereAlready = next === dragged || next === dragged.nextElementSibling;
      if (!isThereAlready) move(dragged, next);
    });

    function endDrag(event) {
      if (!dragged) return;
      dragged.classList.remove('dragging');
      dragged = null;
      try {
        list.releasePointerCapture(event.pointerId);
      } catch {
        // The browser released it already
      }
      dropped?.();
    }
    list.addEventListener('pointerup', endDrag);
    list.addEventListener('pointercancel', endDrag);
  }

  // A list whose order is saved at once: items carry data-id, save(ids) gets the new order. The arrow keys move the
  // item of the handle that has the focus.
  function bindSaved(list, {itemSelector, handleSelector, isGrid = false, save}) {
    const backKeys = isGrid ? ['ArrowUp', 'ArrowLeft'] : ['ArrowUp'];
    const forwardKeys = isGrid ? ['ArrowDown', 'ArrowRight'] : ['ArrowDown'];
    let orderBefore = '';

    const order = () => [...list.querySelectorAll(itemSelector)].map(item => Number(item.dataset.id));
    const move = (item, next) => list.insertBefore(item, next);
    const rememberOrder = () => {
      orderBefore = order().join();
    };
    const saveIfChanged = () => {
      const ids = order();
      if (ids.join() !== orderBefore) save(ids);
    };

    bindPointer(list, {itemSelector, handleSelector, isGrid, move, picked: rememberOrder, dropped: saveIfChanged});

    list.addEventListener('keydown', event => {
      const handle = event.target.closest(handleSelector);
      const item = handle?.closest(itemSelector);
      const isBack = backKeys.includes(event.key);
      if (!item || (!isBack && !forwardKeys.includes(event.key))) return;
      event.preventDefault();
      rememberOrder();
      const neighbour = isBack ? item.previousElementSibling : item.nextElementSibling;
      // The row of a new question has no id: it stays last
      if (neighbour?.dataset.id) move(item, isBack ? neighbour : neighbour.nextElementSibling);
      handle.focus();
      saveIfChanged();
    });
  }

  return {bindPointer, bindSaved};
})();
