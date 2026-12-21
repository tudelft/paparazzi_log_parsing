// Battery settings, the discharge chart and the battery figures.

// The battery (battery.js): the airframe's settings, changed in the Battery dialog for this page only (a reload
// restores them), and the analysis of the whole path with them.
let BAT = null, batteryChanges = {};
function runBattery() {
  BAT = D ? Battery.analyse(D.path || [], D.battery, batteryChanges, D.takeoff_time_s, D.landing_time_s) : null;
}
const LEVELS = [['low_v', 'LOW_BAT', '#bc4c00'], ['critic_v', 'CRITIC_BAT', '#cf222e'], ['catastrophic_v', 'CATASTROPHIC_BAT', null]];
function cellLevels() {
  if (!BAT) return [];
  const ink = getComputedStyle(document.documentElement).getPropertyValue('--txt').trim() || '#1d2733';
  return LEVELS.filter(([k]) => BAT.settings[k]).map(([key, name, color]) =>
    ({key, name, v: BAT.settings[key] / BAT.settings.cells, color: color || ink}));
}
function batteryButton() {
  if (!BAT) return '';
  const s = BAT.settings, guessed = Object.entries(s.guessed).filter(([, g]) => g).map(([k]) => k);
  const tip = (s.changed ? 'Changed on this page only; reload for the airframe values. ' : 'From the airframe (BAT_NB_CELLS, BAT_TYPE, BAT_CAPACITY, alarm levels). ')
    + (guessed.length ? 'Not in the airframe, guessed: ' + guessed.join(', ').replace(/_v\b/g, '') + '. ' : '') + 'Click to change.';
  return `<button type="button" class="bat-config" data-battery title="${esc(tip)}">${esc(Battery.label(s))}`
    + `${s.changed ? ' · changed' : guessed.includes('cells') ? ' (guessed)' : ''}</button>`;
}
function batteryChanged() {
  runBattery();
  charts.forEach(renderChartHead);
  renderSummary();
  redraw();
}
function openBatteryDialog() {
  const s = BAT?.settings, a = D.battery || {};
  if (!s) return;
  const num = (key, label, value, step, unit, airframe, guess, define) => `<label class="field" title="${define}">${label}
      <input type="number" min="0" step="${step}" data-bat="${key}" value="${value ?? ''}" placeholder="${airframe ?? ''}">
      <span class="mute">${airframe != null ? 'Airframe: ' + esc(airframe) + ' ' + unit : 'Not in the airframe' + (value != null ? guess : '')}</span></label>`;
  const perCell = k => `: ${Battery.CELL_LEVELS[k]} V per cell`;
  $('batteryFields').innerHTML = `
    <div class="bat-grid">
      ${num('cells', 'Cells', s.cells, 1, 'cells', a.cells, ': from the voltage', 'BAT_NB_CELLS')}
      <label class="field" title="BAT_TYPE">Chemistry<select data-bat="chemistry">${Object.entries(Battery.NAMES).map(([k, n]) =>
        `<option value="${k}"${k === s.chemistry ? ' selected' : ''}>${n}</option>`).join('')}</select>
        <span class="mute">${a.chemistry ? 'Airframe: ' + Battery.NAMES[a.chemistry] : 'Not in the airframe: LiPo'}</span></label>
      ${num('capacity_mah', 'Capacity (mAh)', s.capacity_mah, 100, 'mAh', a.capacity_mah, '', 'BAT_CAPACITY')}
      ${num('low_v', 'Low level (V)', s.low_v, 0.1, 'V', a.low_v, perCell('low_v'), 'LOW_BAT_LEVEL')}
      ${num('critic_v', 'Critical level (V)', s.critic_v, 0.1, 'V', a.critic_v, perCell('critic_v'), 'CRITIC_BAT_LEVEL')}
      ${num('catastrophic_v', 'Catastrophic level (V)', s.catastrophic_v, 0.1, 'V', a.catastrophic_v, perCell('catastrophic_v'), 'CATASTROPHIC_BAT_LEVEL')}
    </div>`;
  $('batteryReset').disabled = !s.changed;
  $('batteryDialog').showModal();
}
$('batteryForm').onsubmit = e => {
  e.preventDefault();
  // A change is a value other than the airframe's; where the airframe sets none, other than the guess (so levels left
  // at their guess keep following the cells).
  const a = D.battery || {}, changes = {};
  for (const el of $('batteryFields').querySelectorAll('[data-bat]')) {
    const k = el.dataset.bat, v = el.tagName === 'SELECT' ? el.value : el.value === '' ? null : Number(el.value);
    if (v == null || (typeof v === 'number' && !(v > 0))) continue;
    const value = k === 'cells' ? Math.round(v) : v;
    if (a[k] != null ? value !== a[k] : k in batteryChanges || value !== BAT.settings[k]) changes[k] = value;
  }
  batteryChanges = changes;
  $('batteryDialog').close();
  batteryChanged();
};
$('batteryReset').onclick = () => { batteryChanges = {}; $('batteryDialog').close(); batteryChanged(); };

