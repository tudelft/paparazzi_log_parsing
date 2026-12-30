// An X/Y chart: one series against another, for the time the charts show. A dot per value of Y, with X at that same
// moment. The circles are the time of the slider; hover shows the values, a click moves the slider there.
// A chart is one of flight-chart-list.js with shown: [X, Y], or none; `geom` is added here: what the pointer needs of
// the last drawing. Lines of the same motor or sensor go together.
// From flight-*.js: D, rel(), show(), nearestIndex(), spanT(), PlotAxes, Series.
window.XyChart = (() => {
  // Pixels around the plot
  const LEFT = 58;
  const RIGHT = 14;
  const TOP = 8;
  const BOTTOM = 34;
  const {TICKS} = PlotAxes;
  const DOT = 2.5;
  const DOT_ALPHA = .55;  // darker where the flight was longer
  const CURSOR_RADIUS = 4.5;
  const REACH_PX = 30;  // the pointer shows the values of a dot this close
  const MAX_GAP_S = 5;  // between two values of the path: nothing in between
  const HALF_TURN = 180;

  // ---- The values

  function linesOf(series) {
    if (series.lines) return series.lines();
    return [{name: '', path: D.path, values: D.path.map(series.val), color: series.color, maxGap: MAX_GAP_S}];
  }

  // [{name, color, maxGap, points: [{time, x, y}]}] in the time shown: a line for each of Y
  function pairsOf(xSeries, ySeries) {
    const xLines = linesOf(xSeries);
    const yLines = linesOf(ySeries);  // also without X: this starts reading them
    if (!xLines.length) return [];
    return yLines.map(line => {
      const xLine = xLines.find(({name}) => name === line.name) || xLines[0];
      return {name: line.name, color: line.color, maxGap: line.maxGap, points: pointsOf(xLine, line, xSeries.unit)};
    });
  }

  function pointsOf(xLine, yLine, xUnit) {
    const [from, to] = spanT();
    const points = [];
    let next = 0;  // the first value of X at or after the time of Y
    yLine.path.forEach(({time_s: time}, i) => {
      const y = yLine.values[i];
      if (y == null || time < from || time > to) return;
      while (next < xLine.path.length && xLine.path[next].time_s < time) next++;
      const x = valueAt(xLine, next, time, xUnit);
      if (x != null) points.push({time, x, y});
    });
    return points;
  }

  // Between the values before and after this time; null in a gap
  function valueAt({path, values, maxGap}, next, time, unit) {
    const after = values[next];
    if (path[next]?.time_s === time) return after;
    const before = values[next - 1];
    if (before == null || after == null) return null;
    const start = path[next - 1].time_s;
    const interval = path[next].time_s - start;
    if (interval > maxGap) return null;
    const isAngle = unit.startsWith('°') && !unit.includes('/s');
    const isWrapped = isAngle && Math.abs(after - before) > HALF_TURN;  // from 359° to 0°
    return isWrapped ? before : before + (after - before) * (time - start) / interval;
  }

  // ---- Drawing

  // cursor: the path point to mark; paper: {width, height, scale} for an exported chart
  function draw(chart, cursor, paper) {
    const plot = PlotAxes.prepare(chart.canvas, paper);
    plot.ctx.font = '11px system-ui';
    chart.geom = null;
    const [xSeries, ySeries] = chart.shown.map(key => Series.all[key]);
    if (!xSeries || !ySeries) {
      PlotAxes.write(plot, 'Choose a series for X and another for Y');
      return;
    }
    const lines = pairsOf(xSeries, ySeries);
    const points = lines.flatMap(line => line.points);
    if (!points.length) {
      const note = xSeries.note || ySeries.note;
      PlotAxes.write(plot, note || 'No values of both in this part of the flight');
      return;
    }
    const xAxis = axisOf(points.map(point => point.x));
    const yAxis = axisOf(points.map(point => point.y));
    plot.x = value => LEFT + (value - xAxis.low) / (xAxis.high - xAxis.low) * (plot.width - LEFT - RIGHT);
    plot.y = value => TOP + (yAxis.high - value) / (yAxis.high - yAxis.low) * (plot.height - TOP - BOTTOM);
    chart.geom = {lines, x: plot.x, y: plot.y, xSeries, ySeries};
    drawGrid(plot, xAxis, yAxis);
    drawNames(plot, xSeries, ySeries);
    for (const line of lines) drawDots(plot, line);
    if (cursor != null) drawCursor(plot, lines, D.path[cursor].time_s);
  }

  function axisOf(values) {
    const axis = {low: Infinity, high: -Infinity};
    for (const value of values) {
      if (value < axis.low) axis.low = value;
      if (value > axis.high) axis.high = value;
    }
    if (axis.high === axis.low) axis.high += 1;
    PlotAxes.round(axis);
    return axis;
  }

  function drawGrid({ctx, x, y, width, height, colorOf}, xAxis, yAxis) {
    ctx.strokeStyle = colorOf('--line', '#dfe3e8');
    ctx.fillStyle = colorOf('--mute', '#6b7785');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.textBaseline = 'middle';
    for (let k = 0; k <= TICKS; k++) {
      const xValue = xAxis.low + (xAxis.high - xAxis.low) * k / TICKS;
      const yValue = yAxis.low + (yAxis.high - yAxis.low) * k / TICKS;
      const left = Math.round(x(xValue)) + .5;  // on half a pixel: a sharp line
      const top = Math.round(y(yValue)) + .5;
      ctx.moveTo(left, TOP);
      ctx.lineTo(left, height - BOTTOM);
      ctx.moveTo(LEFT, top);
      ctx.lineTo(width - RIGHT, top);
      ctx.textAlign = 'center';
      ctx.fillText(PlotAxes.text(xValue), left, height - BOTTOM + 9);
      ctx.textAlign = 'right';
      ctx.fillText(PlotAxes.text(yValue), LEFT - 6, top);
    }
    ctx.stroke();
  }

  const nameOf = ({label, unit}) => unit ? `${label} (${unit})` : label;

  function drawNames({ctx, width, height, colorOf}, xSeries, ySeries) {
    ctx.fillStyle = colorOf('--txt', '#1d2733');
    ctx.textAlign = 'center';
    ctx.fillText(nameOf(xSeries), (LEFT + width - RIGHT) / 2, height - 7);
    ctx.save();
    ctx.translate(8, (TOP + height - BOTTOM) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(nameOf(ySeries), 0, 0);
    ctx.restore();
  }

  function drawDots({ctx, x, y}, {color, points}) {
    ctx.fillStyle = color;
    ctx.globalAlpha = DOT_ALPHA;
    for (const point of points) ctx.fillRect(x(point.x) - DOT / 2, y(point.y) - DOT / 2, DOT, DOT);
    ctx.globalAlpha = 1;
  }

  function drawCursor({ctx, x, y, colorOf}, lines, time) {
    ctx.strokeStyle = colorOf('--txt', '#1d2733');
    ctx.lineWidth = 1.5;
    for (const {points, maxGap, color} of lines) {
      if (!points.length) continue;
      const point = nearestPoint(points, time);
      if (Math.abs(point.time - time) > maxGap) continue;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x(point.x), y(point.y), CURSOR_RADIUS, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
  }

  function nearestPoint(points, time) {
    return points.reduce((best, point) => Math.abs(point.time - time) < Math.abs(best.time - time) ? point : best);
  }

  // ---- Pointer

  // {point, line} of the dot nearest to the pointer; null without one close by
  function dotAt({canvas, geom}, event) {
    if (!geom) return null;
    const box = canvas.getBoundingClientRect();
    const left = event.clientX - box.left;
    const top = event.clientY - box.top;
    let best = null;
    let reach = REACH_PX;
    for (const line of geom.lines) {
      for (const point of line.points) {
        const distance = Math.hypot(geom.x(point.x) - left, geom.y(point.y) - top);
        if (distance >= reach) continue;
        reach = distance;
        best = {point, line};
      }
    }
    return best;
  }

  function tipHtml(dot, {xSeries, ySeries}) {
    if (!dot) return '';
    const {point, line} = dot;
    const row = ({label, unit}, value) => `<div>${esc(label)} <b>${PlotAxes.text(value)} ${esc(unit)}</b></div>`;
    const name = line.name ? ` · <span class="sw" style="background:${line.color}"></span>${esc(line.name)}` : '';
    return `<div class="mute">${rel(point.time)}${name}</div>${row(xSeries, point.x)}${row(ySeries, point.y)}`;
  }

  // tip: the element for the values under the pointer
  function bindPointer(chart, {tip}) {
    const {canvas} = chart;
    canvas.addEventListener('pointermove', event =>
      PlotAxes.showTip(canvas, tip, event, chart.geom && tipHtml(dotAt(chart, event), chart.geom)));
    canvas.addEventListener('pointerleave', () => { tip.style.display = 'none'; });
    canvas.addEventListener('click', event => {
      const dot = dotAt(chart, event);
      if (dot) show(nearestIndex(dot.point.time));
    });
  }

  return {bindPointer, draw};
})();
