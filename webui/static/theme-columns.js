// Size a fixed-layout table's columns to what its rows hold, so long text gets the width short columns do not need:
// each column gets its widest value (header included, at most `cap` px, or its own `caps[index]`); `grow` columns (index: weight) share the
// rest. In a narrow window the grow columns shrink first (to `growMin`), then the other columns in proportion (to
// `min` px), then the `primary` columns (the one that names the row: aircraft, log, project, date, …), which keep their
// width until then (a primary grow column to `growMin` first); the `keep` columns (buttons) never shrink. A column
// hidden by CSS (display:none, for example on a phone) gets no width. So the table never scrolls sideways: cells end in an ellipsis,
// the full value in a tooltip (set on hover). The table gets the class `fit` (theme.css: fixed layout, one line per
// cell). Call it after each render; it adds a <colgroup> when there is none and refits when the table's box is resized.
window.fitColumns = function (table, {grow = {}, keep = [], primary = [], cap = 280, caps = {}, growMin = 140, min = 48} = {}) {
  const box = table.parentElement, style = getComputedStyle(box);
  const avail = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const head = table.tHead && table.tHead.rows[0];
  table._fitOptions = {grow, keep, primary, cap, caps, growMin, min};
  if (!table._fitObserver) {
    table._fitObserver = new ResizeObserver(() => window.fitColumns(table, table._fitOptions));
    table._fitObserver.observe(box);
    table.classList.add('fit');
    table.addEventListener('mouseover', e => {  // the full value of a cut-off cell on hover
      const c = e.target.closest('th, td');
      if (c && !c.title && c.scrollWidth > c.clientWidth + 1) c.title = c.textContent.trim();
    });
  }
  if (!avail || !head) return;  // hidden: refit when shown (the observer)
  let group = table.querySelector(':scope > colgroup');
  if (!group) group = table.insertBefore(document.createElement('colgroup'), table.firstChild);
  const n = head.cells.length;
  while (group.children.length < n) group.appendChild(document.createElement('col'));
  while (group.children.length > n) group.lastChild.remove();
  [...head.cells].forEach(c => {  // a header cut off still names its column on hover
    const text = c.textContent.replace(/[▲▼]/g, '').trim();
    if (text && (!c.title || c.dataset.fitTitle)) { c.title = text; c.dataset.fitTitle = '1'; }
  });
  const range = document.createRange();
  const rows = [head, ...[...table.tBodies].flatMap(b => [...b.rows])].filter(r => r.cells.length === n);
  // each column's padding, from its header and first cell (a number column has more on the right)
  const padding = c => { const st = getComputedStyle(c); return parseFloat(st.paddingLeft) + parseFloat(st.paddingRight); };
  const pad = [...Array(n).keys()].map(i => Math.max(16, ...rows.slice(0, 2).map(r => padding(r.cells[i]))) + 4);
  const textWidth = (el, i) => { range.selectNodeContents(el); return Math.ceil(range.getBoundingClientRect().width) + pad[i]; };
  const idx = [...Array(n).keys()], sum = a => a.reduce((s, w) => s + w, 0);
  const weight = idx.map(i => grow[i] || 0), isKeep = i => keep.includes(i), isPrimary = i => primary.includes(i);
  const hidden = idx.map(i => !head.cells[i].getClientRects().length);  // a column hidden by CSS (on a phone) gets none
  hidden.forEach((h, i) => { if (h) weight[i] = 0; });
  const content = idx.map(i => hidden[i] ? 0 : Math.max(40, ...rows.map(r => textWidth(r.cells[i], i))));
  const width = idx.map(i => hidden[i] || isKeep(i) ? content[i] : weight[i] ? Math.max(growMin, content[i]) : Math.min(caps[i] || cap, content[i]));
  const spare = avail - sum(width);
  if (spare >= 0) {  // wide: the room left goes to the grow columns (or to all, when there is none)
    const base = sum(width), growSum = sum(weight);
    idx.forEach(i => { width[i] += growSum ? spare * weight[i] / growSum : spare * width[i] / base; });
  } else {
    // take the width needed from `cols`, each in proportion to what it has above its floor
    const shrink = (cols, floor) => {
      const over = sum(width) - avail, room = cols.map(i => Math.max(0, width[i] - floor(i))), total = sum(room);
      if (over > 0 && total > 0) cols.forEach((i, k) => { width[i] -= Math.min(over, total) * room[k] / total; });
    };
    const lo = i => Math.min(content[i], min);
    // a primary grow column goes down to its content width (at most `cap`), the others to growMin
    shrink(idx.filter(i => weight[i]), i => isPrimary(i) ? Math.max(growMin, Math.min(cap, content[i])) : growMin);
    shrink(idx.filter(i => !isKeep(i) && !isPrimary(i)), lo);
    shrink(idx.filter(i => isPrimary(i) && weight[i]), () => growMin);  // a long primary text before a short one (a date)
    shrink(idx.filter(i => isPrimary(i)), lo);
    const kept = sum(width.filter((_, i) => isKeep(i))), rest = sum(width) - kept;
    if (rest + kept > avail) idx.forEach(i => { if (!isKeep(i)) width[i] = width[i] * Math.max(0, avail - kept) / rest; });
  }
  // a hidden column's <col> is hidden too, or the cells after it would move one column to the left
  [...group.children].forEach((col, i) => { col.style.width = `${Math.floor(width[i])}px`; col.style.display = hidden[i] ? 'none' : ''; });
};
