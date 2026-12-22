// The charts under the play bar: which ones there are, their series (× removes, "+ Add" adds) and "+ Add chart".
// A chart: {canvas, head, block, keys, removable, kind (Series.DISCHARGE or none)}; a discharge chart also has
// tiles (the figures beside it) and geom (flight-discharge-chart.js).
// From flight-*.js: D, activeTab, shownAt, BatteryDialog, ChartPlot, ChartPointer, DischargeChart, FlightBattery,
// FlightModes, Series.
window.Charts = (() => {
  const MAX_CHARTS = 8;
  const FIXED_CHARTS = 2;  // the first ones cannot be removed
  const charts = [];
  const isDischarge = chart => chart.kind === Series.DISCHARGE;
  const shownKeys = chart => chart.keys.filter(Series.isAvailable);

  // ---- Drawing

  // cursor: the path point to mark
  function draw(cursor) {
    FlightModes.draw(cursor);
    for (const chart of charts) {
      if (isDischarge(chart)) DischargeChart.draw(chart, cursor);
      else ChartPlot.draw(chart.canvas, shownKeys(chart), cursor);
    }
  }

  function redraw() {
    if (D) draw(shownAt);
  }

  function redrawWhenShown() {
    if (activeTab === 'path') redraw();
  }

  // ---- The line above a chart: its series and the choices

  const REMOVE_BUTTON = '<button type="button" class="rm" data-remove-chart aria-label="Remove this chart" '
    + 'title="Remove this chart">Remove chart</button>';

  function chipHtml(key) {
    const {color, label} = Series.all[key];
    return `<span class="chip-series" style="--c:${color}"><span class="sw"></span>${esc(label)}`
      + `<button type="button" data-drop="${key}" aria-label="Remove ${esc(label)}">×</button></span>`;
  }

  function optionsHtml([group, keys]) {
    const options = keys.map(key => `<option value="${key}">${esc(Series.all[key].label)}</option>`);
    return `<optgroup label="${group}">${options.join('')}</optgroup>`;
  }

  // "+ Add" with the available series that are not in the chart yet
  function addSeriesHtml(shown) {
    const canAdd = key => Series.isAvailable(key) && !shown.includes(key);
    const groups = Series.groups.map(([group, keys]) => [group, keys.filter(canAdd)]).filter(([, keys]) => keys.length);
    if (!groups.length) return '';
    return '<select class="add-series" aria-label="Add a series to this chart"><option value="">+ Add</option>'
      + groups.map(optionsHtml).join('') + '</select>';
  }

  function headHtml(chart) {
    if (isDischarge(chart)) {
      return '<span class="chart-title">Discharge curve</span>' + FlightBattery.buttonHtml() + REMOVE_BUTTON;
    }
    const keys = shownKeys(chart);
    return keys.map(chipHtml).join('')
      + addSeriesHtml(keys)
      + (keys.length ? '' : '<span class="mute">Add a series to show it here</span>')
      + (Series.usesBatterySettings(keys) ? FlightBattery.buttonHtml() : '')
      + (chart.removable ? REMOVE_BUTTON : '');
  }

  function renderHead(chart) {
    chart.head.innerHTML = headHtml(chart);
  }

  function renderHeads() {
    charts.forEach(renderHead);
  }

  function bindHead(chart) {
    chart.head.onclick = event => {
      if (event.target.closest('[data-battery]')) {
        BatteryDialog.open();
        return;
      }
      const drop = event.target.closest('[data-drop]');
      if (drop) setKeys(chart, chart.keys.filter(key => key !== drop.dataset.drop));
      if (event.target.closest('[data-remove-chart]')) remove(chart);
    };
    chart.head.onchange = event => {
      if (!event.target.matches('.add-series') || !event.target.value) return;
      setKeys(chart, [...chart.keys, event.target.value]);
    };
  }

  function setKeys(chart, keys) {
    chart.keys = keys;
    renderHead(chart);
    redraw();
  }

  // ---- Adding and removing

  function createDiv(className, ...children) {
    const div = document.createElement('div');
    div.className = className;
    div.append(...children);
    return div;
  }

  // kind: Series.DISCHARGE, or none for a chart over time
  function add(keys, removable, kind) {
    if (charts.length >= MAX_CHARTS) return;
    const canvas = document.createElement('canvas');
    const selection = createDiv('chartSel');
    const hover = createDiv('chartHover');
    const tip = createDiv('chartTip');
    const head = createDiv('chartOpts');
    const plot = createDiv('chartCanvas', canvas, selection, hover, tip);
    const chart = {canvas, head, keys: [...keys], removable, kind};
    if (isDischarge(chart)) {
      chart.tiles = createDiv('battery-tiles');
      chart.block = createDiv('chartBlock discharge', head, createDiv('discharge-body', plot, chart.tiles));
      DischargeChart.bindPointer(chart, tip);
    } else {
      chart.block = createDiv('chartBlock', head, plot);
      ChartPointer.bind(canvas, {selection, hover, tip, keys: () => shownKeys(chart)});
    }
    $('charts').appendChild(chart.block);
    bindHead(chart);
    charts.push(chart);
    renderHead(chart);
    renderAddMenu();
  }

  function remove(chart) {
    charts.splice(charts.indexOf(chart), 1);
    chart.block.remove();
    renderAddMenu();
    redraw();
  }

  function canAddPreset([, keys]) {
    if (keys === Series.DISCHARGE) return Series.isAvailable('energyUsed') && !charts.some(isDischarge);
    return !keys.length || keys.some(Series.isAvailable);
  }

  function renderAddMenu() {
    const optionHtml = (preset, i) => canAddPreset(preset) ? `<option value="${i}">${esc(preset[0])}</option>` : '';
    $('addChart').innerHTML = '<option value="">+ Add chart</option>' + Series.presets.map(optionHtml).join('');
    $('addChart').disabled = charts.length >= MAX_CHARTS;
  }

  $('addChart').onchange = () => {
    const preset = Series.presets[+$('addChart').value];
    $('addChart').value = '';
    if (!preset) return;
    const keys = preset[1];
    if (keys === Series.DISCHARGE) add([], true, Series.DISCHARGE);
    else add(keys.filter(Series.isAvailable), true);
    redraw();
  };

  // ---- In a link to this view (flight-link.js): the series of each chart, as height,gs;roll,pitch

  function toLink() {
    return charts.map(chart => isDischarge(chart) ? Series.DISCHARGE : chart.keys.join(',')).join(';');
  }

  function fromLink(text) {
    for (const chart of charts) chart.block.remove();
    charts.length = 0;
    text.split(';').slice(0, MAX_CHARTS).forEach((spec, i) => {
      const removable = i >= FIXED_CHARTS;
      if (spec === Series.DISCHARGE) add([], removable, Series.DISCHARGE);
      else add(spec.split(',').filter(key => Series.all[key]), removable);
    });
    renderAddMenu();
  }

  // ---- Start

  // Once the flight is loaded: only the series it has
  function setup() {
    Series.setup();
    renderHeads();
    renderAddMenu();
  }

  addEventListener('resize', redrawWhenShown);
  addEventListener('nightchange', redrawWhenShown);
  for (const keys of Series.DEFAULTS) add(keys, false);
  return {draw, fromLink, redraw, renderHeads, setup, toLink};
})();
