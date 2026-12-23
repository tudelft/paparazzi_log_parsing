// The page buttons under the Flights and Log files tables.
function pager(id, key, total, redraw) {
  const p = pages[key], last = Math.max(0, Math.ceil(total / p.size) - 1);
  p.page = Math.min(p.page, last);
  const el = $(id);
  window.viewState.rowsPager(el, p.page, p.size, total, n => { p.page = n; window.viewState.save(true); redraw(); window.viewState.ready(); },
    s => { p.size = s; p.page = 0; window.viewState.save(true); redraw(); });
  return [p.page * p.size, Math.min(total, (p.page + 1) * p.size)];
}
