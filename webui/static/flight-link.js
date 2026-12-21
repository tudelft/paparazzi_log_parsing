// Link to this view: reads a copied link once, and makes one.

// A link from Copy link carries the view once (charts, time, zoom, 3D camera, map layers, follow): read here and
// removed from the address bar, so later changes are not mixed up with it.
const SHARED_KEYS = ['charts', 't', 'zoom', 'cam', 'plan', 'wp', 'sectors', 'follow', 'events'];
const shared = (() => {
  const url = new URL(location.href), out = {};
  for (const k of SHARED_KEYS) if (url.searchParams.has(k)) { out[k] = url.searchParams.get(k); url.searchParams.delete(k); }
  if (Object.keys(out).length) history.replaceState(history.state, '', url);
  return out;
})();
if (shared.plan) $('showPlan').checked = shared.plan !== '0';
if (shared.wp) $('showHiddenWaypoints').checked = shared.wp === '1';
if (shared.sectors) $('showSectors').checked = shared.sectors !== '0';
if (shared.follow) $('follow').checked = shared.follow !== '0';  // on unless the link turns it off
function applySharedCharts() {
  if (shared.charts == null) return;
  const specs = shared.charts.split(';').slice(0, MAX_CHARTS);
  delete shared.charts;
  for (const ch of charts) ch.block.remove();
  charts.length = 0;
  specs.forEach((spec, i) => spec === DISCHARGE ? addChart([], i >= 2, DISCHARGE)
    : addChart(spec.split(',').filter(k => SERIES[k]), i >= 2));
  renderAddChart();
}
function applySharedTime() {
  if (shared.zoom) { const [a, b] = shared.zoom.split(',').map(Number); if (Number.isFinite(a) && Number.isFinite(b)) setView(a, b); }
  if (shared.t && D.path.length) { const t = Number(shared.t); if (Number.isFinite(t)) show(nearestIndex(t)); }
  delete shared.zoom; delete shared.t;
}
const round = (v, d) => String(+v.toFixed(d));
function shareLink() {
  const url = new URL(location.href);
  url.hash = 'path';
  if (hasInsPath() && hasGpsPath()) url.searchParams.set('path', pathSource());
  url.searchParams.set('charts', charts.map(ch => ch.kind === DISCHARGE ? DISCHARGE : ch.keys.join(',')).join(';'));
  const p = D.path[shownAt];
  if (p) url.searchParams.set('t', round(p.time_s, 2));
  if (viewT0 != null) url.searchParams.set('zoom', [viewT0, viewT1].map(v => round(v, 2)).join(','));
  if (view3d) url.searchParams.set('cam', [...view3d.camera.position.toArray(), ...view3d.controls.target.toArray()]
    .map(v => round(v, 1)).join(','));
  if (!$('showPlan').checked) url.searchParams.set('plan', '0');
  if ($('showHiddenWaypoints').checked) url.searchParams.set('wp', '1');
  if (!$('showSectors').checked) url.searchParams.set('sectors', '0');
  if (!$('follow').checked) url.searchParams.set('follow', '0');
  if (linkColors()) url.searchParams.set('colors', linkColors());
  FlightEvents.link(url);
  MediaSync.link(url);
  return url.href;
}
$('copyLink').onclick = async () => {
  const link = shareLink(), button = $('copyLink');
  try {
    await navigator.clipboard.writeText(link);
    button.textContent = '✓ Link copied';
    $('copiedNote').hidden = false;
    clearTimeout(button.copied);
    button.copied = setTimeout(() => { button.textContent = '🔗 Link to this view'; $('copiedNote').hidden = true; }, 2500);
  } catch { prompt('Copy this link:', link); }  // no clipboard access (e.g. plain http)
};
function fmtAxis(v) {
  const a = Math.abs(v);
  return String(parseFloat(v.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : 2)));  // 2.5, not 2.50
}
