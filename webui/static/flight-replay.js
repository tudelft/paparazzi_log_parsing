// Playing, the keys, and showing one moment on every part of the page.

// Play: moves the time slider in real time × the chosen speed; dragging the slider stops it.
function stopPlay() {
  if (!playing) return;
  cancelAnimationFrame(playing.frame);
  playing = null;
  Speech.pause();
  MediaSync.at();  // the videos pause where the flight stopped
  $('play').textContent = '▶';
  $('play').setAttribute('aria-label', 'Play');
}
// The events and the speech at time t, in the view
function showCaptions(t) {
  FlightEvents.showAt(t);
  Speech.showAt(t);
}
function startPlay() {
  if (!D?.path?.length) return;
  let i = shownAt;
  if (i >= D.path.length - 1) i = 0;  // from the start again
  playing = {t: D.path[i].time_s, last: performance.now()};
  $('play').textContent = '⏸';
  $('play').setAttribute('aria-label', 'Pause');
  const end = D.path[D.path.length - 1].time_s;
  const step = now => {
    if (!playing) return;
    playing.t += Math.min((now - playing.last) / 1000, .25) * +$('playSpeed').value;  // no jump after a hidden tab
    playing.last = now;
    const t = Math.min(playing.t, end), j = nearestIndex(t);
    if (j !== shownAt) show(j, t);
    else { $('scrub').value = t; Overlap.moveMarkers(j, t); placeMarkers(j, t); showCaptions(t); }  // between path points (smooth), or along an estimated part
    Speech.sync(t);
    MediaSync.at(t);
    if (playing.t >= end) { stopPlay(); return; }
    playing.frame = requestAnimationFrame(step);
  };
  playing.frame = requestAnimationFrame(step);
}
const togglePlay = () => playing ? stopPlay() : startPlay();
$('play').onclick = togglePlay;
// The keys of a player, in this page and in its other windows (two-screens.js, media-windows.js); true when used.
const PLAYER_KEYS = `Space or K: play / pause
← →: 5 s back / on
, . : one point back / on
< > : slower / faster
Home End: start / end of the flight
M: speech sound on / off
F: fullscreen
A click on a video also plays / pauses.`;
let tabbed = false;  // the focus was moved with Tab, not by a click
const notTabbed = () => { tabbed = false; };
function playerKey(e) {
  if (e.key === 'Tab') tabbed = true;
  if (activeTab !== 'path' || !D?.path?.length || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
  const on = e.target.closest?.('input, select, textarea, [contenteditable], button, a, [role=tablist], .leaflet-container');
  const slider = on?.id === 'scrub', key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // A field keeps its keys. So does a button reached with Tab; one that was only clicked does not take the space bar.
  if (on && !slider && !(on.matches('button, a') && (key !== ' ' || !tabbed))
    && !(on.matches('[type=checkbox]') && key !== ' ')) return false;
  if (on?.closest('[role=tablist]') || e.shiftKey && !'<>'.includes(key)) return false;
  const go = t => {
    const [a, b] = fullT(); t = Math.min(Math.max(t, a), b);
    show(nearestIndex(t), t);
    if (playing) playing.t = t; else MediaSync.at(t);
  };
  const now = playing ? playing.t : slider ? +$('scrub').value : Math.max(+$('scrub').value, fullT()[0]);
  const point = by => { stopPlay(); show(Math.min(Math.max(shownAt + by, 0), D.path.length - 1)); };
  const speed = by => { const s = $('playSpeed'); s.selectedIndex = Math.min(Math.max(s.selectedIndex + by, 0), s.options.length - 1); };
  if (key === ' ' || key === 'k') { if (!e.repeat) togglePlay(); }
  else if (key === 'ArrowLeft' || key === 'ArrowRight') go(now + (key === 'ArrowLeft' ? -5 : 5));
  else if (key === ',' || key === '.') point(key === ',' ? -1 : 1);
  else if (key === '<' || key === '>') speed(key === '<' ? -1 : 1);
  else if (key === 'm' && !$('speechAudio').hidden) $('speechAudio').click();
  // the page scrolls with Home and End, unless it fills the screen
  else if ((key === 'Home' || key === 'End') && (slider || document.body.classList.contains('fs'))) go(fullT()[key === 'Home' ? 0 : 1]);
  else return false;
  e.preventDefault();
  return true;
}
document.addEventListener('pointerdown', notTabbed, true);
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]') || [...document.querySelectorAll('.menu-pop, .ext-pop')].some(m => !m.hidden)) return;
  playerKey(e);
});
$('playKeys').title = PLAYER_KEYS;
$('follow').onchange = () => { if (D?.path?.length) show(shownAt); };

