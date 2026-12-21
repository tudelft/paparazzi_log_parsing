// Flight modes as a band under the time slider, on the time axis of the charts (zoomed along with them; beside the
// charts it spans the whole flight, as the slider). two-screens.js draws a second band (#modesSecond).
// From flight-*.js: D, shownAt, playing, rel(), show(), nearestIndex(), fullT(), spanT().
window.FlightModes = (() => {
  const COLORS = {
    NAV: '#2f6fdb', AUTO2: '#2f6fdb',
    GUIDED: '#6639ba', MODULE: '#6639ba',
    FORWARD: '#0b7a70', AUTO1: '#0b7a70',
    ATTITUDE_DIRECT: '#96600f', MANUAL: '#96600f', RC_DIRECT: '#96600f',
    KILL: '#57606a', FAILSAFE: '#cf222e', HOME: '#cf222e',
  };
  const OTHER_COLORS = ['#0e7490', '#8250df', '#be185d', '#4d7c0f', '#7c4a03', '#4338ca'];
  const NAME_MIN_PX = 44;  // a narrower part shows no name
  let parts = [];  // [{mode, block, t0, t1, color}]

  // Another mode always gets the same one of the other colours
  function colorOf(mode) {
    const sum = [...mode].reduce((total, char) => total + char.charCodeAt(0), 0);
    return COLORS[mode] || OTHER_COLORS[sum % OTHER_COLORS.length];
  }

  // The flight-plan block at a path point; a point without one keeps the block of the part it continues
  function blockAt(point, mode, last) {
    if (!/^(NAV|AUTO2)$/.test(mode || last?.mode)) return '';
    const lastBlock = mode === last?.mode ? last?.block : '';
    return point.nav?.block || lastBlock || '';
  }

  // A new part starts with another mode and, while navigating, another block
  function findParts(path) {
    const found = [];
    for (const point of path) {
      const mode = point.flight_mode?.ap_mode;
      const last = found.at(-1);
      const block = blockAt(point, mode, last);
      if (!mode || last?.mode === mode && last.block === block) continue;
      if (last) last.t1 = point.time_s;
      found.push({mode, block, t0: point.time_s, t1: path.at(-1).time_s, color: colorOf(mode)});
    }
    return found;
  }

  function setup() {
    parts = findParts(D.path || []);
    $('modes').hidden = $('modesBox').hidden = !parts.length;
    bind($('modes'));
  }

  // A click on the band goes to that time
  function bind(band) {
    band.onclick = event => {
      const box = band.getBoundingClientRect();
      const [t0, t1] = timeSpan(band);
      const t = t0 + (event.clientX - box.left) / box.width * (t1 - t0);
      show(nearestIndex(t), t);
      if (playing) playing.t = t;
    };
  }

  // The time axis of the charts when they are under the band, else the whole flight
  function timeSpan(band) {
    const isBesideCharts = document.body.matches('.fs.fs-side') || band.ownerDocument !== $('charts').ownerDocument;
    return isBesideCharts ? fullT() : spanT();
  }

  // i: the path point to mark (default: the one shown)
  function draw(i) {
    if (!parts.length) return;
    for (const band of [$('modes'), $('modesSecond')]) if (band) drawBand(band, i);
  }

  function partHtml(part, left, right, width) {
    const name = esc(part.mode + (part.block ? ' · ' + part.block : ''));
    const isNarrow = (right - left) / 100 * width < NAME_MIN_PX;
    const style = `left:${left.toFixed(3)}%;width:${(right - left).toFixed(3)}%;--c:${part.color}`;
    const title = `${name}&#10;${esc(rel(part.t0))} – ${esc(rel(part.t1))}`;
    return `<span style="${style}" title="${title}">${isNarrow ? '' : name}</span>`;
  }

  function drawBand(band, i) {
    const [t0, t1] = timeSpan(band);
    const percentAt = t => (Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0 || 1) * 100;
    const width = band.clientWidth;
    const drawnFor = [t0, t1, width].join(' ');
    if (drawnFor !== band.drawnFor) {  // else only the mark moves
      band.drawnFor = drawnFor;
      const visible = parts.filter(part => part.t1 > t0 && part.t0 < t1);
      band.innerHTML = visible.map(part => partHtml(part, percentAt(part.t0), percentAt(part.t1), width)).join('')
        + '<i></i>';
    }
    const t = D.path[i ?? shownAt]?.time_s;
    const mark = band.lastElementChild;
    mark.hidden = !(t >= t0 && t <= t1);
    mark.style.left = percentAt(t) + '%';
  }

  return {bind, draw, setup, parts: () => parts};
})();
