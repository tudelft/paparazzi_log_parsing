// The time slider while the charts are zoomed: it shows the same part of the flight as the charts under it, with its
// event ticks, videos and photos. A strip beside the play button (#sliderOverview) then shows the whole flight: drag
// the window on it to move the zoom, its sides to make it longer or shorter, double-click for all.
// From flight-*.js: D, shownTime, viewT0, viewT1, MIN_ZOOM_S, fullT(), spanT(), sliderSpan(), isSliderZoomed(),
// zoomCharts(), resetZoom(), ChartPointer, FlightEvents, FlightModes. From media-lane.js: MediaLane.
window.TimeSlider = (() => {
  const EDGE = .1;  // a zoom that moves along keeps this part of its length before the time shown
  const STRIP_HTML = '<span class="so-window"><i data-side="from"></i><i data-side="to"></i></span><b></b>';
  let drawnSpan = '';
  let drawnParts = null;  // the flight modes the strip was made with
  let drag = null;  // {side ('from', 'to', or none: all of the window), time, from, to}: where it started

  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

  // ---- Drawing: with the charts, so also after another zoom, size or layout

  function draw() {
    if (!D?.path?.length) return;
    const span = sliderSpan();
    if (span.join() !== drawnSpan) {
      drawnSpan = span.join();
      [$('scrub').min, $('scrub').max] = span;
      FlightEvents.drawTicks();
      MediaLane.place();
      Modules.call('flight.slider_zoom');
    }
    if (shownTime != null) $('scrub').value = shownTime;  // the slider itself keeps it within what it shows
    drawStrip();
  }

  function percentAt(time) {
    const [first, last] = fullT();
    return clamp((time - first) / (last - first || 1), 0, 1) * 100;
  }

  function partHtml({t0, t1, color}) {
    const left = percentAt(t0);
    const width = percentAt(t1) - left;
    return `<span style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%;background:${color}"></span>`;
  }

  function drawStrip() {
    const strip = $('sliderOverview');
    strip.hidden = !isSliderZoomed();
    if (strip.hidden) return;
    if (drawnParts !== FlightModes.parts()) {
      drawnParts = FlightModes.parts();
      strip.innerHTML = drawnParts.map(partHtml).join('') + STRIP_HTML;
    }
    const from = percentAt(viewT0);
    const box = strip.querySelector('.so-window');
    box.style.setProperty('--from', from + '%');
    box.style.setProperty('--length', percentAt(viewT1) - from + '%');
    strip.lastElementChild.style.left = percentAt(shownTime) + '%';
  }

  // ---- Moving the zoom, which keeps its length

  function moveZoom(from) {
    const [first, last] = fullT();
    const length = viewT1 - viewT0;
    const start = clamp(from, first, last - length);
    zoomCharts(start, start + length);
  }

  // Brings time t into the zoom, when it is outside
  function bringIntoView(t) {
    if (viewT0 == null || t >= viewT0 && t <= viewT1) return;
    const length = viewT1 - viewT0;
    moveZoom(t - length * (t > viewT1 ? EDGE : 1 - EDGE));
  }

  // While playing: past the end of the zoom it moves along, but not under a pointer that is dragging
  function follow(t) {
    if (t > viewT1 && !drag && !ChartPointer.isDragging()) bringIntoView(t);
  }

  // ---- The pointer on the strip

  function timeAt(event) {
    const box = $('sliderOverview').getBoundingClientRect();
    const [first, last] = fullT();
    return first + clamp((event.clientX - box.left) / box.width, 0, 1) * (last - first);
  }

  function startDrag(event) {
    if (event.button !== 0) return;
    const time = timeAt(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    if (!event.target.closest('.so-window')) moveZoom(time - (viewT1 - viewT0) / 2);
    drag = {side: event.target.dataset.side, time, from: viewT0, to: viewT1};
  }

  function moveDrag(event) {
    if (!drag) return;
    const by = timeAt(event) - drag.time;
    if (drag.side === 'from') zoomCharts(Math.min(drag.from + by, drag.to - MIN_ZOOM_S), drag.to);
    else if (drag.side === 'to') zoomCharts(drag.from, Math.max(drag.to + by, drag.from + MIN_ZOOM_S));
    else moveZoom(drag.from + by);
  }

  function endDrag() {
    drag = null;
  }

  const strip = $('sliderOverview');
  strip.onpointerdown = startDrag;
  strip.onpointermove = moveDrag;
  strip.onpointerup = strip.onpointercancel = endDrag;
  strip.ondblclick = resetZoom;
  return {bringIntoView, draw, follow};
})();