function show(i, t) {
  const p = pt(i);
  if (!p) { $('readout').innerHTML = ''; return; }
  Overlap.moveMarkers(i, t);
  placeMarkers(i, t);
  shownAt = i;
  $('scrub').value = t ?? p.time_s;
  $('playNow').textContent = rel(t ?? p.time_s).replace(/\.\d$/, '');
  $('scrub').setAttribute('aria-valuetext', $('playNow').textContent);
  showCaptions(t ?? p.time_s);
  MediaSync.at(t ?? p.time_s);
  const a = alt(p), g = gs(p), m = p.flight_mode, n = p.nav, at = p.attitude?.euler_deg;
  const cell = (k, v) => v == null || v === '' ? '' : `<div><b>${k}</b>${v}</div>`;
  $('readout').innerHTML = cell('Time', rel(p.time_s) + ' · ' + esc(Times.time(p.utc, {seconds: true})))
    + cell('Position', estimate ? `Estimated: no data for ${estimate.seconds.toFixed(1)} s` : null)
    + cell('Position source', p.position?.source === 'navigation' ? 'GPS-validated navigation'
      : p.from_other_log ? esc(p.from_other_log) : null)
    + cell('Distance flown', p.distance_m != null ? fmtDist(p.distance_m) : null)
    + cell('From takeoff', p.from_takeoff_m != null ? fmtDist(p.from_takeoff_m) : null)
    + cell('Height', a != null ? a.toFixed(1) + ' m' : null) + cell('GPS alt', p.position?.gps_alt_m != null ? p.position.gps_alt_m + ' m' : null)
    + cell('Baro alt', p.position?.baro_alt_m != null ? p.position.baro_alt_m + ' m' : null)
    + cell('Ground speed', g != null ? g.toFixed(1) + ' m/s' : null) + cell('Airspeed', p.airspeed?.eas_ms != null ? p.airspeed.eas_ms + ' m/s' : null)
    + cell('Wind', p.wind ? esc(windTxt(p.wind)) : null)
    + cell('Battery', p.battery_voltage_v != null ? p.battery_voltage_v + ' V' + (p.battery_current_a != null ? ' · ' + p.battery_current_a + ' A' : '')
      + (p.battery ? ` · ${p.battery.cell.toFixed(2)} V/cell` : '') : null)
    + cell('Ping', p.link?.ping_ms != null ? p.link.ping_ms + ' ms' : null)
    + cell('Uplink silence', p.link?.uplink_lost_s != null ? p.link.uplink_lost_s + ' s' : null)
    + cell('Signal', p.link?.rssi_dbm != null ? p.link.rssi_dbm + ' dBm' : null)
    + cell('Mode', m ? esc([m.ap_mode, m.h_mode, m.v_mode].join(' / ')) : null) + cell('Block', n?.block ? esc(n.block) + (n.stage ? ' · ' + esc(n.stage) : '') : null)
    + cell('Roll / pitch / yaw', at ? `${at.roll}° / ${at.pitch}° / ${at.yaw}°` : null)
    + cell('Accel N/E/D', p.ins?.acceleration_ned_ms2 ? `${p.ins.acceleration_ned_ms2.north} / ${p.ins.acceleration_ned_ms2.east} / ${p.ins.acceleration_ned_ms2.down} m/s²` : null);
  drawChart(i);
}

function fullT() {
  return [D.path[0].time_s, D.path[D.path.length - 1].time_s];
}
function spanT() {
  return viewT0 != null ? [viewT0, viewT1] : fullT();
}
function timeAt(el, clientX) {
  const r = el.getBoundingClientRect(), g = chartGeom;
  const u = Math.min(Math.max((clientX - r.left - g.L) / (g.W - g.L - g.R), 0), 1);
  return g.t0 + u * (g.t1 - g.t0);
}
function setView(a, b) {
  const [f0, f1] = fullT();
  let t0 = Math.max(f0, Math.min(a, b)), t1 = Math.min(f1, Math.max(a, b));
  if (t1 - t0 < 0.4) {
    const m = (t0 + t1) / 2;
    t0 = Math.max(f0, m - 0.2);
    t1 = Math.min(f1, m + 0.2);
  }
  if (t1 - t0 >= f1 - f0 - 1e-6) { viewT0 = viewT1 = null; }
  else { viewT0 = t0; viewT1 = t1; }
  $('resetZoom').disabled = viewT0 == null;
  drawChart(shownAt);
}
function resetZoom() {
  viewT0 = viewT1 = null;
  $('resetZoom').disabled = true;
  if (D) drawChart(shownAt);
}
// Index of the path point nearest to time t (the path is sorted by time).
function nearestIndex(t) { return nearestSample(D.path, t); }
// Where time t is on the time slider, in % (speech and event ticks, and the media lane)
function sliderAt(t) {
  const [a, b] = fullT();
  return Math.min(Math.max((t - a) / (b - a || 1), 0), 1) * 100;
}
function nearestSample(path, t) {
  let lo = 0, hi = path.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; path[mid].time_s < t ? lo = mid : hi = mid; }
  return Math.abs(path[hi].time_s - t) < Math.abs(path[lo].time_s - t) ? hi : lo;
}
