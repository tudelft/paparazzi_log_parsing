// The charts under the play bar: which ones there are, their series (× removes, "+ Add" adds) and "+ Add chart".
// A chart: {canvas, head, block, keys, removable, kind (Series.DISCHARGE or none), title}; a discharge chart also
// has tiles (the figures beside it) and geom (flight-discharge-chart.js).
// From flight-*.js: D, activeTab, shownAt, BatteryDialog, ChartExport, ChartPlot, ChartPointer, DischargeChart,
// FlightBattery, FlightModes, MessageDialog, MessageSeries, SavedPlots, SavedPlotsDialog, Series.
window.Charts = (() => {
  const MAX_CHARTS = 8;
  const ANY_MESSAGE = 'any-message';  // the choice that opens MessageDialog
  const SAVED = 'saved:';  // and the id of a saved plot
  const MANAGE_PLOTS = 'manage-plots';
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

  const SAVE_BUTTON = '<button type="button" class="rm" data-save-plot '
    + 'title="Save this chart for the project or aircraft">Save plot…</button>';

  const IMAGE_BUTTON = '<button type="button" class="rm" data-save-image '
    + 'title="Save this chart as an image (PNG)">Save image</button>';

  function chipHtml(key) {
    const {color, label, note, ownLines} = Series.all[key];
    const colors = ownLines?.length ? ownLines.map(line => line.color) : [color];
    const swatches = colors.map(lineColor => `<span class="sw" style="--c:${lineColor}"></span>`).join('');
    return `<span class="chip-series">${swatches}${esc(label)}`
      + (note ? ` <span class="mute">${esc(note)}</span>` : '')
      + `<button type="button" data-drop="${key}" aria-label="Remove ${esc(label)}">×</button></span>`;
  }

  function optionsHtml([group, keys]) {
    const options = keys.map(key => `<option value="${key}">${esc(Series.all[key].label)}</option>`);
    return `<optgroup label="${group}">${options.join('')}</optgroup>`;
  }

  const anyMessageHtml = () =>
    MessageSeries.isOffered() ? `<option value="${ANY_MESSAGE}">Any message…</option>` : '';

  // "+ Add" with the available series that are not in the chart yet
  function addSeriesHtml(shown) {
    const canAdd = key => Series.isAvailable(key) && !shown.includes(key);
    const groups = Series.groups.map(([group, keys]) => [group, keys.filter(canAdd)]).filter(([, keys]) => keys.length);
    if (!groups.length && !MessageSeries.isOffered()) return '';
    return '<select class="add-series" aria-label="Add a series to this chart"><option value="">+ Add</option>'
      + anyMessageHtml() + groups.map(optionsHtml).join('') + '</select>';
  }

  function headHtml(chart) {
    if (isDischarge(chart)) {
      return '<span class="chart-title">Discharge curve</span>' + FlightBattery.buttonHtml()
        + `<span class="chart-buttons">${IMAGE_BUTTON}${REMOVE_BUTTON}</span>`;
    }
    const keys = shownKeys(chart);
    return (chart.title ? `<span class="chart-title">${esc(chart.title)}</span>` : '')
      + keys.map(chipHtml).join('')
      + addSeriesHtml(keys)
      + (keys.length ? '' : '<span class="mute">Add a series to show it here</span>')
      + (Series.usesBatterySettings(keys) ? FlightBattery.buttonHtml() : '')
      + '<span class="chart-buttons">'
      + (keys.length ? IMAGE_BUTTON : '')
      + (keys.length && SavedPlots.canSave() ? SAVE_BUTTON : '')
      + (chart.removable ? REMOVE_BUTTON : '')
      + '</span>';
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
      if (event.target.closest('[data-save-plot]')) SavedPlotsDialog.save(shownKeys(chart), chart.title);
      if (event.target.closest('[data-save-image]')) ChartExport.saveChart(toExport(chart));
      if (event.target.closest('[data-remove-chart]')) remove(chart);
    };
    chart.head.onchange = event => {
      if (!event.target.matches('.add-series') || !event.target.value) return;
      const key = event.target.value;
      event.target.value = '';
      if (key === ANY_MESSAGE) MessageDialog.open(picked => addSeries(chart, picked));
      else addSeries(chart, key);
    };
  }

  function addSeries(chart, key) {
    if (!Series.find(key) || chart.keys.includes(key)) return;
    MessageSeries.retry(key);
    setKeys(chart, [...chart.keys, key]);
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

  // kind: Series.DISCHARGE, or none for a chart over time; title: of a saved plot
  function add(keys, removable, kind, title) {
    if (charts.length >= MAX_CHARTS) return;
    const canvas = document.createElement('canvas');
    const selection = createDiv('chartSel');
    const hover = createDiv('chartHover');
    const tip = createDiv('chartTip');
    const head = createDiv('chartOpts');
    const plot = createDiv('chartCanvas', canvas, selection, hover, tip);
    const chart = {canvas, head, keys: [...keys], removable, kind, title};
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

  // The saved plots of the project and aircraft
  function savedPlotsHtml() {
    const options = SavedPlots.all().map(({id, name}) => `<option value="${SAVED}${id}">${esc(name)}</option>`);
    if (SavedPlots.canSave()) options.push(`<option value="${MANAGE_PLOTS}">Manage saved plots…</option>`);
    return options.length ? `<optgroup label="Saved plots">${options.join('')}</optgroup>` : '';
  }

  function renderAddMenu() {
    const optionHtml = (preset, i) => canAddPreset(preset) ? `<option value="${i}">${esc(preset[0])}</option>` : '';
    $('addChart').innerHTML = '<option value="">+ Add chart</option>' + Series.presets.map(optionHtml).join('')
      + savedPlotsHtml();
    $('addMessage').hidden = !MessageSeries.isOffered();
    $('addChart').disabled = $('addMessage').disabled = charts.length >= MAX_CHARTS;
  }

  $('addChart').onchange = () => {
    const choice = $('addChart').value;
    $('addChart').value = '';
    if (choice === MANAGE_PLOTS) {
      SavedPlotsDialog.manage();
      return;
    }
    if (choice.startsWith(SAVED)) {
      SavedPlots.addToCharts(Number(choice.slice(SAVED.length)));
      showNewest();
      return;
    }
    const preset = choice && Series.presets[+choice];
    if (!preset) return;
    const keys = preset[1];
    if (keys === Series.DISCHARGE) add([], true, Series.DISCHARGE);
    else add(keys.filter(Series.isAvailable), true);
    redraw();
    showNewest();
  };

  $('addMessage').onclick = () => MessageDialog.open(addMessageChart);

  // A new chart comes below the others, which can be off the screen
  const showNewest = () => charts[charts.length - 1].block.scrollIntoView({block: 'nearest', behavior: 'smooth'});

  function addMessageChart(key) {
    Series.find(key);
    MessageSeries.retry(key);
    add([key], true);
    redraw();
    showNewest();
  }

  // A saved plot (flight-saved-plots.js)
  function addSaved(keys, title) {
    keys.forEach(Series.find);
    keys.forEach(MessageSeries.retry);
    add(keys, true, undefined, title);
    redraw();
  }

  // ---- For an export (flight-chart-export.js): {title, keys, isDischarge}, without the empty charts

  function toExport(chart) {
    return {title: chart.title, keys: shownKeys(chart), isDischarge: isDischarge(chart)};
  }

  const allToExport = () => charts.map(toExport).filter(({keys, isDischarge: isCurve}) => isCurve || keys.length);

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
      else add(spec.split(',').filter(key => Series.find(key)), removable);
    });
    renderAddMenu();
  }

  // ---- Start

  // Once more series are known (flight-message-series.js)
  function renderMenus() {
    renderHeads();
    renderAddMenu();
  }

  // Once the flight is loaded: only the series it has
  function setup() {
    Series.setup();
    renderMenus();
  }

  addEventListener('resize', redrawWhenShown);
  addEventListener('nightchange', redrawWhenShown);
  for (const keys of Series.DEFAULTS) add(keys, false);
  return {addSaved, allToExport, draw, fromLink, redraw, renderHeads, renderMenus, setup, toLink};
})();
