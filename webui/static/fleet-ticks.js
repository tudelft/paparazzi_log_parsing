// Unlinked names and Shared names (administrators): tick rows, then "Link to aircraft…" in the selection bar.
const ticks = {unlinked: new Set(), shared: new Set()};
function tick(kind, key, on) { on ? ticks[kind].add(key) : ticks[kind].delete(key); paintBars(); }
function clearTicks(kind) { ticks[kind].clear(); render(); }
function paintBars() {
  for (const kind of ['unlinked', 'shared']) {
    const n = ticks[kind].size;
    $(kind + 'Bar').hidden = !n;
    $(kind + 'SelCount').textContent = `${n} selected`;
  }
}
const tickBox = (kind, key, label) => `<td class="chk"><input type="checkbox" aria-label="Select ${esc(label)}" ${ticks[kind].has(key) ? 'checked' : ''}
  onchange="tick('${kind}', this.dataset.key, this.checked)" data-key="${esc(key)}"></td>`;
