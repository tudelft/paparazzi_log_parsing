// Map / 3D switch and the choices of View ▾, with the colours.

// 3D view of the path (Map / 3D switch, ?view=3d): this flight and the chosen overlapping flights over a flat
// OpenStreetMap ground, heights above each flight's first recorded height. three.js is loaded on first use.
let threeLoad = null, view3d = null;  // view3d: flight-3d-scene.js
let mapFit = null, mapNeedsFit = false;  // the map fitted while hidden (3D shown) fits again when first shown
const loadScript = src => new Promise((ok, fail) => {
  const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = fail; document.head.append(s); });
const loadThree = () => threeLoad ||= loadScript('https://unpkg.com/three@0.147.0/build/three.min.js')
  .then(() => loadScript('https://unpkg.com/three@0.147.0/examples/js/controls/OrbitControls.js'));
// 3D is the default view; ?view=map keeps the map. Without positions or WebGL the map is shown instead.
let no3d = false;
const is3d = () => !no3d && new URLSearchParams(location.search).get('view') !== 'map';
function setView3d(on) {
  const url = new URL(location.href);
  on ? url.searchParams.delete('view') : url.searchParams.set('view', 'map');
  history.replaceState(history.state, '', url);
  $('view2d').setAttribute('aria-pressed', String(!on));
  $('view3d').setAttribute('aria-pressed', String(on));
  $('map').hidden = on;
  $('map3d').hidden = !on;
  $('hiddenWaypointsBox').hidden = $('sectorsBox').hidden = on;  // map only
  $('view3dBox').hidden = !on;
  $('light3d').value = new URLSearchParams(location.search).get('light') === 'bright' ? 'bright' : 'sun';
  $('model3d').value = new URLSearchParams(location.search).get('model') || '';
  $('model3d').options[0].textContent = D?.aircraft_model_3d === 'custom' && D.aircraft_model_file ? 'Model: uploaded (aircraft)'
    : D?.aircraft_model_3d && D.aircraft_model_3d !== 'custom' ? `Model: ${D.aircraft_model_3d} (aircraft)` : 'Model: auto';
  $('heightLines').checked = new URLSearchParams(location.search).get('lines') === '1';
  $('carrotBox').hidden = !(D?.path || []).some(p => p.setpoint?.offset_m);
  $('setpointColorBox').hidden = $('ghostBox').hidden;
  $('carrotArrow').checked = carrotMode() !== 'off';
  $('carrotDist').checked = carrotMode() === 'dist';
  $('carrotDist').disabled = !$('carrotArrow').checked;
  $('ghostBox').hidden = !(D?.path || []).some(p => on ? p.setpoint : p.setpoint?.offset_m);  // the map: the position target only
  const ref = (D?.path || []).map(mapPos).find(geographicPosition);
  $('ground3d').hidden = !(ref && World3d.inNL(ref.lat, ref.lon));  // the aerial photo: the Netherlands only
  $('ground3d').value = !$('ground3d').hidden && new URLSearchParams(location.search).get('ground') !== 'map' ? 'aerial' : 'map';
  $('buildings3d').checked = new URLSearchParams(location.search).get('buildings') !== '0';
  $('ghost').checked = new URLSearchParams(location.search).get('ghost') === '1';
  $('heightScale').value = String(heightScale());
  if (on) Scene3d.build();
  else {
    Scene3d.dispose(); map?.invalidateSize(); if (mapNeedsFit) { mapNeedsFit = false; mapFit?.(); }
    if (marker && D?.path?.length) MapSetpoint.place(+$('scrub').value);  // Setpoint as just set from the URL
  }
}
$('view2d').onclick = () => setView3d(false);
$('view3d').onclick = () => setView3d(true);
// Height exaggeration of the 3D view (?zx=5).
const heightScale = () => [2, 5, 10].find(f => f === +new URLSearchParams(location.search).get('zx')) || 1;
$('heightScale').onchange = () => {
  const url = new URL(location.href);
  $('heightScale').value === '1' ? url.searchParams.delete('zx') : url.searchParams.set('zx', $('heightScale').value);
  history.replaceState(history.state, '', url);
  Scene3d.build();
};
// Height lines in the 3D view, off by default (?lines=1 shows them): shown or hidden without rebuilding the scene.
const heightLine = line => { line.userData.heightLine = true; line.visible = $('heightLines').checked; return line; };
$('heightLines').onchange = () => {
  const url = new URL(location.href);
  $('heightLines').checked ? url.searchParams.set('lines', '1') : url.searchParams.delete('lines');
  history.replaceState(history.state, '', url);
  view3d?.scene.traverse(o => { if (o.userData.heightLine) o.visible = $('heightLines').checked; });
  view3d?.render();
};
// Ground in 3D (the aerial photo in the Netherlands; ?ground=map: the map) and buildings (?buildings=0 hides them).
$('ground3d').onchange = () => {
  const url = new URL(location.href);
  $('ground3d').value === 'map' ? url.searchParams.set('ground', 'map') : url.searchParams.delete('ground');
  history.replaceState(history.state, '', url);
  Ground3d.replace();
};
$('buildings3d').onchange = () => {
  const url = new URL(location.href);
  $('buildings3d').checked ? url.searchParams.delete('buildings') : url.searchParams.set('buildings', '0');
  history.replaceState(history.state, '', url);
  Ground3d.toggleBuildings();
};
// Aircraft model in 3D (?model=quad|plane|dot; default: a plane when the flight keeps an airspeed, else a quad).
$('model3d').onchange = () => {
  const url = new URL(location.href);
  $('model3d').value ? url.searchParams.set('model', $('model3d').value) : url.searchParams.delete('model');
  history.replaceState(history.state, '', url);
  Aircraft3d.replace();
};
// Setpoint ghost, off by default (?ghost=1): the requested attitude and position target, from the parser's setpoint.
$('ghost').onchange = () => {
  const url = new URL(location.href);
  $('ghost').checked ? url.searchParams.set('ghost', '1') : url.searchParams.delete('ghost');
  history.replaceState(history.state, '', url);
  if (D?.path?.length) show(shownAt);
};
// Colours of the view's layers (View ▾ → Colours) and the setpoint arrow's options: kept in this browser, not in the
// address. A copied link (Link to this view) carries changed colours (?colors=path-ff0000.arrow-00aa00): they show
// on the page it opens without changing that browser's own choice.
const COLORS = {path: '#1f6feb', aircraft: '#ffd33d', waypoints: '#8250df', setpoint: '#f0a020', arrow: '#f0a020'};
const VIEW_KEY = 'logbook.flight.view';
const viewPrefs = (() => {
  try { const v = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
})();
const saveViewPrefs = () => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(viewPrefs)); } catch { /* private mode */ } };
const validColors = c => Object.fromEntries(Object.entries(c || {}).filter(([k, v]) => k in COLORS && /^#[0-9a-f]{6}$/.test(v) && v !== COLORS[k]));
let pageColors = (() => {
  const url = new URL(location.href), param = url.searchParams.get('colors');
  if (param == null) return validColors(viewPrefs.colors);
  url.searchParams.delete('colors');  // from a shared link: shown here, the address stays short
  history.replaceState(history.state, '', url);
  return validColors(Object.fromEntries(param.split('.').map(pair => pair.split('-')).map(([k, v]) => [k, '#' + (v || '').toLowerCase()])));
})();
const chosenColors = () => pageColors;
const linkColors = () => Object.entries(pageColors).map(([k, v]) => k + '-' + v.slice(1)).join('.');
const layerColor = key => pageColors[key] || COLORS[key];
const darker = (c, f = .75) => '#' + [1, 3, 5].map(i => Math.round(parseInt(c.slice(i, i + 2), 16) * f).toString(16).padStart(2, '0')).join('');
function paintSwatches() {
  for (const box of document.querySelectorAll('#showMenu [data-color]')) box.value = layerColor(box.dataset.color);
  $('defaultColors').hidden = !Object.keys(pageColors).length;
  document.documentElement.style.setProperty('--carrot-dist', darker(layerColor('arrow')));
}
// Draw the map and the 3D view again in the new colours, keeping where they look.
function setColors(chosen) {
  pageColors = validColors(chosen);
  viewPrefs.colors = pageColors;
  saveViewPrefs();
  paintSwatches();
  if (!D?.path?.length) return;
  if (map) {
    const at = shownAt, center = map.getCenter(), zoom = map.getZoom();
    FlightMap.rebuild();
    map.setView(center, zoom, {animate: false});
    show(at);
  }
  if (view3d) Scene3d.build();
}
for (const box of document.querySelectorAll('#showMenu [data-color]')) {
  box.onchange = () => setColors({...pageColors, [box.dataset.color]: box.value.toLowerCase()});
}
$('defaultColors').onclick = () => setColors({});
paintSwatches();
// The arrow to the position target and its distance (both on by default): only with Setpoint on.
const carrotMode = () => viewPrefs.carrot === false ? 'off' : viewPrefs.carrotDist === false ? 'arrow' : 'dist';
const carrotDistance = m => m < 10 ? m.toFixed(1) + ' m' : Math.round(m) + ' m';
// The distance with the target's height difference beside it ("12 m ↑3.0 m"); none under half a metre.
const carrotLabelText = (m, up) => carrotDistance(m) + (Number.isFinite(up) && Math.abs(up) >= .5 ? ` ${up > 0 ? '↑' : '↓'}${carrotDistance(Math.abs(up))}` : '');
$('carrotArrow').onchange = $('carrotDist').onchange = () => {
  viewPrefs.carrot = $('carrotArrow').checked;
  viewPrefs.carrotDist = $('carrotDist').checked;
  saveViewPrefs();
  $('carrotDist').disabled = !$('carrotArrow').checked;
  if (D?.path?.length) show(shownAt);
};

// Show flight plan also applies to the 3D view.
$('showPlan').addEventListener('change', () => Waypoints3d.toggle());
