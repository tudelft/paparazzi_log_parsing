// The tick boxes of Unlinked names and Shared names, and the bar with "Link to aircraft…" that shows while any is
// ticked. kind is 'unlinked' or 'shared'; the keys are those of fleet-unlinked.js and fleet-shared.js.
// From fleet-state.js: $. From fleet-page.js: FleetPage. From the theme: esc.
window.FleetTicks = (() => {
  const ticked = {unlinked: new Set(), shared: new Set()};

  function paintBars() {
    for (const [kind, keys] of Object.entries(ticked)) {
      $(kind + 'Bar').hidden = !keys.size;
      $(kind + 'SelCount').textContent = `${keys.size} selected`;
    }
  }

  function set(kind, key, isTicked) {
    if (isTicked) ticked[kind].add(key);
    else ticked[kind].delete(key);
    paintBars();
  }

  // Without drawing
  const forget = kind => ticked[kind].clear();

  function clear(kind) {
    forget(kind);
    FleetPage.render();
  }

  // After a load: without the ticks whose row is gone. isInList(key) tells whether it is still there.
  function forgetMissing(kind, isInList) {
    for (const key of ticked[kind]) {
      if (!isInList(key)) ticked[kind].delete(key);
    }
  }

  const cellHtml = (kind, key, label) => `<td class="chk"><input type="checkbox" aria-label="Select ${esc(label)}"
    ${ticked[kind].has(key) ? 'checked' : ''} data-key="${esc(key)}"
    onchange="FleetTicks.set('${kind}', this.dataset.key, this.checked)"></td>`;

  return {cellHtml, clear, forget, forgetMissing, keys: kind => [...ticked[kind]], paintBars, set};
})();
