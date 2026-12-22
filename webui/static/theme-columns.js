// fitColumns(table, options): sizes the columns of a table to what its rows hold, so long text gets the width that
// short columns do not need, and the table never scrolls sideways: cells end in an ellipsis, with the full value in a
// tooltip. Call it after each render; it refits by itself when the table's box is resized. The table gets the class
// `fit` (theme.css: fixed layout, one line per cell), and a <colgroup> when it has none.
//
// Each column gets its widest value, header included, at most `cap` px (or its own `caps[index]`). `grow` columns
// (index: weight) share the room that is left. In a narrow window columns shrink in this order:
// 1. the grow columns, to `growMin` (a primary one to its content or `cap`);
// 2. the other columns in proportion, to `min` px;
// 3. the `primary` columns (what names the row: aircraft, log, project, date, …), one that grows first.
// `keep` columns (buttons) never shrink. A column hidden by CSS (for example on a phone) gets no width.
window.fitColumns = (() => {
  const MIN_CONTENT_PX = 40;
  const MIN_PADDING_PX = 16;
  const EXTRA_PX = 4;

  const sum = values => values.reduce((total, value) => total + value, 0);

  function horizontalPadding(element) {
    const style = getComputedStyle(element);
    return parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  }

  // ---- The table

  // Once per table: refit when its box is resized, tooltips on cut-off cells
  function prepare(table) {
    if (table._fitObserver) return;
    table._fitObserver = new ResizeObserver(() => fitColumns(table, table._fitOptions));
    table._fitObserver.observe(table.parentElement);
    table.classList.add('fit');
    table.addEventListener('mouseover', event => {
      const cell = event.target.closest('th, td');
      if (cell && !cell.title && cell.scrollWidth > cell.clientWidth + 1) cell.title = cell.textContent.trim();
    });
  }

  // The <colgroup>, with a <col> for each column
  function columnGroup(table, count) {
    const group = table.querySelector(':scope > colgroup')
      || table.insertBefore(document.createElement('colgroup'), table.firstChild);
    while (group.children.length < count) group.appendChild(document.createElement('col'));
    while (group.children.length > count) group.lastChild.remove();
    return group;
  }

  // A header that is cut off still names its column on hover
  function titleHeaders(head) {
    for (const cell of head.cells) {
      const text = cell.textContent.replace(/[▲▼]/g, '').trim();
      if (!text || (cell.title && !cell.dataset.fitTitle)) continue;
      cell.title = text;
      cell.dataset.fitTitle = '1';
    }
  }

  // The width of each column's widest value with its padding; 0 for a hidden column
  function contentWidths(table, head, isHidden) {
    const count = head.cells.length;
    const bodyRows = [...table.tBodies].flatMap(body => [...body.rows]);
    const rows = [head, ...bodyRows].filter(row => row.cells.length === count);
    const range = document.createRange();

    function textWidth(cell) {
      range.selectNodeContents(cell);
      return Math.ceil(range.getBoundingClientRect().width);
    }

    return isHidden.map((hidden, index) => {
      // from the header and the first cell (a number column has more on the right)
      const paddings = rows.slice(0, 2).map(row => horizontalPadding(row.cells[index]));
      const padding = Math.max(MIN_PADDING_PX, ...paddings) + EXTRA_PX;
      if (hidden) return 0;
      return Math.max(MIN_CONTENT_PX, ...rows.map(row => textWidth(row.cells[index]) + padding));
    });
  }

  // ---- The widths. columns: [{content, weight, isHidden, isKept, isPrimary, cap, width}]

  function wantedWidth(column, growMin) {
    if (column.isHidden || column.isKept) return column.content;
    if (column.weight) return Math.max(growMin, column.content);
    return Math.min(column.cap, column.content);
  }

  // The room left goes to the grow columns, or to all when there is none
  function widen(columns, available) {
    const used = sum(columns.map(column => column.width));
    const weights = sum(columns.map(column => column.weight));
    const spare = available - used;
    for (const column of columns) {
      column.width += weights ? spare * column.weight / weights : spare * column.width / used;
    }
  }

  // Takes the width needed from these columns, each in proportion to what it has above its floor
  function shrink(all, some, available, floor) {
    const over = sum(all.map(column => column.width)) - available;
    const rooms = some.map(column => Math.max(0, column.width - floor(column)));
    const room = sum(rooms);
    if (over <= 0 || room <= 0) return;
    some.forEach((column, index) => {
      column.width -= Math.min(over, room) * rooms[index] / room;
    });
  }

  function narrow(columns, available, {growMin, min, cap}) {
    const smallest = column => Math.min(column.content, min);
    const growFloor = column => column.isPrimary ? Math.max(growMin, Math.min(cap, column.content)) : growMin;
    const take = (isTaken, floor) => shrink(columns, columns.filter(isTaken), available, floor);
    take(column => column.weight, growFloor);
    take(column => !column.isKept && !column.isPrimary, smallest);
    // a long primary text before a short one (a date)
    take(column => column.isPrimary && column.weight, () => growMin);
    take(column => column.isPrimary, smallest);
    squeeze(columns, available);
  }

  // Still too wide: all but the kept columns in proportion, below their floors
  function squeeze(columns, available) {
    const kept = sum(columns.filter(column => column.isKept).map(column => column.width));
    const rest = sum(columns.map(column => column.width)) - kept;
    if (rest + kept <= available) return;
    for (const column of columns) {
      if (!column.isKept) column.width = column.width * Math.max(0, available - kept) / rest;
    }
  }

  // ----

  function fitColumns(table, {grow = {}, keep = [], primary = [], cap = 280, caps = {}, growMin = 140, min = 48} = {}) {
    const available = table.parentElement.clientWidth - horizontalPadding(table.parentElement);
    const head = table.tHead && table.tHead.rows[0];
    table._fitOptions = {grow, keep, primary, cap, caps, growMin, min};
    prepare(table);
    if (!available || !head) return;  // hidden: refit when shown (the observer)
    const group = columnGroup(table, head.cells.length);
    titleHeaders(head);

    const isHidden = [...head.cells].map(cell => !cell.getClientRects().length);
    const columns = contentWidths(table, head, isHidden).map((content, index) => ({
      content,
      isHidden: isHidden[index],
      weight: isHidden[index] ? 0 : grow[index] || 0,
      isKept: keep.includes(index),
      isPrimary: primary.includes(index),
      cap: caps[index] || cap,
    }));
    for (const column of columns) column.width = wantedWidth(column, growMin);
    if (available >= sum(columns.map(column => column.width))) widen(columns, available);
    else narrow(columns, available, {growMin, min, cap});

    columns.forEach((column, index) => {
      const {style} = group.children[index];
      style.width = `${Math.floor(column.width)}px`;
      style.display = column.isHidden ? 'none' : '';  // else the cells after it move one column to the left
    });
  }

  return fitColumns;
})();
