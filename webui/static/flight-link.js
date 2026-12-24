// 🔗 Link to this view: copies a link that opens the page as it is now (charts, time, zoom, 3D camera, view options),
// and reads such a link. What only the link carries is taken out of the address once, so later changes are not mixed
// up with it; the rest (?view=, ?ghost=, ...) stays there.
// From flight-*.js: D, map, view3d, shownAt, viewT0, viewT1, show(), nearestIndex(), zoomCharts(), the path source of
// flight-track.js, Charts, ChartScale, FlightEvents, Instruments, LayerColors, TimeSlider. From media-sync.js:
// MediaSync.
window.ViewLink = (() => {
  const PARAMS = ['charts', 't', 'zoom', 'scale', 'cam', 'plan', 'wp', 'sectors', 'follow', 'events'];
  const COPIED_MS = 2500;
  const asked = takeFromAddress();  // {parameter: text}, until it is used
  const hasCharts = asked.charts != null;  // the link says which charts there are
  let copiedTimer = null;

  function takeFromAddress() {
    const url = new URL(location.href);
    const found = PARAMS.filter(name => url.searchParams.has(name));
    const values = Object.fromEntries(found.map(name => [name, url.searchParams.get(name)]));
    for (const name of found) url.searchParams.delete(name);
    if (found.length) history.replaceState(history.state, '', url);
    return values;
  }

  // What the link asks for a parameter, once; undefined without
  function take(name) {
    const value = asked[name];
    delete asked[name];
    return value;
  }

  // ---- Reading a link

  function applyBoxes() {
    const plan = take('plan');
    const hiddenWaypoints = take('wp');
    const sectors = take('sectors');
    const follow = take('follow');
    if (plan) $('showPlan').checked = plan !== '0';
    if (hiddenWaypoints) $('showHiddenWaypoints').checked = hiddenWaypoints === '1';
    if (sectors) $('showSectors').checked = sectors !== '0';
    if (follow) $('follow').checked = follow !== '0';
  }

  function applyCharts() {
    const charts = take('charts');
    const scales = take('scale');
    if (charts != null) Charts.fromLink(charts);
    if (scales) ChartScale.fromLink(scales, Charts.canvases());
  }

  // The zoom of the charts and the time shown, once the map is there
  function applyTime() {
    const [from, to] = (take('zoom') || '').split(',').map(Number);
    const time = Number(take('t') || NaN);
    if (Number.isFinite(from) && Number.isFinite(to)) zoomCharts(from, to);
    if (Number.isFinite(time) && D.path.length) show(nearestIndex(time));
  }

  // Path & charts at a time; when it was not opened yet, the time is shown once the map is there
  function showOnPath(time) {
    location.hash = 'path';
    TimeSlider.bringIntoView(time);
    if (map) show(nearestIndex(time));
    else asked.t = time;
    selectTab('path');
  }

  // ---- Making a link

  const rounded = (value, digits) => String(+value.toFixed(digits));

  function linkOfView() {
    const url = new URL(location.href);
    const set = (name, value) => url.searchParams.set(name, value);
    const point = D.path[shownAt];
    url.hash = 'path';
    if (hasInsPath() && hasGpsPath()) set('path', pathSource());
    set('charts', Charts.toLink());
    if (point) set('t', rounded(point.time_s, 2));
    if (viewT0 != null) set('zoom', [viewT0, viewT1].map(time => rounded(time, 2)).join(','));
    const scales = ChartScale.toLink(Charts.canvases());
    if (scales) set('scale', scales);
    if (view3d) set('cam', cameraText());
    if (!$('showPlan').checked) set('plan', '0');
    if ($('showHiddenWaypoints').checked) set('wp', '1');
    if (!$('showSectors').checked) set('sectors', '0');
    if (!$('follow').checked) set('follow', '0');
    if (LayerColors.toLink()) set('colors', LayerColors.toLink());
    if (Instruments.toLink()) set('instruments', Instruments.toLink());
    FlightEvents.link(url);
    MediaSync.link(url);
    return url.href;
  }

  // The position of the camera and the point it looks at: x,y,z,x,y,z
  function cameraText() {
    const numbers = [...view3d.camera.position.toArray(), ...view3d.controls.target.toArray()];
    return numbers.map(number => rounded(number, 1)).join(',');
  }

  function showCopied() {
    $('copyLink').textContent = '✓ Link copied';
    $('copiedNote').hidden = false;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      $('copyLink').textContent = '🔗 Link to this view';
      $('copiedNote').hidden = true;
    }, COPIED_MS);
  }

  $('copyLink').onclick = async () => {
    const link = linkOfView();
    try {
      await navigator.clipboard.writeText(link);
      showCopied();
    } catch {
      prompt('Copy this link:', link);  // no clipboard access (e.g. plain http)
    }
  };

  applyBoxes();
  return {applyCharts, applyTime, hasCharts, showOnPath, take};
})();
