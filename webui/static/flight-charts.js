// Draws the charts, their hover values and zoom.

const fmtValue = v => Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);
// A transcript line in the values shown at the pointer
function speechTipHtml(line) {
  const text = line.text.length > 90 ? line.text.slice(0, 89) + '…' : line.text;
  const color = `hsl(${Transcript.hueOf(line.speaker)} 60% 45%)`;
  const speaker = line.speaker ? `<b style="color:${color}">${esc(line.speaker)}:</b> ` : '';
  return `<div class="tip-speech">${speaker}${esc(text)}</div>`;
}
// Hovering a chart shows a guide line and the exact values of that chart's series at that moment.
function bindChartHover(ch, hover, tip) {
  const hide = () => { hover.style.display = tip.style.display = 'none'; };
  ch.canvas.addEventListener('pointermove', e => {
    if (drag || !D || D.path.length < 2 || !chartGeom) return hide();
    const r = ch.canvas.getBoundingClientRect(), g = chartGeom, x = e.clientX - r.left;
    if (x < g.L || x > g.W - g.R) return hide();
    const p = D.path[nearestIndex(timeAt(ch.canvas, e.clientX))];
    const keys = ch.keys.filter(k => available.has(k));
    const row = (color, label, s, v, dash) => `<div><span class="sw" style="${dash ? `background:none;height:0;border-top:2px dashed ${color};vertical-align:middle` : 'background:' + color}"></span>${label} <b>${v == null ? '–' : fmtValue(v) + ' ' + esc(s.unit)}</b></div>`;
    const rows = keys.map(k => row(SERIES[k].color, esc(SERIES[k].label), SERIES[k], SERIES[k].val(p)));
    for (const o of Overlap.loaded()) {  // the overlapping flights at the same moment (within 2 s)
      const q = o.samples[nearestSample(o.samples, p.time_s)];
      if (Math.abs(q.time_s - p.time_s) > 2) continue;
      rows.push(...keys.map(k => [SERIES[k], SERIES[k].val(q)]).filter(([, v]) => v != null)
        .map(([s, v]) => row(o.color, `${esc(o.info.aircraft || 'Unknown aircraft')} · ${esc(s.label)}`, s, v, true)));
    }
    // what was said at that moment (within 6 pixels)
    const near = 6 / (g.W - g.L - g.R) * (g.t1 - g.t0);
    rows.push(...Speech.chartLines().filter(line => Math.abs(line.time_s - p.time_s) <= near).map(speechTipHtml));
    if (!rows.length) return hide();
    tip.innerHTML = `<div class="mute">${rel(p.time_s)}${p.utc ? ' · ' + esc(Times.time(p.utc, {seconds: true})) : ''}</div>` + rows.join('');
    hover.style.left = x + 'px';
    hover.style.display = tip.style.display = 'block';
    const w = tip.offsetWidth;
    tip.style.left = (x + 12 + w > r.width ? x - 12 - w : x + 12) + 'px';
  });
  ch.canvas.addEventListener('pointerleave', hide);
}
function bindChartPointer(canvas, sel) {
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !chartGeom) return;
    canvas.setPointerCapture(e.pointerId);
    drag = {canvas, sel, x0: e.clientX, x1: e.clientX, moved: false};
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag || drag.canvas !== canvas) return;
    drag.x1 = e.clientX;
    if (Math.abs(drag.x1 - drag.x0) > 6) drag.moved = true;
    if (!drag.moved) return;
    const r = canvas.getBoundingClientRect(), g = chartGeom;
    const clamp = x => Math.min(Math.max(x, r.left + g.L), r.left + g.W - g.R);
    const a = clamp(drag.x0), b = clamp(drag.x1);
    sel.style.display = 'block';
    sel.style.left = (Math.min(a, b) - r.left) + 'px';
    sel.style.width = Math.max(1, Math.abs(b - a)) + 'px';
  });
  const end = e => {
    if (!drag || drag.canvas !== canvas) return;
    sel.style.display = 'none';
    const moved = drag.moved, x0 = drag.x0, x1 = drag.x1;
    drag = null;
    if (moved) setView(timeAt(canvas, x0), timeAt(canvas, x1));
    else pickTime(e, canvas);
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', () => {
    if (!drag || drag.canvas !== canvas) return;
    sel.style.display = 'none';
    drag = null;
  });
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    if (!D || D.path.length < 2 || !chartGeom) return;
    const [t0, t1] = spanT();
    const t = timeAt(canvas, e.clientX);
    const f = e.deltaY > 0 ? 1.25 : 0.8;
    setView(t - (t - t0) * f, t + (t1 - t) * f);
  }, {passive: false});
  canvas.addEventListener('dblclick', e => { e.preventDefault(); resetZoom(); });
}
function drawSeriesChart(c, keys, cursor) {
  const r = c.getBoundingClientRect(), dpr = c.ownerDocument.defaultView?.devicePixelRatio || 1;
  c.width = r.width * dpr; c.height = r.height * dpr;
  const x = c.getContext('2d');
  x.scale(dpr, dpr);
  const W = r.width, H = r.height, n = D.path.length;
  x.clearRect(0, 0, W, H);
  if (n < 2) return;
  const [t0, t1] = spanT(), L = 58, R = 58, T = 8, B = 16, zoomed = viewT0 != null;
  chartGeom = {t0, t1, L, R, W};
  if ($('modeColors').checked) {
    const at = t => L + (Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0 || 1) * (W - L - R);
    x.globalAlpha = .13;
    for (const m of FlightModes.parts()) if (m.t1 > t0 && m.t0 < t1) { x.fillStyle = m.color; x.fillRect(at(m.t0), T, at(m.t1) - at(m.t0), H - T - B); }
    x.globalAlpha = 1;
  }
  const groups = [], seen = new Map(), others = Overlap.loaded();
  for (const k of keys) {
    const s = SERIES[k];
    if (!s) continue;
    // This flight's line, then the overlapping flights' (dashed, in their map colour) on the same axis.
    const lines = [{path: D.path, vals: D.path.map(s.val), color: s.color},
      ...others.map(o => ({path: o.samples, vals: o.samples.map(s.val), color: o.color, dash: true}))];
    let lo = Infinity, hi = -Infinity;
    for (const line of lines) {
      for (let i = 0; i < line.path.length; i++) {
        const t = line.path[i].time_s, v = line.vals[i];
        if (v == null || t < t0 || t > t1) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (lo === Infinity) continue;
    let g = seen.get(s.unit);
    const fromZero = !zoomed && !s.noZero;
    if (!g) {
      g = {unit: s.unit, lo, hi, items: []};
      if (fromZero) { g.lo = Math.min(lo, 0); g.hi = Math.max(hi, 0); }
      seen.set(s.unit, g); groups.push(g);
    } else {
      g.lo = Math.min(g.lo, fromZero ? Math.min(lo, 0) : lo);
      g.hi = Math.max(g.hi, fromZero ? Math.max(hi, 0) : hi);
    }
    if (s.unit === 'V/cell' && BAT && !zoomed) {   // room for the LOW_BAT and CRITIC_BAT lines
      const levels = cellLevels().filter(l => l.key !== 'catastrophic_v').map(l => l.v);
      g.lo = Math.min(g.lo, ...levels) - 0.05;
    }
    if (g.hi <= g.lo) g.hi = g.lo + 1;
    g.items.push(...lines);
  }
  if (zoomed) {
    for (const g of groups) {
      const pad = (g.hi - g.lo) * 0.08 || 0.1;
      g.lo -= pad; g.hi += pad;
    }
  }
  // Round each axis to four equal steps of 1, 2, 2.5 or 5 × 10^n so the gridline labels are easy to read.
  for (const g of groups) {
    if (g.unit === '° from' && !zoomed) { g.lo = 0; g.hi = 360; continue; }  // compass directions: 0, 90, 180, 270, 360
    const raw = (g.hi - g.lo) / 4, mag = 10 ** Math.floor(Math.log10(raw));
    let step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(st => st >= raw);
    let lo = Math.floor(g.lo / step + 1e-9) * step;
    while (lo + 4 * step < g.hi - 1e-9) {
      step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(st => st > step) || step * 2;
      lo = Math.floor(g.lo / step + 1e-9) * step;
    }
    g.lo = lo; g.hi = lo + 4 * step;
  }
  x.font = '11px system-ui'; x.textBaseline = 'middle';
  const ink0 = getComputedStyle(document.documentElement);
  x.strokeStyle = ink0.getPropertyValue('--line').trim() || '#dfe3e8'; x.lineWidth = 1;
  for (let k = 0; k <= 4; k++) {
    const py = Math.round(T + k / 4 * (H - T - B)) + .5;
    x.beginPath(); x.moveTo(L, py); x.lineTo(W - R, py); x.stroke();
  }
  const plotY = (g, v) => T + (1 - (v - g.lo) / (g.hi - g.lo)) * (H - T - B);
  const cellGroup = groups.find(g => g.unit === 'V/cell');
  if (cellGroup && BAT?.settings.low_v) {   // time below LOW_BAT_LEVEL, shaded
    x.fillStyle = 'rgba(188, 76, 0, .13)';
    const low = BAT.settings.low_v, tx = t => L + (Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0 || 1) * (W - L - R);
    let from = null;
    for (let i = 0; i < n; i++) {   // one band per stretch below the level
      const p = D.path[i], below = p.battery_voltage_v < low;
      if (below && from == null) from = p.time_s;
      if ((!below || i === n - 1) && from != null) {
        x.fillRect(tx(from), T, Math.max(tx(p.time_s) - tx(from), 1), H - T - B);
        from = null;
      }
    }
  }
  if (cellGroup) {   // the airframe's alarm levels, per cell
    x.save(); x.setLineDash([5, 4]); x.textAlign = 'left'; x.textBaseline = 'bottom';
    let lastLabel = -Infinity;
    for (const l of cellLevels()) {
      if (l.v < cellGroup.lo || l.v > cellGroup.hi) continue;
      const py = Math.round(plotY(cellGroup, l.v)) + .5;
      x.strokeStyle = x.fillStyle = l.color; x.beginPath(); x.moveTo(L, py); x.lineTo(W - R, py); x.stroke();
      if (py - lastLabel >= 12) { x.fillText(l.name, L + 4, py - 2); lastLabel = py; }   // no labels on top of each other
    }
    x.restore();
  }
  groups.forEach((g, gi) => {
    const left = gi % 2 === 0;
    for (const {path, vals, color, dash} of g.items) {
      x.strokeStyle = color; x.lineWidth = dash ? 1.25 : 1.5; x.setLineDash(dash ? [5, 3] : []); x.beginPath();
      let started = false;
      for (let i = 0; i < path.length; i++) {
        const t = path[i].time_s, v = vals[i];
        if (v == null || t < t0 || t > t1) { started = false; continue; }
        if (dash && i && t - path[i - 1].time_s > 5) started = false;  // a gap in the other recording
        const px = L + (t - t0) / (t1 - t0 || 1) * (W - L - R);
        const py = T + (1 - (v - g.lo) / (g.hi - g.lo)) * (H - T - B);
        started ? x.lineTo(px, py) : x.moveTo(px, py); started = true;
      }
      x.stroke();
    }
    x.setLineDash([]);
    x.fillStyle = g.items[0].color; x.textAlign = left ? 'left' : 'right';
    const ax = left ? 2 : W - 2;
    for (let k = 0; k <= 4; k++) {
      const py = T + k / 4 * (H - T - B), v = g.hi - (g.hi - g.lo) * k / 4;
      x.fillText(fmtAxis(v) + (k === 0 ? ' ' + g.unit : ''), ax, Math.min(Math.max(py, T + 4), H - B - 2));
    }
  });
  const ink = getComputedStyle(document.documentElement);
  x.fillStyle = ink.getPropertyValue('--mute').trim() || '#6b7785'; x.textAlign = 'center';
  for (let k = 0; k <= 4; k++) { const t = t0 + (t1 - t0) * k / 4; x.fillText(rel(t), L + (W - L - R) * k / 4, H - 6); }
  // a short bar on the time axis per line, as long as it was spoken: a talkative flight stays readable
  const at = t => L + (Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0 || 1) * (W - L - R);
  for (const line of Speech.chartLines()) {
    if (Math.max(line.end_s, line.time_s) < t0 || line.time_s > t1) continue;
    const px = at(line.time_s);
    x.fillStyle = `hsl(${Transcript.hueOf(line.speaker)} 60% 50%)`;
    x.fillRect(px, H - B - 6, Math.max(at(line.end_s) - px, 2), 6);
  }
  if (cursor != null) {
    const t = D.path[cursor].time_s;
    if (t >= t0 && t <= t1) {
      const px = L + (t - t0) / (t1 - t0 || 1) * (W - L - R);
      x.strokeStyle = ink.getPropertyValue('--txt').trim() || '#000'; x.lineWidth = 1; x.beginPath(); x.moveTo(px, T); x.lineTo(px, H - B); x.stroke();
    }
  }
}

function drawChart(cursor) {
  FlightModes.draw(cursor);
  for (const ch of charts) {
    if (ch.kind === DISCHARGE) drawDischargeChart(ch, cursor);
    else drawSeriesChart(ch.canvas, ch.keys.filter(k => available.has(k)), cursor);
  }
}
function pickTime(e, el) {
  if (!chartGeom || D.path.length < 2) return;
  const t = timeAt(el, e.clientX);
  let best = 0;
  D.path.forEach((p, i) => { if (Math.abs(p.time_s - t) < Math.abs(D.path[best].time_s - t)) best = i; });
  show(best);
  if (playing) playing.t = D.path[best].time_s;
}
$('resetZoom').onclick = resetZoom;
addEventListener('resize', () => D && activeTab === 'path' && drawChart(shownAt));
addEventListener('nightchange', () => D && activeTab === 'path' && drawChart(shownAt));
// The two charts of every flight; here, as they use the pointer functions above.
addChart(CHART_DEFAULTS[0], false);
addChart(CHART_DEFAULTS[1], false);
