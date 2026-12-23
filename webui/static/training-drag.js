// Dragging the items of a list into another order by their handle: the trainings, the questions in the editor, the
// answers of a ranking question, the charts of a flight, the parts of an aircraft and the cards in Customize Home.
window.TrainingDrag = (() => {
  const SCROLL_EDGE = 60;  // px from the edge of what scrolls: an item held there scrolls it
  const SCROLL_SPEED = 900;  // px/s at the edge itself and beyond

  const isInside = (position, start, end) => position >= start && position <= end;

  // What scrolls the list: a part of the page around it, or the page. The list can be in a window of its own.
  function scrollerOf(list) {
    const page = list.ownerDocument;
    const {getComputedStyle} = page.defaultView;
    for (let node = list; node && node !== page.body; node = node.parentElement) {
      const canScroll = ['auto', 'scroll'].includes(getComputedStyle(node).overflowY);
      if (canScroll && node.scrollHeight > node.clientHeight) return node;
    }
    return page.scrollingElement;
  }

  // px/s to scroll for a pointer at height y; negative: up. Only towards where it moved from its start, as an item can
  // be picked up near the edge, and not past the end of the list.
  function scrollSpeed(list, scroller, y, start) {
    const isPage = scroller === scroller.ownerDocument.scrollingElement;
    const view = scroller.ownerDocument.defaultView;
    const box = isPage ? {top: 0, bottom: view.innerHeight} : scroller.getBoundingClientRect();
    const top = Math.max(0, box.top);
    const bottom = Math.min(view.innerHeight, box.bottom);
    const part = distance => Math.min(1, Math.max(0, 1 - distance / SCROLL_EDGE));
    const items = list.getBoundingClientRect();
    if (y > start && items.bottom > bottom - SCROLL_EDGE) return SCROLL_SPEED * part(bottom - y);
    if (y < start && items.top < top + SCROLL_EDGE) return -SCROLL_SPEED * part(y - top);
    return 0;
  }

  // The list needs the names (selectors) of its items and their handles. isGrid: items also lie next to each other.
  // move(item, next) puts an item before another one (null: at the end); picked and dropped are optional.
  function bindPointer(list, {itemSelector, handleSelector, isGrid = false, move, picked, dropped}) {
    let dragged = null;
    let pointer = null;  // where it is, {clientX, clientY}

    function isOver(box) {
      if (!isInside(pointer.clientY, box.top, box.bottom)) return false;
      return !isGrid || isInside(pointer.clientX, box.left, box.right);
    }

    function isInFirstHalf(box) {
      if (isGrid) return pointer.clientX < box.left + box.width / 2;
      return pointer.clientY < box.top + box.height / 2;
    }

    function moveToPointer() {
      const over = [...list.querySelectorAll(itemSelector)]
        .find(item => item !== dragged && isOver(item.getBoundingClientRect()));
      if (!over) return;
      const next = isInFirstHalf(over.getBoundingClientRect()) ? over : over.nextElementSibling;
      const isThereAlready = next === dragged || next === dragged.nextElementSibling;
      if (!isThereAlready) move(dragged, next);
    }

    // Each frame of a drag: scrolls along while the pointer is held near the top or bottom
    function scrollAlong() {
      const item = dragged;
      const start = pointer.clientY;
      const scroller = scrollerOf(list);
      const view = list.ownerDocument.defaultView;
      let before = null;
      const step = now => {
        if (dragged !== item) return;
        const seconds = before == null ? 0 : Math.min(0.05, (now - before) / 1000);
        before = now;
        const distance = Math.round(scrollSpeed(list, scroller, pointer.clientY, start) * seconds);
        const top = scroller.scrollTop;
        if (distance) scroller.scrollTo({top: top + distance, behavior: 'instant'});
        if (scroller.scrollTop !== top) moveToPointer();
        view.requestAnimationFrame(step);
      };
      view.requestAnimationFrame(step);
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
      pointer = event;
      scrollAlong();
    });

    list.addEventListener('pointermove', event => {
      if (!dragged) return;
      pointer = event;
      moveToPointer();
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
