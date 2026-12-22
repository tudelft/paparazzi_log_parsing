// The Columns menu of a table: tick the columns to show, and drag them by ⋮⋮ (or use the arrow keys on it) into another
// order. The order is kept per browser. Used by Logbook, Aircraft, People and the
// item pages (detail-tables.js). From the theme: esc.
//
// const columns = TableColumns.create({
//   columns,           // [{key, label, title, isFixed, isPinned}] in the default order. isFixed: always shown;
//                      // isPinned: only in the menu, for a column that stays first (the tick boxes)
//   isAvailable,       // (column) => whether this viewer may get it; optional
//   orderKey,          // localStorage key of the order
//   button, form,      // the elements of the menu
//   isShown, setShown, // (column) => boolean, (key, isOn) => void; the page keeps which columns are shown
//   showAll,           // {label, run}: the button that restores the shown columns
//   onOrder,           // after the user changed the order
// });
// columns.inOrder() gives the columns in the order in use. A page that draws its rows in the default order gives each
// cell data-col="<key>" and calls columns.arrange(table) after drawing; columns.hide(selector of the table, keys) hides
// columns.
window.TableColumns = (() => {
  // A saved order may lack columns of a later version: each comes after the column it follows by default
  function mergeOrder(saved, defaults) {
    const order = [...new Set(saved)].filter(key => defaults.includes(key));
    defaults.forEach((key, index) => {
      if (!order.includes(key)) order.splice(order.indexOf(defaults[index - 1]) + 1, 0, key);
    });
    return order;
  }

  function readOrder(storageKey) {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch (error) {
      return [];
    }
  }

  function saveOrder(storageKey, order, isDefault) {
    try {
      if (isDefault) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, JSON.stringify(order));
    } catch (error) {}  // not kept in a browser without storage
  }

  // Cells without data-col (expand arrow, tick box, Edit) and rows without any (an opened row) stay as they are
  function arrangeRow(row, order) {
    const cells = new Map([...row.cells].filter(cell => cell.dataset.col).map(cell => [cell.dataset.col, cell]));
    const wanted = order.filter(key => cells.has(key));
    if (wanted.join('\n') === [...cells.keys()].join('\n')) return;
    const cellAfter = [...cells.values()].pop().nextElementSibling;
    for (const key of wanted) row.insertBefore(cells.get(key), cellAfter);
  }

  function rowHtml(column, isOn) {
    const title = column.title ? ` title="${esc(column.title)}"` : '';
    const label = esc(column.label);
    const handle = column.isPinned ? '<span class="col-handle"></span>'
      : `<button type="button" class="col-handle" aria-label="Move ${label}: drag, or use the arrow keys"
          title="Drag to move (or focus and use the arrow keys)">⋮⋮</button>`;
    return `<li data-key="${esc(column.key)}"${column.isPinned ? ' data-pinned' : ''}>${handle}
      <label${title}><input type="checkbox" value="${esc(column.key)}"${isOn ? ' checked' : ''}${
        column.isFixed ? ' disabled' : ''}> ${label}</label></li>`;
  }

  // Puts a row in the place of another by moving the rows between them: the row itself stays in the page, so it keeps
  // the pointer and the focus
  function moveRow(row, target) {
    const rows = [...row.parentElement.children];
    const from = rows.indexOf(row);
    const to = rows.indexOf(target);
    if (to > from) row.before(...rows.slice(from + 1, to + 1));
    else row.after(...rows.slice(to, from));
    row.scrollIntoView({block: 'nearest'});
  }

  function create({columns, isAvailable = () => true, orderKey, button, form, isShown, setShown, showAll, onOrder}) {
    const pinned = columns.filter(column => column.isPinned);
    const movable = columns.filter(column => !column.isPinned);
    const defaults = movable.map(column => column.key);
    const byKey = new Map(movable.map(column => [column.key, column]));
    const hideStyle = document.head.appendChild(document.createElement('style'));
    let order = mergeOrder(readOrder(orderKey), defaults);
    let dragged = null;

    const isDefault = () => order.join('\n') === defaults.join('\n');
    const inOrder = () => order.map(key => byKey.get(key));
    const movableRows = () => [...form.querySelectorAll('li:not([data-pinned])')];

    // ---- The order

    function setOrder(keys) {
      if (keys.join('\n') === order.join('\n')) return;
      order = keys;
      saveOrder(orderKey, order, isDefault());
      form.querySelector('[data-reset-order]').disabled = isDefault();
      onOrder();
    }

    // The columns of the menu take the places they had together; one this viewer does not get keeps its own
    function takeOrder() {
      const keys = movableRows().map(row => row.dataset.key);
      const next = [...keys];
      setOrder(order.map(key => keys.includes(key) ? next.shift() : key));
    }

    function moveByKey(event) {
      const row = event.target.closest('button.col-handle')?.closest('li');
      const step = {ArrowUp: -1, ArrowDown: 1}[event.key];
      if (!row || !step) return;
      event.preventDefault();
      const rows = movableRows();
      const target = rows[rows.indexOf(row) + step];
      if (!target) return;
      moveRow(row, target);
      takeOrder();
      const place = movableRows().indexOf(row) + 1;
      form.querySelector('[role="status"]').textContent = `${byKey.get(row.dataset.key).label}: ${place} of ${rows.length}`;
    }

    function startDrag(event) {
      const handle = event.target.closest('button.col-handle');
      if (!handle || event.button !== 0) return;
      event.preventDefault();  // no text selection
      handle.focus();
      handle.setPointerCapture(event.pointerId);
      dragged = handle.closest('li');
      dragged.classList.add('dragging');
    }

    function drag(event) {
      if (!dragged) return;
      const rows = movableRows();
      const target = rows.find(row => event.clientY < row.getBoundingClientRect().bottom) || rows[rows.length - 1];
      if (target !== dragged) moveRow(dragged, target);
    }

    function endDrag() {
      if (!dragged) return;
      dragged.classList.remove('dragging');
      dragged = null;
      takeOrder();
    }

    // ---- The menu

    function paint() {
      const listed = [...pinned, ...inOrder()].filter(isAvailable);
      form.innerHTML = `<ol class="col-list">${listed.map(column => rowHtml(column, isShown(column))).join('')}</ol>
        <div class="col-actions">
          <button type="button" class="sec" data-show-all>${esc(showAll.label)}</button>
          <button type="button" class="sec" data-reset-order${isDefault() ? ' disabled' : ''}>Default order</button>
          <button type="button" class="sec" data-close>Close</button></div>
        <span class="sr-only" role="status"></span>`;
    }

    function toggle() {
      const isOpening = form.hidden;
      dragged = null;
      if (isOpening) paint();
      form.hidden = !isOpening;
      button.setAttribute('aria-expanded', String(isOpening));
    }

    button.onclick = toggle;
    form.onsubmit = event => event.preventDefault();
    form.onchange = event => setShown(event.target.value, event.target.checked);
    form.onclick = event => {
      if (event.target.closest('[data-close]')) toggle();
      if (event.target.closest('[data-show-all]')) showAll.run();
      else if (event.target.closest('[data-reset-order]')) setOrder(defaults);
      else return;
      paint();
      form.querySelector('[data-show-all]').focus();  // the pressed button was redrawn
    };
    form.addEventListener('keydown', moveByKey);
    form.addEventListener('pointerdown', startDrag);
    form.addEventListener('pointermove', drag);
    form.addEventListener('pointerup', endDrag);
    form.addEventListener('pointercancel', endDrag);
    document.addEventListener('click', event => {
      // composedPath: a button that was just redrawn is no longer in the menu
      const isInside = event.composedPath().some(element => element === form || element === button);
      if (!form.hidden && !isInside) toggle();
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || form.hidden) return;
      toggle();
      button.focus();
    });

    return {
      inOrder,
      arrange: table => {
        const keys = [...pinned.map(column => column.key), ...order];
        for (const row of table.rows) arrangeRow(row, keys);
      },
      hide: (selector, keys) => {
        hideStyle.textContent = keys.map(key => `${selector} [data-col=${JSON.stringify(key)}] { display:none; }`).join('\n');
      },
    };
  }

  return {create, mergeOrder};
})();
