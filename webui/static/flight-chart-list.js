// The charts on the page: adding, removing and their series.

const MAX_CHARTS = 8;
const charts = [];
const redraw = () => D && drawChart(shownAt);

// Each chart: chips for its series (× removes), a grouped "+ Add" menu of the remaining available series.
function renderChartHead(ch) {
  if (ch.kind === DISCHARGE) {
    ch.head.innerHTML = '<span class="chart-title">Discharge curve</span>' + batteryButton()
      + '<button type="button" class="rm" data-remove-chart aria-label="Remove this chart" title="Remove this chart">Remove chart</button>';
    return;
  }
  const keys = ch.keys.filter(k => available.has(k));
  const left = SERIES_GROUPS.map(([group, ks]) => [group, ks.filter(k => available.has(k) && !keys.includes(k))]).filter(([, ks]) => ks.length);
  ch.head.innerHTML = keys.map(k => `<span class="chip-series" style="--c:${SERIES[k].color}"><span class="sw"></span>${esc(SERIES[k].label)}`
      + `<button type="button" data-drop="${k}" aria-label="Remove ${esc(SERIES[k].label)}">×</button></span>`).join('')
    + (left.length ? `<select class="add-series" aria-label="Add a series to this chart"><option value="">+ Add</option>${left.map(([group, ks]) =>
      `<optgroup label="${group}">${ks.map(k => `<option value="${k}">${esc(SERIES[k].label)}</option>`).join('')}</optgroup>`).join('')}</select>` : '')
    + (!keys.length ? '<span class="mute">Add a series to show it here</span>' : '')
    + (keys.some(k => BATTERY_KEYS.has(k)) ? batteryButton() : '')
    + (ch.removable ? '<button type="button" class="rm" data-remove-chart aria-label="Remove this chart" title="Remove this chart">Remove chart</button>' : '');
}
function addChart(keys, removable, kind) {
  if (charts.length >= MAX_CHARTS) return;
  const block = document.createElement('div');
  block.className = 'chartBlock' + (kind === DISCHARGE ? ' discharge' : '');
  const head = document.createElement('div');
  head.className = 'chartOpts';
  const canvas = document.createElement('canvas');
  const sel = document.createElement('div');
  sel.className = 'chartSel';
  const hover = document.createElement('div');
  hover.className = 'chartHover';
  const tip = document.createElement('div');
  tip.className = 'chartTip';
  const plot = document.createElement('div');
  plot.className = 'chartCanvas';
  plot.append(canvas, sel, hover, tip);
  const ch = {canvas, head, block, keys: [...keys], removable, kind};
  if (kind === DISCHARGE) {
    ch.tiles = document.createElement('div');
    ch.tiles.className = 'battery-tiles';
    const body = document.createElement('div');
    body.className = 'discharge-body';
    body.append(plot, ch.tiles);
    block.append(head, body);
    bindDischargePointer(ch, hover, tip);
  } else {
    block.append(head, plot);
    bindChartPointer(canvas, sel);
    bindChartHover(ch, hover, tip);
  }
  $('charts').appendChild(block);
  head.onclick = e => {
    if (e.target.closest('[data-battery]')) { openBatteryDialog(); return; }
    const drop = e.target.closest('[data-drop]');
    if (drop) { ch.keys = ch.keys.filter(k => k !== drop.dataset.drop); renderChartHead(ch); redraw(); }
    if (e.target.closest('[data-remove-chart]')) {
      charts.splice(charts.indexOf(ch), 1);
      block.remove();
      renderAddChart();
      redraw();
    }
  };
  head.onchange = e => {
    if (!e.target.matches('.add-series') || !e.target.value) return;
    ch.keys.push(e.target.value);
    renderChartHead(ch); redraw();
  };
  charts.push(ch);
  renderChartHead(ch);
  renderAddChart();
}
function renderAddChart() {
  $('addChart').innerHTML = '<option value="">+ Add chart</option>' + CHART_PRESETS
    .map(([label, ks], i) => (ks === DISCHARGE ? available.has('energyUsed') && !charts.some(ch => ch.kind === DISCHARGE)
      : !ks.length || ks.some(k => available.has(k))) ? `<option value="${i}">${esc(label)}</option>` : '').join('');
  $('addChart').disabled = charts.length >= MAX_CHARTS;
}
$('addChart').onchange = () => {
  const preset = CHART_PRESETS[+$('addChart').value];
  $('addChart').value = '';
  if (!preset) return;
  if (preset[1] === DISCHARGE) addChart([], true, DISCHARGE);
  else addChart(preset[1].filter(k => available.has(k)), true);
  redraw();
};
function drawChart(cursor) {
  FlightModes.draw(cursor);
  for (const ch of charts) {
    if (ch.kind === DISCHARGE) drawDischargeChart(ch, cursor);
    else drawSeriesChart(ch.canvas, ch.keys.filter(k => available.has(k)), cursor);
  }
}
addEventListener('resize', () => D && activeTab === 'path' && drawChart(shownAt));
addEventListener('nightchange', () => D && activeTab === 'path' && drawChart(shownAt));
// The two charts of every flight; here, as they use the pointer functions above.
addChart(CHART_DEFAULTS[0], false);
addChart(CHART_DEFAULTS[1], false);
