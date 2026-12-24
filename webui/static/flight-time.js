// The moment shown, on every part of the page, and the time axis of the time slider and the charts.
// Plain names, as most flight-*.js and media-*.js files use them. From flight-*.js: D, rel(), pt(), Charts,
// ChartScale, FlightEvents, Instruments, MapMarkers, Overlap, Readout. From media-sync.js: MediaSync.
// Between two path points less than this apart (seconds), a time in between is drawn in between (smooth play)
const SMOOTH_GAP = 3;
const MIN_ZOOM_S = .4;  // the charts zoom in no further than this
let shownAt = 0;  // index of the path point shown; the time slider itself is in seconds, as the charts
let shownTime = null;  // the time shown [s]; the slider cannot tell while it is zoomed to another part
let viewT0 = null, viewT1 = null;  // the part of the flight the charts are zoomed to (null: all of it)

// Shows path point i, or time t near it (while playing, between two points)
function show(i, t) {
  const point = pt(i);
  if (!point) {
    Readout.clear();
    return;
  }
  const time = t ?? point.time_s;
  Overlap.moveMarkers(i, t);
  MapMarkers.place(i, t);
  shownAt = i;
  shownTime = time;
  $('scrub').value = time;
  $('playNow').textContent = rel(time).replace(/\.\d$/, '');
  $('scrub').setAttribute('aria-valuetext', $('playNow').textContent);
  showCaptions(time);
  MediaSync.at(time);
  Readout.show(point);
  Instruments.show(i, t);
  Charts.draw(i);
}

// The events at time t, in the view, and what modules show there
function showCaptions(t) {
  FlightEvents.showAt(t);
  Modules.call('flight.at', t);
}

$('follow').onchange = () => {
  if (D?.path?.length) show(shownAt);
};

// ---- Time axis

// The whole flight: [first, last] time
function fullT() {
  return [D.path[0].time_s, D.path[D.path.length - 1].time_s];
}

// What the charts show: [from, to]
function spanT() {
  return viewT0 != null ? [viewT0, viewT1] : fullT();
}

// The time axis of the time slider or a flight mode band: of the charts when they are under it, else the whole flight
const landscapePhone = matchMedia('(orientation: landscape) and (max-height: 500px)');
function timeSpanOf(element) {
  const isBesideCharts = document.body.matches('.fs.fs-side') || element.ownerDocument !== $('charts').ownerDocument;
  const isWithoutCharts = document.body.matches('.fs') && landscapePhone.matches;
  return isBesideCharts || isWithoutCharts ? fullT() : spanT();
}

const sliderSpan = () => timeSpanOf($('scrub'));

function isSliderZoomed() {
  const [from, to] = sliderSpan();
  return viewT0 != null && from === viewT0 && to === viewT1;
}

// Whether time t is in the part of the flight on the time slider
function isOnSlider(t) {
  const [from, to] = sliderSpan();
  return !isSliderZoomed() || t >= from && t <= to;
}

// Where time t is on the time slider, in % (event ticks, and the media lane)
function sliderAt(t) {
  const [first, last] = sliderSpan();
  return Math.min(Math.max((t - first) / (last - first || 1), 0), 1) * 100;
}

// Index of the point of a path (sorted by time) nearest to time t
function nearestSample(path, t) {
  let low = 0;
  let high = path.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (path[middle].time_s < t) low = middle;
    else high = middle;
  }
  return Math.abs(path[high].time_s - t) < Math.abs(path[low].time_s - t) ? high : low;
}

// The same in this flight's path
function nearestIndex(t) {
  return nearestSample(D.path, t);
}

// ---- Zoom of the charts

// Zooms the charts to the time between a and b (in any order)
function zoomCharts(a, b) {
  const [first, last] = fullT();
  let from = Math.max(first, Math.min(a, b));
  let to = Math.min(last, Math.max(a, b));
  if (to - from < MIN_ZOOM_S) {
    const middle = (from + to) / 2;
    from = Math.max(first, middle - MIN_ZOOM_S / 2);
    to = Math.min(last, middle + MIN_ZOOM_S / 2);
  }
  const isWholeFlight = to - from >= last - first - 1e-6;
  viewT0 = isWholeFlight ? null : from;
  viewT1 = isWholeFlight ? null : to;
  updateResetZoom();
  Charts.draw(shownAt);
}

function updateResetZoom() {
  $('resetZoom').disabled = viewT0 == null && !ChartScale.isAny();
}

// The whole flight, with automatic vertical axes
function resetZoom() {
  viewT0 = viewT1 = null;
  ChartScale.reset();
  updateResetZoom();
  if (D) Charts.draw(shownAt);
}
$('resetZoom').onclick = resetZoom;
