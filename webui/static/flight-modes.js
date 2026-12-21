// Flight modes as a band under the time slider.

// Flight mode: a band under the time slider, on the time axis of the charts (zoomed along with them; beside the charts
// it spans the whole flight, as the slider). A new part starts with another mode and, while navigating, another block.
const MODE_COLORS = {NAV: '#2f6fdb', AUTO2: '#2f6fdb', GUIDED: '#6639ba', MODULE: '#6639ba', FORWARD: '#0b7a70', AUTO1: '#0b7a70',
  ATTITUDE_DIRECT: '#96600f', MANUAL: '#96600f', RC_DIRECT: '#96600f', KILL: '#57606a', FAILSAFE: '#cf222e', HOME: '#cf222e'};
const MORE_MODE_COLORS = ['#0e7490', '#8250df', '#be185d', '#4d7c0f', '#7c4a03', '#4338ca'];
let modeParts = [];
function modeColor(mode) {
  return MODE_COLORS[mode] || MORE_MODE_COLORS[[...mode].reduce((n, c) => n + c.charCodeAt(0), 0) % MORE_MODE_COLORS.length];
}
function setupModes() {
  modeParts = [];
  for (const p of D.path || []) {
    const mode = p.flight_mode?.ap_mode, last = modeParts.at(-1);
    const block = /^(NAV|AUTO2)$/.test(mode || last?.mode) ? p.nav?.block || (mode === last?.mode ? last?.block : '') || '' : '';
    if (!mode || last?.mode === mode && last.block === block) continue;
    if (last) last.t1 = p.time_s;
    modeParts.push({mode, block, t0: p.time_s, t1: D.path.at(-1).time_s, color: modeColor(mode)});
  }
  $('modes').hidden = $('modesBox').hidden = !modeParts.length;
  bindModes($('modes'));
}
function bindModes(band) {
  band.onclick = e => {
    const r = band.getBoundingClientRect(), [t0, t1] = modeSpan(band);
    const t = t0 + (e.clientX - r.left) / r.width * (t1 - t0);
    show(nearestIndex(t), t);
    if (playing) playing.t = t;
  };
}
// The time axis of the charts when they are under the band, else the whole flight
const modeSpan = band => document.body.matches('.fs.fs-side') || band.ownerDocument !== $('charts').ownerDocument ? fullT() : spanT();
function drawModes(i) {
  if (!modeParts.length) return;
  for (const band of [$('modes'), $('modesSecond')]) if (band) drawModeBand(band, i);
}
function drawModeBand(band, i) {
  const [t0, t1] = modeSpan(band), at = t => (Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0 || 1) * 100, width = band.clientWidth, key = [t0, t1, width].join(' ');
  if (key !== band.drawn) {
    band.drawn = key;
    band.innerHTML = modeParts.filter(m => m.t1 > t0 && m.t0 < t1).map(m => {
      const name = esc(m.mode + (m.block ? ' · ' + m.block : ''));
      return `<span style="left:${at(m.t0).toFixed(3)}%;width:${(at(m.t1) - at(m.t0)).toFixed(3)}%;--c:${m.color}" title="${name}&#10;${esc(rel(m.t0))} – ${esc(rel(m.t1))}">${(at(m.t1) - at(m.t0)) / 100 * width < 44 ? '' : name}</span>`;
    }).join('') + '<i></i>';
  }
  const t = D.path[i ?? shownAt]?.time_s, mark = band.lastElementChild;
  mark.hidden = !(t >= t0 && t <= t1);
  mark.style.left = at(t) + '%';
}
