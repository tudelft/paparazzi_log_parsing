// Draws a chart over time: the mode colours, the lines of this flight and of the overlapping flights, an axis
// per unit, the battery's alarm levels, the marks of modules and the time shown.
// From flight-*.js: D, viewT0, spanT(), rel(), FlightBattery, FlightModes, Overlap, Series.
window.ChartPlot = (() => {
  // Pixels around the plot; the time slider has the same sides
  const LEFT = 58;
  const RIGHT = 58;
  const TOP = 8;
  const BOTTOM = 16;
  const TICKS = 4;  // steps on each axis
  const ROUND_STEPS = [1, 2, 2.5, 5, 10];
  const CELL_UNIT = 'V/cell';
  const COMPASS_UNIT = '° from';
  const ZOOMED_MARGIN = .08;  // of the values, above and below them
  const MAX_GAP_S = 5;  // a longer gap in an overlapping flight breaks its line
  const LABEL_HEIGHT = 12;
  const MARK_HEIGHT = 6;
  const MIN_MARK_WIDTH = 2;
  let area = null;  // the last plot drawn {t0, t1, width}: all charts have the same time axis and width

  // ---- Where a time is, for the pointer (flight-chart-pointer.js); x in pixels from the canvas's left

  const isDrawn = () => area != null;
  const plotWidth = () => area.width - LEFT - RIGHT;
  const secondsPerPixel = () => (area.t1 - area.t0) / plotWidth();
  const xOf = (canvas, clientX) => clientX - canvas.getBoundingClientRect().left;

  function clampX(canvas, clientX) {
    return Math.min(Math.max(xOf(canvas, clientX), LEFT), area.width - RIGHT);
  }

  function contains(canvas, clientX) {
    if (!isDrawn()) return false;
    const x = xOf(canvas, clientX);
    return x >= LEFT && x <= area.width - RIGHT;
  }

  function timeAt(canvas, clientX) {
    const fraction = (clampX(canvas, clientX) - LEFT) / plotWidth();
    return area.t0 + fraction * (area.t1 - area.t0);
  }

  // ---- Drawing

  // keys: of Series.all; cursor: the path point to mark; paper: {width, height, scale} for an exported chart, always
  // in the light colours (flight-chart-export.js)
  function draw(canvas, keys, cursor, paper) {
    const plot = preparePlot(canvas, paper);
    if (D.path.length < 2) return;
    [plot.t0, plot.t1] = spanT();
    if (!paper) area = {t0: plot.t0, t1: plot.t1, width: plot.width};
    if ($('modeColors').checked) drawModes(plot);
    const axes = findAxes(keys, plot);
    const cellAxis = axes.find(axis => axis.unit === CELL_UNIT);
    plot.ctx.font = '11px system-ui';
    plot.ctx.textBaseline = 'middle';
    drawGrid(plot);
    if (cellAxis && FlightBattery.analysis()?.settings.low_v) drawLowBattery(plot);
    if (cellAxis) drawAlarmLevels(plot, cellAxis);
    axes.forEach((axis, i) => {
      for (const line of axis.lines) drawLine(plot, axis, line);
      drawAxisLabels(plot, axis, i % 2 === 0);
    });
    drawTimeLabels(plot);
    drawMarks(plot);
    if (cursor != null) drawCursor(plot, D.path[cursor].time_s);
  }

  // Clears the canvas at its size on the page, or on paper
  function preparePlot(canvas, paper) {
    const {width, height} = paper || canvas.getBoundingClientRect();
    const scale = paper?.scale || canvas.ownerDocument.defaultView?.devicePixelRatio || 1;
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.clearRect(0, 0, width, height);
    const colorOf = (name, fallback) => paper ? fallback : pageColor(name, fallback);
    return {ctx, width, height, right: width - RIGHT, bottom: height - BOTTOM, colorOf};
  }

  // x of time t, at the edge when it is outside the plot
  function timeX({t0, t1, width}, t) {
    const inside = Math.min(Math.max(t, t0), t1);
    return LEFT + (inside - t0) / (t1 - t0 || 1) * (width - LEFT - RIGHT);
  }

  function valueY({height}, axis, value) {
    return TOP + (1 - (value - axis.low) / (axis.high - axis.low)) * (height - TOP - BOTTOM);
  }

  const tickY = ({height}, k) => TOP + k / TICKS * (height - TOP - BOTTOM);

  // On half a pixel: a sharp line of one pixel
  function drawHorizontal({ctx, right}, y) {
    ctx.beginPath();
    ctx.moveTo(LEFT, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }

  function pageColor(name, fallback) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  }

  // ---- Axes: one per unit, shared by the lines with that unit

  // [{unit, low, high, lines}]
  function findAxes(keys, plot) {
    const isZoomed = viewT0 != null;
    const axes = [];
    for (const series of keys.map(key => Series.all[key]).filter(Boolean)) {
      const lines = linesOf(series);
      const range = rangeOf(lines, plot);
      if (!range) continue;
      if (!isZoomed && !series.noZero) includeZero(range);
      let axis = axes.find(other => other.unit === series.unit);
      if (!axis) axes.push(axis = {unit: series.unit, ...range, lines: []});
      axis.low = Math.min(axis.low, range.low);
      axis.high = Math.max(axis.high, range.high);
      if (series.unit === CELL_UNIT && FlightBattery.analysis() && !isZoomed) addRoomForLevels(axis);
      if (axis.high <= axis.low) axis.high = axis.low + 1;
      axis.lines.push(...lines);
    }
    for (const axis of axes) {
      if (isZoomed) addMargin(axis);
      if (axis.unit === COMPASS_UNIT && !isZoomed) Object.assign(axis, {low: 0, high: 360});  // 0, 90, 180, 270, 360
      else roundAxis(axis);
    }
    return axes;
  }

  // This flight's line, then the overlapping flights' (dashed, in their map colour) on the same axis. A series of a
  // message has its own lines, of this flight only.
  function linesOf(series) {
    if (series.lines) return series.lines();
    const own = {path: D.path, values: D.path.map(series.val), color: series.color};
    const others = Overlap.loaded().map(({samples, color}) =>
      ({path: samples, values: samples.map(series.val), color, isOther: true, maxGap: MAX_GAP_S}));
    return [own, ...others];
  }

  // The lowest and highest value in the time shown; null without any
  function rangeOf(lines, {t0, t1}) {
    let low = Infinity;
    let high = -Infinity;
    for (const {path, values} of lines) {
      for (let i = 0; i < path.length; i++) {
        const t = path[i].time_s;
        const value = values[i];
        if (value == null || t < t0 || t > t1) continue;
        if (value < low) low = value;
        if (value > high) high = value;
      }
    }
    return low === Infinity ? null : {low, high};
  }

  function includeZero(range) {
    range.low = Math.min(range.low, 0);
    range.high = Math.max(range.high, 0);
  }

  // For the LOW_BAT and CRITIC_BAT lines
  function addRoomForLevels(axis) {
    const levels = FlightBattery.levels().filter(level => level.key !== 'catastrophic_v').map(level => level.v);
    axis.low = Math.min(axis.low, ...levels) - .05;
  }

  function addMargin(axis) {
    const margin = (axis.high - axis.low) * ZOOMED_MARGIN || .1;
    axis.low -= margin;
    axis.high += margin;
  }

  // Rounds the axis to four equal steps of 1, 2, 2.5 or 5 × 10^n, so the labels at the grid lines are easy to read
  function roundAxis(axis) {
    const exactStep = (axis.high - axis.low) / TICKS;
    const magnitude = 10 ** Math.floor(Math.log10(exactStep));
    const steps = ROUND_STEPS.map(step => step * magnitude);
    const lowFor = step => Math.floor(axis.low / step + 1e-9) * step;
    let step = steps.find(candidate => candidate >= exactStep);
    let low = lowFor(step);
    while (low + TICKS * step < axis.high - 1e-9) {
      const current = step;
      step = steps.find(candidate => candidate > current) || current * 2;
      low = lowFor(step);
    }
    axis.low = low;
    axis.high = low + TICKS * step;
  }

  // ---- Behind the lines

  function drawModes(plot) {
    const {ctx, t0, t1, bottom} = plot;
    ctx.globalAlpha = .13;
    for (const part of FlightModes.parts()) {
      if (part.t1 <= t0 || part.t0 >= t1) continue;
      const x = timeX(plot, part.t0);
      ctx.fillStyle = part.color;
      ctx.fillRect(x, TOP, timeX(plot, part.t1) - x, bottom - TOP);
    }
    ctx.globalAlpha = 1;
  }

  function drawGrid(plot) {
    plot.ctx.strokeStyle = plot.colorOf('--line', '#dfe3e8');
    plot.ctx.lineWidth = 1;
    for (let k = 0; k <= TICKS; k++) drawHorizontal(plot, Math.round(tickY(plot, k)) + .5);
  }

  // The time below LOW_BAT_LEVEL, shaded: one band per stretch
  function drawLowBattery(plot) {
    const {ctx, bottom} = plot;
    ctx.fillStyle = 'rgba(188, 76, 0, .13)';
    const lowVoltage = FlightBattery.analysis().settings.low_v;
    let from = null;
    D.path.forEach((point, i) => {
      const isLow = point.battery_voltage_v < lowVoltage;
      if (isLow && from == null) from = point.time_s;
      const isEnd = !isLow || i === D.path.length - 1;
      if (!isEnd || from == null) return;
      const x = timeX(plot, from);
      ctx.fillRect(x, TOP, Math.max(timeX(plot, point.time_s) - x, 1), bottom - TOP);
      from = null;
    });
  }

  // The airframe's alarm levels, per cell
  function drawAlarmLevels(plot, axis) {
    const {ctx} = plot;
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    let lastLabelY = -Infinity;
    for (const level of FlightBattery.levels()) {
      if (level.v < axis.low || level.v > axis.high) continue;
      const y = Math.round(valueY(plot, axis, level.v)) + .5;
      ctx.strokeStyle = ctx.fillStyle = level.color || plot.colorOf('--txt', '#1d2733');
      drawHorizontal(plot, y);
      if (y - lastLabelY < LABEL_HEIGHT) continue;  // no labels on top of each other
      ctx.fillText(level.name, LEFT + 4, y - 2);
      lastLabelY = y;
    }
    ctx.restore();
  }

  // ---- Lines and labels

  // Also the parts to the points just outside the time shown, cut off at the edges
  function drawLine(plot, axis, {path, values, color, isOther, maxGap}) {
    const {ctx, t0, t1, right, bottom} = plot;
    const perSecond = (right - LEFT) / (t1 - t0 || 1);
    const isBeside = i => path[i + 1]?.time_s < t0 || path[i - 1]?.time_s > t1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(LEFT, 0, right - LEFT, bottom + 1);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = isOther ? 1.25 : 1.5;
    ctx.setLineDash(isOther ? [5, 3] : []);
    ctx.beginPath();
    let isStarted = false;
    for (let i = 0; i < path.length; i++) {
      const t = path[i].time_s;
      if (values[i] == null || isBeside(i)) {
        isStarted = false;
        continue;
      }
      if (maxGap && i && t - path[i - 1].time_s > maxGap) isStarted = false;
      const x = LEFT + (t - t0) * perSecond;
      const y = valueY(plot, axis, values[i]);
      if (isStarted) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      isStarted = true;
    }
    ctx.stroke();
    ctx.restore();
  }

  // Fewer decimals for larger values, and 2.5 rather than 2.50
  function axisText(value) {
    const size = Math.abs(value);
    const small = size >= 10 ? 1 : 2;
    return String(parseFloat(value.toFixed(size >= 100 ? 0 : small)));
  }

  // The axes are left and right in turn, each in the colour of its first line
  function drawAxisLabels(plot, axis, isLeft) {
    const {ctx, width, bottom} = plot;
    ctx.fillStyle = axis.lines[0].color;
    ctx.textAlign = isLeft ? 'left' : 'right';
    for (let k = 0; k <= TICKS; k++) {
      const value = axis.high - (axis.high - axis.low) * k / TICKS;
      const text = axisText(value) + (k === 0 ? ' ' + axis.unit : '');
      const y = Math.min(Math.max(tickY(plot, k), TOP + 4), bottom - 2);
      ctx.fillText(text, isLeft ? 2 : width - 2, y);
    }
  }

  function drawTimeLabels({ctx, t0, t1, width, height, colorOf}) {
    ctx.fillStyle = colorOf('--mute', '#6b7785');
    ctx.textAlign = 'center';
    for (let k = 0; k <= TICKS; k++) {
      const x = LEFT + (width - LEFT - RIGHT) * k / TICKS;
      ctx.fillText(rel(t0 + (t1 - t0) * k / TICKS), x, height - 6);
    }
  }

  // [{from, to, color, html}]: what modules mark on the time axis, in seconds; html (escaped) shows at the pointer
  const marks = () => Modules.list('flight.chart_marks');

  // A short bar on the time axis per mark, as long as it lasts
  function drawMarks(plot) {
    const {ctx, t0, t1, bottom} = plot;
    for (const mark of marks()) {
      if (Math.max(mark.to, mark.from) < t0 || mark.from > t1) continue;
      const x = timeX(plot, mark.from);
      const width = Math.max(timeX(plot, mark.to) - x, MIN_MARK_WIDTH);
      ctx.fillStyle = mark.color;
      ctx.fillRect(x, bottom - MARK_HEIGHT, width, MARK_HEIGHT);
    }
  }

  function drawCursor(plot, t) {
    const {ctx, t0, t1, bottom} = plot;
    if (t < t0 || t > t1) return;
    const x = timeX(plot, t);
    ctx.strokeStyle = plot.colorOf('--txt', '#000');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, TOP);
    ctx.lineTo(x, bottom);
    ctx.stroke();
  }

  return {clampX, contains, draw, isDrawn, marks, secondsPerPixel, timeAt};
})();
