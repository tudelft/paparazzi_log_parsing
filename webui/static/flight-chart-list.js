// The charts under the play bar: which ones there are, their series and "+ Add chart".
// A chart: {canvas, head, block, keys, kind (of Series.KINDS, or none: over time), title}. The keys of an
// X/Y chart are [X, Y], '' when not chosen yet. A discharge chart also has tiles (the figures beside it).
// From flight-*.js: D, activeTab, shownAt, BatteryDialog, ChartExport, ChartHead, ChartPlot, ChartPointer,
// ChartScale, DischargeChart, FilterMenu, FlightModes, MessageDialog, MessageSeries, SavedPlotsDialog, Series,
// SeriesFilter, SpectrumChart, TimeSlider, XyChart. From training-drag.js: TrainingDrag.
window.Charts = (() => {
  const MAX_CHARTS = 8;
  const charts = [];
  const {shownKeys} = ChartHead;
  const isDischarge = chart => chart.kind === Series.DISCHARGE;
  // Those not over time: {bindPointer(chart, {hover, tip}), draw(chart, cursor, paper)}
  const plotOf = kind =>
    ({[Series.DISCHARGE]: DischargeChart, [Series.XY]: XyChart, [Series.SPECTRUM]: SpectrumChart})[kind];

  // ---- Drawing

  // cursor: the path point to mark
  function draw(cursor) {
    TimeSlider.draw();
    FlightModes.draw(cursor);
    for (const chart of charts) drawChart(chart, cursor);
  }

  function drawChart(chart, cursor) {
    if (!chart.kind) ChartPlot.draw(chart.canvas, shownKeys(chart), cursor);
    else plotOf(chart.kind).draw(Object.assign(chart, {shown: shownKeys(chart)}), cursor);
  }

  function redraw() {
    if (D) draw(shownAt);
  }

  function redrawWhenShown() {
    if (activeTab === 'path') redraw();
  }

  // ---- The line above a chart

  function renderHead(chart) {
    if (chart.head.querySelector('.chip-input')) return;  // a name is being typed
    chart.head.innerHTML = ChartHead.html(chart);
  }

  function renderHeads() {
    charts.forEach(renderHead);
    FilterMenu.update();
  }

  function bindHead(chart) {
    chart.head.onclick = event => {
      if (event.target.closest('[data-battery]')) {
        BatteryDialog.open();
        return;
      }
      const name = event.target.closest('[data-rename]');
      if (name) askName(name);
      const filter = event.target.closest('[data-filter]');
      if (filter) FilterMenu.open(chart, filter.dataset.filter, keys => setKeys(chart, keys));
      const drop = event.target.closest('[data-drop]');
      if (drop) setKeys(chart, chart.keys.filter(key => key !== drop.dataset.drop));
      if (event.target.closest('[data-save-plot]')) {
        const {savedId} = chart;
        SavedPlotsDialog.save({series: specOf(chart, shownKeys(chart)), allSeries: specOf(chart, chart.keys), savedId},
          ChartHead.nameOf(chart));
      }
      if (event.target.closest('[data-save-image]')) ChartExport.saveChart(toExport(chart));
      if (event.target.closest('[data-remove-chart]')) remove(chart);
    };
    chart.head.onchange = event => {
      if (!event.target.matches('select')) return;
      const {value: key, dataset: {axis}} = event.target;
      const isAxis = axis != null;
      const use = isAxis ? ([picked]) => setAxis(chart, Number(axis), picked) : picked => addSeries(chart, picked);
      const withFilter = chart.kind === Series.SPECTRUM ? key : MessageSeries.withDefault(key);
      if (key === ChartHead.ANY_MESSAGE) {
        renderHead(chart);  // back to the choice before, for who closes the dialog
        MessageDialog.open(use, {isSingle: isAxis, action: 'Add to chart'});
      } else use([withFilter]);
    };
  }

  function askName(button) {
    const key = button.dataset.rename;
    ChartHead.askName(button, name => {
      if (name != null) Series.rename(key, name);
      renderHeads();
      redraw();
    });
  }

  function setAxis(chart, axis, key) {
    if (key && !Series.find(key)) return;
    MessageSeries.retry(key);
    setKeys(chart, chart.keys.map((old, i) => i === axis ? key : old));
  }

  function addSeries(chart, keys) {
    const added = keys.filter(key => Series.find(key) && !chart.keys.includes(key));
    if (!added.length) return;
    added.forEach(MessageSeries.retry);
    setKeys(chart, [...chart.keys, ...added]);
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

  // An X/Y chart has two; a spectrum is of the logged values
  function keysFor(kind, keys) {
    if (kind === Series.XY) return [keys[0] || '', keys[1] || ''];
    return kind === Series.SPECTRUM ? keys.map(SeriesFilter.baseOf) : [...keys];
  }

  // kind: of Series.KINDS, or none for a chart over time; title and savedId: of a saved plot
  function add(keys, kind, title, savedId) {
    if (charts.length >= MAX_CHARTS) return;
    const canvas = document.createElement('canvas');
    const selection = createDiv('chartSel');
    const hover = createDiv('chartHover');
    const tip = createDiv('chartTip');
    const head = createDiv('chartOpts');
    const plot = createDiv('chartCanvas', canvas, selection, hover, tip);
    const chart = {canvas, head, keys: keysFor(kind, keys)};
    Object.assign(chart, {kind, title, savedId});
    if (isDischarge(chart)) {
      chart.tiles = createDiv('battery-tiles');
      chart.block = createDiv('chartBlock discharge', head, createDiv('discharge-body', plot, chart.tiles));
    } else chart.block = createDiv(`chartBlock ${kind || ''}`.trim(), head, plot);
    if (kind) plotOf(kind).bindPointer(chart, {hover, tip});
    else {
      ChartPointer.bind(canvas, {selection, hover, tip, keys: () => shownKeys(chart)});
      ChartScale.bind(canvas, plot);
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

  // ---- The order: dragged by the handle in the line above a chart, or moved with ↑ and ↓ when that has the focus

  const HANDLE = {itemSelector: '.chartBlock', handleSelector: '[data-move-chart]'};

  function moveBefore(block, next) {
    $('charts').insertBefore(block, next);
    const blocks = [...$('charts').children];
    charts.sort((a, b) => blocks.indexOf(a.block) - blocks.indexOf(b.block));
  }

  function moveByKey(event) {
    const handle = event.target.closest(HANDLE.handleSelector);
    if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();  // not also a key of the replay
    const block = handle.closest(HANDLE.itemSelector);
    const {previousElementSibling: before, nextElementSibling: after} = block;
    if (event.key === 'ArrowUp' && before) moveBefore(block, before);
    if (event.key === 'ArrowDown' && after) moveBefore(block, after.nextElementSibling);
    handle.focus();
    block.scrollIntoView({block: 'nearest'});
  }

  TrainingDrag.bindPointer($('charts'), {...HANDLE, move: moveBefore});
  $('charts').addEventListener('keydown', moveByKey);

  function canAddPreset([, keys]) {
    if (keys === Series.DISCHARGE) return Series.isAvailable('energyUsed') && !charts.some(isDischarge);
    if (keys === Series.SPECTRUM) return MessageSeries.isOffered();
    return keys === Series.XY || !keys.length || keys.some(Series.isAvailable);
  }

  function renderAddMenu() {
    const names = Series.sortedPresets().filter(canAddPreset).map(([name]) => esc(name));
    $('addChart').innerHTML = '<option value="">+ Add chart</option>'
      + names.map(name => `<option value="${name}">${name}</option>`).join('');
    $('addMessage').hidden = !MessageSeries.isOffered();
    const more = [$('addChart'), $('addMessage'), ...$('savedPlotsMenu').querySelectorAll('[data-plot]')];
    for (const control of more) control.disabled = charts.length >= MAX_CHARTS;
  }

  $('addChart').onchange = () => {
    const choice = $('addChart').value;
    $('addChart').value = '';
    const preset = Series.sortedPresets().find(([name]) => name === choice);
    if (!preset) return;
    const keys = preset[1];
    if (Series.KINDS.includes(keys)) add([], keys);
    else add(keys.filter(Series.isAvailable));
    redraw();
    showNewest();
  };

  $('addMessage').onclick = () => MessageDialog.open(addMessageChart, {action: 'Add chart'});

  // A new chart comes below the others, which can be off the screen
  const showNewest = () => charts[charts.length - 1].block.scrollIntoView({block: 'nearest', behavior: 'smooth'});

  function addMessageChart(keys) {
    keys.forEach(Series.find);
    keys.forEach(MessageSeries.retry);
    add(keys);
    redraw();
    showNewest();
  }

  // A saved plot (flight-saved-plots.js)
  function addSaved({kind, keys, names, id}, title) {
    Series.renameAll(names);
    keys.forEach(Series.find);
    keys.forEach(MessageSeries.retry);
    add(keys, kind, title, id);
    renderHeads();  // other charts can have a series that got a name
    redraw();
  }

  // ---- All charts together: a link, a set (flight-saved-plots.js)

  // specs: [{kind, keys, names, title}]
  function replaceAll(specs) {
    for (const chart of charts) chart.block.remove();
    charts.length = 0;
    Series.forgetNames();
    specs.forEach(({names}) => Series.renameAll(names));
    specs.slice(0, MAX_CHARTS).forEach(({kind, keys, title}) => {
      const known = kind === Series.XY ? keys.map(key => Series.find(key) ? key : '') : keys.filter(Series.find);
      known.forEach(MessageSeries.retry);
      add(known, kind, title);
    });
    renderAddMenu();
    redraw();
  }

  const showStandard = () => replaceAll(Series.DEFAULTS.map(keys => ({keys})));

  const isFilled = chart => isDischarge(chart) || shownKeys(chart).length > 0;

  // For a set: also the values that only other flights have, such as the airspeed, but no empty charts
  const toSet = () => charts.filter(isFilled)
    .map(chart => ({name: chart.title || '', series: specOf(chart, chart.keys)}));

  // ---- For an export (flight-chart-export.js), without the empty charts

  function toExport(chart) {
    const {title, kind, canvas} = chart;
    return {title, name: ChartHead.nameOf(chart), keys: shownKeys(chart), kind, original: canvas};
  }

  const allToExport = () => charts.filter(isFilled).map(toExport);

  // paper: {width, height, scale}
  function drawOnPaper(canvas, {keys, kind, original}, paper) {
    if (kind) {
      plotOf(kind).draw({canvas, shown: keys}, null, paper);
      return;
    }
    ChartScale.copy(original, canvas);
    ChartPlot.draw(canvas, keys, null, paper);
  }

  // ---- In a link to this view (flight-link.js): the kind and series of each chart, with the names given,
  // as height,gs=Speed;xy,gs,power

  function specOf({kind}, keys) {
    const entries = keys.map(Series.toEntry);
    return kind ? [kind, ...entries] : entries;
  }

  const toLink = () => charts.map(chart => specOf(chart, chart.keys).join(',')).join(';');

  const fromLink = text => replaceAll(text.split(';').map(spec => Series.split(spec.split(','))));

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
  for (const keys of Series.DEFAULTS) add(keys);
  return {
    addSaved, allToExport, canvases: () => charts.map(({canvas}) => canvas), draw,
    drawOnPaper, fromLink, redraw, renderHeads, renderMenus, replaceAll, setup, showNewest,
    showStandard, toLink, toSet,
  };
})();
