// The moment shown and the time axis of the slider and the charts.

let viewT0 = null, viewT1 = null;
let shownAt = 0;  // index of the path point shown; the time slider itself is in seconds, as the charts
function fullT() {
  return [D.path[0].time_s, D.path[D.path.length - 1].time_s];
}
function spanT() {
  return viewT0 != null ? [viewT0, viewT1] : fullT();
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
$('resetZoom').onclick = resetZoom;
