// The pointer on a chart over time: hovering shows the values at that moment, a click goes there, dragging sideways and
// Ctrl (⌘) + wheel zoom, a double click shows the whole flight. The numbers of an axis: flight-chart-scale.js.
// From flight-*.js: D, playing, rel(), show(), nearestIndex(), nearestSample(), spanT(), zoomCharts(), resetZoom(),
// isZoomWheel(), ChartPlot, LineColors, Overlap, Series.
window.ChartPointer = (() => {
  const DRAG_PX = 6;  // a press that moves less is a click
  const MARK_PX = 6;  // a mark on the time axis this close to the pointer shows
  const TIP_GAP_PX = 12;
  const MAX_OTHER_GAP_S = 2;  // an overlapping flight shows with a point this close in time
  const dashedSwatch = color => `background:none;height:0;border-top:2px dashed ${color};vertical-align:middle`;
  const ZOOM_OUT = 1.25;
  const ZOOM_IN = .8;
  let drag = null;  // {canvas, fromX, toX, moved}

  // parts: the elements over the canvas {selection, hover (the guide line), tip}, and keys(): the series shown
  function bind(canvas, parts) {
    bindDrag(canvas, parts.selection);
    bindHover(canvas, parts);
    canvas.addEventListener('wheel', event => zoomByWheel(event, canvas), {passive: false});
    canvas.addEventListener('dblclick', event => {
      event.preventDefault();
      resetZoom();
    });
  }

  // ---- Hover

  function bindHover(canvas, {hover, tip, keys}) {
    const hide = () => {
      hover.style.display = tip.style.display = 'none';
    };
    canvas.addEventListener('pointermove', event => {
      const html = drag ? '' : tipHtml(canvas, event.clientX, keys());
      if (!html) {
        hide();
        return;
      }
      const box = canvas.getBoundingClientRect();
      const x = event.clientX - box.left;
      tip.innerHTML = html;
      hover.style.left = x + 'px';
      hover.style.display = tip.style.display = 'block';
      const width = tip.offsetWidth;
      const fitsRight = x + TIP_GAP_PX + width <= box.width;
      tip.style.left = (fitsRight ? x + TIP_GAP_PX : x - TIP_GAP_PX - width) + 'px';
    });
    canvas.addEventListener('pointerleave', hide);
  }

  // The time and the values there; '' outside the plot or without any
  function tipHtml(canvas, clientX, keys) {
    if (!D || D.path.length < 2 || !ChartPlot.contains(canvas, clientX)) return '';
    const point = D.path[nearestIndex(ChartPlot.timeAt(canvas, clientX))];
    const rows = [...valueRows(point, keys), ...otherRows(point.time_s, keys), ...markRows(point.time_s)];
    if (!rows.length) return '';
    const clock = point.utc ? ' · ' + esc(Times.time(point.utc, {seconds: true})) : '';
    return `<div class="mute">${rel(point.time_s)}${clock}</div>${rows.join('')}`;
  }

  function formatValue(value) {
    const size = Math.abs(value);
    if (size >= 100) return value.toFixed(0);
    return value.toFixed(size >= 10 ? 1 : 2);
  }

  function rowHtml(swatchStyle, label, value, unit) {
    const text = value == null ? '–' : `${formatValue(value)} ${esc(unit)}`;
    return `<div><span class="sw" style="${swatchStyle}"></span>${label} <b>${text}</b></div>`;
  }

  function valueRows(point, keys) {
    const colors = LineColors.of(keys);
    return keys.flatMap(key => {
      const series = Series.all[key];
      if (series.lines) return lineRows(series, colors[key], point.time_s);
      return rowHtml('background:' + series.color, esc(series.label), series.val(point), series.unit);
    });
  }

  // A row for each line of a message's series, with its value nearest to that moment
  function lineRows(series, colors, time) {
    return series.lines().map(({path, values, name, maxGap}, line) => {
      const i = nearestSample(path, time);
      const value = Math.abs(path[i].time_s - time) <= maxGap ? values[i] : null;
      const swatch = series.isTarget ? dashedSwatch(colors[line]) : 'background:' + colors[line];
      return rowHtml(swatch, esc(`${series.label} ${name}`.trim()), value, series.unit);
    });
  }

  // The overlapping flights at the same moment, dashed as their lines
  function otherRows(time, keys) {
    const rows = [];
    for (const other of Overlap.loaded()) {
      const point = other.samples[nearestSample(other.samples, time)];
      if (Math.abs(point.time_s - time) > MAX_OTHER_GAP_S) continue;
      const swatch = dashedSwatch(other.color);
      const aircraft = esc(other.info.aircraft || 'Unknown aircraft');
      for (const series of keys.map(key => Series.all[key])) {
        const value = series.val(point);
        if (value != null) rows.push(rowHtml(swatch, `${aircraft} · ${esc(series.label)}`, value, series.unit));
      }
    }
    return rows;
  }

  // The marks of modules at that moment
  function markRows(time) {
    const nearS = MARK_PX * ChartPlot.secondsPerPixel();
    return ChartPlot.marks()
      .filter(mark => Math.abs(mark.from - time) <= nearS)
      .map(mark => `<div class="tip-note">${mark.html}</div>`);
  }

  // ---- Drag and click

  function bindDrag(canvas, selection) {
    const isDragging = () => drag?.canvas === canvas;
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !ChartPlot.isDrawn()) return;
      canvas.setPointerCapture(event.pointerId);
      drag = {canvas, fromX: event.clientX, toX: event.clientX, moved: false};
    });
    canvas.addEventListener('pointermove', event => {
      if (!isDragging()) return;
      drag.toX = event.clientX;
      if (Math.abs(drag.toX - drag.fromX) > DRAG_PX) drag.moved = true;
      if (drag.moved) showSelection(canvas, selection);
    });
    canvas.addEventListener('pointerup', event => {
      if (!isDragging()) return;
      const {fromX, toX, moved} = drag;
      drag = null;
      selection.style.display = 'none';
      if (moved) zoomCharts(ChartPlot.timeAt(canvas, fromX), ChartPlot.timeAt(canvas, toX));
      else pickTime(canvas, event.clientX);
    });
    canvas.addEventListener('pointercancel', () => {
      if (!isDragging()) return;
      drag = null;
      selection.style.display = 'none';
    });
  }

  function showSelection(canvas, selection) {
    const from = ChartPlot.clampX(canvas, drag.fromX);
    const to = ChartPlot.clampX(canvas, drag.toX);
    selection.style.display = 'block';
    selection.style.left = Math.min(from, to) + 'px';
    selection.style.width = Math.max(1, Math.abs(to - from)) + 'px';
  }

  function pickTime(canvas, clientX) {
    if (D.path.length < 2) return;
    const i = nearestIndex(ChartPlot.timeAt(canvas, clientX));
    show(i);
    if (playing) playing.t = D.path[i].time_s;
  }

  // ---- Ctrl (⌘) + wheel: zooms around the time at the pointer

  function zoomByWheel(event, canvas) {
    if (!isZoomWheel(event)) return;  // scrolls the page
    event.preventDefault();
    if (!D || D.path.length < 2 || !ChartPlot.isDrawn()) return;
    const [from, to] = spanT();
    const t = ChartPlot.timeAt(canvas, event.clientX);
    const factor = event.deltaY > 0 ? ZOOM_OUT : ZOOM_IN;
    zoomCharts(t - (t - from) * factor, t + (to - t) * factor);
  }

  return {bind, isDragging: () => drag != null};
})();
