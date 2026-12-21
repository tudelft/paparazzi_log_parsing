// The values a chart can show, and which charts are on the page.

const euler = (p, k) => p.attitude?.euler_deg?.[k] ?? null;
const acc = (p, k) => p.ins?.acceleration_ned_ms2?.[k] ?? null;
const SERIES = {
  height: {label: 'Height', unit: 'm', color: '#1f6feb', val: alt},
  baro: {label: 'Baro altitude', unit: 'm', color: '#0550ae', val: p => p.position?.baro_alt_m ?? null},
  volt: {label: 'Battery', unit: 'V', color: '#bf8700', val: p => p.battery_voltage_v ?? null},
  // battery.js: per cell with the cells of the airframe; at rest = under load + I·R, R fitted over the whole log
  cell: {label: 'Cell voltage', unit: 'V/cell', color: '#bf8700', noZero: true, val: p => p.battery?.cell ?? null},
  cellRest: {label: 'Cell at rest', unit: 'V/cell', color: '#8a8f98', noZero: true, val: p => p.battery?.rest ?? null},
  current: {label: 'Current', unit: 'A', color: '#cf222e', val: p => p.battery_current_a ?? null},
  power: {label: 'Power', unit: 'W', color: '#8250df', val: p => p.battery?.power ?? null},
  energyUsed: {label: 'Energy used', unit: 'Wh', color: '#0a7d6f', val: p => p.battery?.wh ?? null},
  energyLeft: {label: 'Energy left', unit: '%', color: '#1a7f37', val: p => p.battery?.left != null ? p.battery.left * 100 : null},
  ping: {label: 'Ping', unit: 'ms', color: '#0a7d6f', val: p => p.link?.ping_ms ?? null},
  linkGap: {label: 'Longest link gap', unit: 's', color: '#cf222e', val: p => p.link?.max_gap_ms != null ? p.link.max_gap_ms / 1000 : null},
  uplinkLost: {label: 'Uplink silence (aircraft)', unit: 's', color: '#bc4c00', val: p => p.link?.uplink_lost_s ?? null},
  rssi: {label: 'Signal (ground side)', unit: 'dBm', color: '#8250df', val: p => p.link?.rssi_dbm ?? null},
  rssiAc: {label: 'Signal (aircraft side)', unit: 'dBm', color: '#e36209', val: p => p.link?.rssi_ac_dbm ?? null},
  gs: {label: 'Ground speed', unit: 'm/s', color: '#e36209', val: gs},
  as: {label: 'Airspeed', unit: 'm/s', color: '#0a7d6f', val: p => p.airspeed?.eas_ms ?? null},
  wind: {label: 'Wind speed', unit: 'm/s', color: '#9a6700', val: p => p.wind?.speed_ms ?? null},
  windDir: {label: 'Wind from', unit: '° from', color: '#6639ba', val: p => p.wind?.from_deg ?? null},
  roll: {label: 'Roll', unit: '°', color: '#cf222e', val: p => euler(p, 'roll')},
  pitch: {label: 'Pitch', unit: '°', color: '#1a7f37', val: p => euler(p, 'pitch')},
  yaw: {label: 'Yaw', unit: '°', color: '#8250df', val: p => euler(p, 'yaw')},
  accN: {label: 'Accel north', unit: 'm/s²', color: '#0891b2', val: p => acc(p, 'north')},
  accE: {label: 'Accel east', unit: 'm/s²', color: '#d63384', val: p => acc(p, 'east')},
  accD: {label: 'Accel down', unit: 'm/s²', color: '#57606a', val: p => acc(p, 'down')},
};
let SERIES_ORDER = Object.keys(SERIES);
const SERIES_GROUPS = [['Height', ['height', 'baro']], ['Battery', ['volt', 'cell', 'cellRest', 'current', 'power', 'energyUsed', 'energyLeft']], ['Speed', ['gs', 'as']], ['Wind', ['wind', 'windDir']],
  ['Datalink', ['ping', 'linkGap', 'uplinkLost', 'rssi', 'rssiAc']],
  ['Attitude', ['roll', 'pitch', 'yaw']], ['Acceleration', ['accN', 'accE', 'accD']]];
// A chart of its own kind: cell voltage against energy used, with the battery's figures beside it.
const DISCHARGE = 'discharge';
const BATTERY_KEYS = new Set(['cell', 'cellRest', 'energyLeft']);   // depend on the battery settings
const CHART_PRESETS = [['Height and speed', ['height', 'gs', 'as', 'wind']], ['Attitude', ['roll', 'pitch', 'yaw']],
  ['Acceleration', ['accN', 'accE', 'accD']], ['Wind', ['wind', 'windDir']], ['Battery', ['cell', 'cellRest', 'current']],
  ['Battery discharge curve', DISCHARGE],
  ['Datalink', ['ping', 'linkGap', 'uplinkLost']], ['Signal strength', ['rssi', 'rssiAc']], ['Empty chart', []]];
const CHART_DEFAULTS = [CHART_PRESETS[0][1], CHART_PRESETS[1][1]];
const MAX_CHARTS = 8;
const charts = [];
let viewT0 = null, viewT1 = null, drag = null;
let shownAt = 0;  // index of the path point shown; the time slider itself is in seconds, as the charts
// Series with at least one value in this flight; before the data arrives every series counts.
let available = new Set(SERIES_ORDER);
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
// Actuator commands (ACTUATORS, named after the airframe's servos, else ACT_<n>) become one series each: raw values,
// no unit.
const ACTUATOR_COLORS = ['#1f6feb', '#cf222e', '#1a7f37', '#8250df', '#e36209', '#0891b2', '#d63384', '#9a6700',
  '#57606a', '#0a7d6f', '#6639ba', '#bc4c00'];
function addActuatorSeries() {
  if (SERIES_GROUPS.some(([group]) => group === 'Actuators')) return;
  const names = [];
  for (const p of D.path || []) for (const name of Object.keys(p.actuators || {})) if (!names.includes(name)) names.push(name);
  if (!names.length) return;
  names.sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));  // the API sorts keys; ACT_2 before ACT_10
  const keys = names.map((name, i) => {
    const key = 'act:' + name;
    SERIES[key] = {label: name, unit: '', color: ACTUATOR_COLORS[i % ACTUATOR_COLORS.length], val: p => p.actuators?.[name] ?? null};
    return key;
  });
  SERIES_ORDER = Object.keys(SERIES);
  SERIES_GROUPS.push(['Actuators', keys]);
  CHART_PRESETS.splice(CHART_PRESETS.length - 1, 0, ['Actuators', keys]);
}
// Called once the flight data is loaded: hide series this log does not have.
function setAvailableSeries() {
  addActuatorSeries();
  available = new Set(SERIES_ORDER.filter(k => (D.path || []).some(p => SERIES[k].val(p) != null)));
  charts.forEach(renderChartHead);
  renderAddChart();
}
$('addChart').onchange = () => {
  const preset = CHART_PRESETS[+$('addChart').value];
  $('addChart').value = '';
  if (!preset) return;
  if (preset[1] === DISCHARGE) addChart([], true, DISCHARGE);
  else addChart(preset[1].filter(k => available.has(k)), true);
  redraw();
};