// The discharge curve: cell voltage against the energy used from a full pack. Black: the chemistry's curve at rest;
// orange: measured under load; gray: at rest (+ I·R); dashed: the alarm levels; shaded: the reserve. The dot is the
// time of the slider; hover shows the values, a click moves the slider there.
function drawDischargeChart(ch, cursor) {
  const c = ch.canvas, r = c.getBoundingClientRect(), dpr = c.ownerDocument.defaultView?.devicePixelRatio || 1;
  c.width = r.width * dpr; c.height = r.height * dpr;
  const x = c.getContext('2d');
  x.scale(dpr, dpr);
  const W = r.width, H = r.height, L = 52, R = 10, T = 8, B = 18;
  x.clearRect(0, 0, W, H);
  renderBatteryTiles(ch);
  const ink = getComputedStyle(document.documentElement), color = (v, d) => ink.getPropertyValue(v).trim() || d;
  x.font = '11px system-ui';
  const pts = (D.path || []).filter(p => p.battery?.wh != null);
  if (!BAT || pts.length < 2) {
    x.fillStyle = color('--mute', '#6b7785'); x.textBaseline = 'middle';
    x.fillText('This log has no battery current.', L, H / 2);
    ch.geom = null;
    return;
  }
  const chem = BAT.settings.chemistry, full = BAT.curveWh, offset = full ? (1 - BAT.startLeft) * full : 0;
  const e1 = full || Math.max(...pts.map(p => p.battery.wh)) * 1.1 || 1;
  const vs = pts.map(p => p.battery.cell);
  const levelV = cellLevels().map(l => l.v);
  const lo = Math.floor(Math.min(Battery.ocvOfSoc(chem, 0.05) - 0.4, ...vs, ...levelV.slice(0, 2)) * 10) / 10;
  const hi = Math.ceil(Math.max(Battery.ocvOfSoc(chem, 1) + 0.05, ...pts.map(p => p.battery.rest)) * 10) / 10;
  const px = e => L + e / e1 * (W - L - R), py = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  ch.geom = {px, e1, L, R, W, offset, pts};
  x.strokeStyle = color('--line', '#dfe3e8'); x.lineWidth = 1;
  x.fillStyle = color('--mute', '#6b7785'); x.textBaseline = 'middle';
  for (let k = 0; k <= 4; k++) {
    const y = Math.round(T + k / 4 * (H - T - B)) + .5, v = hi - (hi - lo) * k / 4;
    x.beginPath(); x.moveTo(L, y); x.lineTo(W - R, y); x.stroke();
    x.textAlign = 'left'; x.fillText(v.toFixed(2) + (k === 0 ? ' V' : ''), 2, Math.min(Math.max(y, T + 4), H - B - 2));
    const e = e1 * k / 4;
    x.textAlign = k === 0 ? 'left' : k === 4 ? 'right' : 'center'; x.fillText(e.toFixed(0) + (k === 4 ? ' Wh used' : ''), px(e), H - 7);
  }
  if (full) {   // the reserve and the chemistry's curve
    x.fillStyle = 'rgba(207, 34, 46, .08)';
    x.fillRect(px((1 - BAT.reserve) * full), T, px(full) - px((1 - BAT.reserve) * full), H - T - B);
    x.fillStyle = '#cf222e'; x.textAlign = 'left'; x.textBaseline = 'top';
    x.fillText(`reserve ${Math.round(BAT.reserve * 100)} %`, px((1 - BAT.reserve) * full) + 4, T + 2);
    x.strokeStyle = color('--txt', '#1d2733'); x.lineWidth = 1.5; x.beginPath();
    for (let k = 0; k <= 100; k++) {
      const soc = 1 - k / 100, e = (1 - Battery.energyOfSoc(chem, soc)) * full;
      k ? x.lineTo(px(e), py(Battery.ocvOfSoc(chem, soc))) : x.moveTo(px(e), py(Battery.ocvOfSoc(chem, soc)));
    }
    x.stroke();
  }
  x.save(); x.setLineDash([5, 4]); x.lineWidth = 1; x.textAlign = 'left'; x.textBaseline = 'bottom';
  let lastLabel = -Infinity;
  for (const l of cellLevels()) {
    if (l.v < lo || l.v > hi) {   // below the plot: named at the bottom right, with a down arrow
      x.fillStyle = l.color; x.textAlign = 'right'; x.fillText(l.name + ' ▼', W - R - 4, H - B - 2); x.textAlign = 'left'; continue;
    }
    const y = Math.round(py(l.v)) + .5;
    x.strokeStyle = x.fillStyle = l.color; x.beginPath(); x.moveTo(L, y); x.lineTo(W - R, y); x.stroke();
    if (y - lastLabel >= 12) { x.fillText(l.name, L + 4, y - 2); lastLabel = y; }
  }
  x.restore();
  const line = (key, stroke, width) => {
    x.strokeStyle = stroke; x.lineWidth = width; x.beginPath();
    pts.forEach((p, i) => i ? x.lineTo(px(offset + p.battery.wh), py(p.battery[key])) : x.moveTo(px(offset + p.battery.wh), py(p.battery[key])));
    x.stroke();
  };
  line('cell', 'rgba(227, 98, 9, .75)', 1.2);
  line('rest', '#8a8f98', 1.5);
  const p = cursor != null ? D.path[cursor] : null;
  if (p?.battery?.wh != null) {
    x.fillStyle = '#1f6feb'; x.beginPath(); x.arc(px(offset + p.battery.wh), py(p.battery.cell), 4.5, 0, 7); x.fill();
  }
}
function bindDischargePointer(ch, hover, tip) {
  const nearest = e => {
    const g = ch.geom;
    if (!g) return null;
    const r = ch.canvas.getBoundingClientRect(), ex = (e.clientX - r.left - g.L) / (g.W - g.L - g.R) * g.e1 - g.offset;
    let best = null;
    for (const p of g.pts) if (!best || Math.abs(p.battery.wh - ex) < Math.abs(best.battery.wh - ex)) best = p;
    return best;
  };
  ch.canvas.addEventListener('pointermove', e => {
    const p = nearest(e);
    if (!p) { tip.style.display = 'none'; return; }
    const r = ch.canvas.getBoundingClientRect(), xx = e.clientX - r.left, b = p.battery;
    tip.innerHTML = `<div class="mute">${rel(p.time_s)}</div><div>Cell under load <b>${b.cell.toFixed(2)} V</b></div>`
      + `<div>Cell at rest <b>${b.rest.toFixed(2)} V</b></div><div>Energy used <b>${b.wh.toFixed(1)} Wh</b></div>`
      + (p.battery_current_a != null ? `<div>Current <b>${p.battery_current_a.toFixed(1)} A</b></div>` : '')
      + (b.left != null ? `<div>Energy left <b>${Math.round(b.left * 100)} %</b></div>` : '');
    tip.style.display = 'block';
    const w = tip.offsetWidth;
    tip.style.left = (xx + 12 + w > r.width ? xx - 12 - w : xx + 12) + 'px';
  });
  ch.canvas.addEventListener('pointerleave', () => { tip.style.display = 'none'; });
  ch.canvas.addEventListener('click', e => { const p = nearest(e); if (p) show(D.path.indexOf(p)); });
}
// The battery's figures for the flight, beside the discharge curve; only those the log gives.
function batteryFigures() {
  if (!BAT) return [];
  const b = BAT, low = b.leftAtLanding != null && b.leftAtLanding < b.reserve;
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
  return [
    ['Energy used', b.usedWh != null ? b.usedWh.toFixed(1) + ' Wh' : null, 'Integrated from the voltage and current, takeoff to landing'],
    ['Charge used', b.usedMah != null ? Math.round(b.usedMah) + ' mAh' : null, 'Integrated from the current, takeoff to landing'],
    ['Left at landing', b.leftAtLanding != null ? Math.round(b.leftAtLanding * 100) + ' %' : null,
      (b.fullWh && b.withCurrent ? 'Energy at takeoff (from the voltage at rest) minus the energy used, over the capacity'
        : 'From the voltage at rest at landing (no capacity or no current)') + `; reserve ${Math.round(b.reserve * 100)} %`, low ? 'warn' : 'ok'],
    ['Lowest cell', b.lowestCell != null ? b.lowestCell.toFixed(2) + ' V' : null, 'Lowest cell voltage under load during the flight',
      b.settings.low_v && b.lowestCell < b.settings.low_v / b.settings.cells ? 'warn' : ''],
    ['Below LOW_BAT', b.belowLowS ? mmss(b.belowLowS) : null, `Time the pack was below LOW_BAT_LEVEL (${b.settings.low_v?.toFixed(1)} V)`, 'warn'],
    ['Mean power', b.meanPower != null ? Math.round(b.meanPower) + ' W' : null, 'Mean power while current was drawn'],
    ['Max current', b.maxCurrent != null ? b.maxCurrent.toFixed(1) + ' A' : null, ''],
    ['Internal R', b.resistance_mohm != null ? b.resistance_mohm.toFixed(1) + ' mΩ/cell' : null,
      b.resistanceFitted ? 'Fitted over the whole log: the voltage drop for a change of current' : 'BAT_CELL_RESISTANCE of the airframe'],
    ['Full battery', b.fullBatteryMin != null ? b.fullBatteryMin.toFixed(1) + ' min' : null, 'Flight time of a full pack at this flight\'s mean power'],
  ].filter(f => f[1] != null);
}
function renderBatteryTiles(ch) {
  const html = batteryFigures().map(([k, v, tip, cls]) =>
    `<div class="bat-tile ${cls || ''}" title="${esc(tip)}"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('');
  if (ch.tiles.innerHTML !== html) ch.tiles.innerHTML = html;
}
// Overview: energy left at landing and the flight time of a full pack, next to the battery voltages.
function batteryOverview() {
  const f = Object.fromEntries(batteryFigures().map(([k, v, tip, cls]) => [k, {v, tip, cls}]));
  return [f['Left at landing'] && `<span class="${f['Left at landing'].cls === 'warn' ? 'bat-warn' : ''}" title="${esc(f['Left at landing'].tip)}">${f['Left at landing'].v} left at landing</span>`,
    f['Full battery'] && `<span title="${esc(f['Full battery'].tip)}">${f['Full battery'].v} on a full pack</span>`].filter(Boolean).join(' · ');
}
