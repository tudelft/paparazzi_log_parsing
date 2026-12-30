// The vertical zoom of a chart over time: dragging up or down over the numbers of an axis shows that part of it,
// Ctrl (⌘) + wheel zooms around the pointer, a double click makes it automatic again. Axes on the same side go together.
// A scale stays when the time shown changes; it belongs to a chart and a unit.
// From flight-*.js: shownAt, ZOOM_KEY, isZoomWheel(), updateResetZoom(), Charts, ChartPlot, PlotAxes.
window.ChartScale = (() => {
  const DRAG_PX = 6;  // a press that moves less does nothing
  const ZOOM_OUT = 1.25;
  const ZOOM_IN = .8;
  const MAX_ZOOM = 1000;  // times the automatic scale
  const TIP = `Drag up or down over the numbers, or ${ZOOM_KEY} + scroll, to zoom vertically · double-click: automatic`;
  const scales = new Map();  // canvas -> {unit: {low, high}}: the axes that are not automatic
  const drawn = new WeakMap();  // canvas -> the axes as last drawn, with `automatic`: the height of their own range

  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
  const sideOf = i => i % 2 === 0 ? 'left' : 'right';  // as ChartPlot draws them
  const axesOn = (canvas, side) => (drawn.get(canvas) || []).filter((axis, i) => sideOf(i) === side);

  // ---- The scales

  // Gives the axes of a chart that is being drawn their chosen range
  function apply(canvas, axes) {
    const chosen = scales.get(canvas) || {};
    for (const axis of axes) {
      axis.automatic = axis.high - axis.low;
      if (!chosen[axis.unit]) continue;
      Object.assign(axis, chosen[axis.unit]);
      roundFinely(axis);
    }
    drawn.set(canvas, axes);
    for (const element of canvas.parentElement?.querySelectorAll('.chartAxis') || []) {
      element.hidden = !axesOn(canvas, element.dataset.side).length;
    }
  }

  // To two digits of the step between the lines: PlotAxes.round could show twice the chosen part
  function roundFinely(axis) {
    const step = (axis.high - axis.low) / PlotAxes.TICKS;
    const digit = 10 ** (Math.floor(Math.log10(step)) - 1);
    axis.low = Math.floor(axis.low / digit + 1e-6) * digit;
    axis.high = axis.low + PlotAxes.TICKS * Math.ceil((axis.high - axis.low) / PlotAxes.TICKS / digit - 1e-6) * digit;
  }

  function choose(canvas, {unit, automatic}, low, high) {
    const chosen = {...scales.get(canvas)};
    if (high - low >= automatic) delete chosen[unit];
    else if (high - low >= automatic / MAX_ZOOM) chosen[unit] = {low, high};
    if (Object.keys(chosen).length) scales.set(canvas, chosen);
    else scales.delete(canvas);
  }

  function redraw() {
    updateResetZoom();
    Charts.draw(shownAt);
  }

  function isAny() {
    for (const canvas of scales.keys()) {
      if (!canvas.isConnected) scales.delete(canvas);  // of a removed or exported chart
    }
    return scales.size > 0;
  }

  const reset = () => scales.clear();

  // For an exported chart
  function copy(from, to) {
    if (scales.has(from)) scales.set(to, scales.get(from));
  }

  // ---- The pointer, on an element over the numbers

  // plot: the element around the canvas
  function bind(canvas, plot) {
    for (const side of ['left', 'right']) {
      const element = document.createElement('div');
      element.className = 'chartAxis';
      element.dataset.side = side;
      element.title = TIP;
      element.hidden = true;
      element.append(document.createElement('i'));
      plot.append(element);
      bindDrag(canvas, element);
      element.addEventListener('wheel', event => zoomByWheel(event, canvas, side), {passive: false});
      element.addEventListener('dblclick', () => {
        for (const axis of axesOn(canvas, side)) choose(canvas, axis, axis.low, Infinity);
        redraw();
      });
    }
  }

  const valueAt = ({low, high}, fraction) => high - fraction * (high - low);

  function bindDrag(canvas, element) {
    const selection = element.firstElementChild;
    let fromY = null;
    const isMoved = event => fromY != null && Math.abs(event.clientY - fromY) > DRAG_PX;
    const end = () => {
      fromY = null;
      selection.style.display = 'none';
    };
    element.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      element.setPointerCapture(event.pointerId);
      fromY = event.clientY;
    });
    element.addEventListener('pointermove', event => {
      if (!isMoved(event)) return;
      const {top, height} = element.getBoundingClientRect();
      const [from, to] = [fromY, event.clientY].map(y => clamp(y - top, 0, height)).sort((a, b) => a - b);
      selection.style.display = 'block';
      selection.style.top = from + 'px';
      selection.style.height = to - from + 'px';
    });
    element.addEventListener('pointerup', event => {
      if (isMoved(event)) zoomToPart(canvas, element.dataset.side, fromY, event.clientY);
      end();
    });
    element.addEventListener('pointercancel', end);
  }

  function zoomToPart(canvas, side, fromY, toY) {
    const top = ChartPlot.heightAt(canvas, Math.min(fromY, toY));
    const bottom = ChartPlot.heightAt(canvas, Math.max(fromY, toY));
    for (const axis of axesOn(canvas, side)) choose(canvas, axis, valueAt(axis, bottom), valueAt(axis, top));
    redraw();
  }

  function zoomByWheel(event, canvas, side) {
    if (!isZoomWheel(event)) return;  // scrolls the page
    event.preventDefault();
    const factor = event.deltaY > 0 ? ZOOM_OUT : ZOOM_IN;
    for (const axis of axesOn(canvas, side)) {
      const value = valueAt(axis, ChartPlot.heightAt(canvas, event.clientY));
      const {low, high} = scales.get(canvas)?.[axis.unit] || axis;  // not as rounded for drawing: small steps add up
      choose(canvas, axis, value - (value - low) * factor, value + (high - value) * factor);
    }
    redraw();
  }

  // ---- In a link to this view (flight-link.js), as chart,low,high,unit;…

  function toLink(canvases) {
    const short = value => String(+value.toPrecision(6));
    const linkOf = (canvas, i) => Object.entries(scales.get(canvas) || {})
      .map(([unit, {low, high}]) => [i, short(low), short(high), unit].join(','));
    return canvases.flatMap(linkOf).join(';');
  }

  function fromLink(text, canvases) {
    for (const part of text.split(';')) {
      const [i, low, high, ...unit] = part.split(',');
      const canvas = canvases[i];
      if (!canvas || !(+high > +low)) continue;
      scales.set(canvas, {...scales.get(canvas), [unit.join(',')]: {low: +low, high: +high}});
    }
    updateResetZoom();
  }

  return {apply, bind, copy, fromLink, isAny, reset, toLink};
})();
