// Hovering, zooming and picking a time in the charts.

let drag = null;
function timeAt(el, clientX) {
  const r = el.getBoundingClientRect(), g = chartGeom;
  const u = Math.min(Math.max((clientX - r.left - g.L) / (g.W - g.L - g.R), 0), 1);
  return g.t0 + u * (g.t1 - g.t0);
}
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
function pickTime(e, el) {
  if (!chartGeom || D.path.length < 2) return;
  const t = timeAt(el, e.clientX);
  let best = 0;
  D.path.forEach((p, i) => { if (Math.abs(p.time_s - t) < Math.abs(D.path[best].time_s - t)) best = i; });
  show(best);
  if (playing) playing.t = D.path[best].time_s;
}
