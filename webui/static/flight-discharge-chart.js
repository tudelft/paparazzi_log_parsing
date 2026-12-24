// The discharge curve: cell voltage against the energy used from a full pack. Black: the chemistry's curve at rest;
// orange: measured under load; gray: at rest (+ I·R); dashed: the alarm levels; shaded: the reserve. The dot is the
// time of the slider; hover shows the values, a click moves the slider there.
// A chart is one of flight-chart-list.js; `geom` is added here: what the pointer needs of the last drawing.
// From flight-*.js: D, rel(), show(), FlightBattery, TimeSlider. From battery.js: Battery.
window.DischargeChart = (() => {
  // Pixels around the plot
  const LEFT = 52;
  const RIGHT = 10;
  const TOP = 8;
  const BOTTOM = 18;
  const TICKS = 4;  // steps on each axis
  const LABEL_HEIGHT = 12;
  const CURVE_STEPS = 100;
  const LOAD_COLOR = 'rgba(227, 98, 9, .75)';
  const REST_COLOR = '#8a8f98';
  const RESERVE_COLOR = '#cf222e';
  const RESERVE_FILL = 'rgba(207, 34, 46, .08)';
  const CURSOR_COLOR = '#1f6feb';
  const TIP_DISTANCE = 12;  // from the pointer

  const lineY = y => Math.round(y) + .5;  // sharp horizontal lines

  // ---- Drawing

  // cursor: the path point to mark; paper: {width, height, scale} for an exported chart, always in light colours
  function draw(chart, cursor, paper) {
    const plot = preparePlot(chart.canvas, paper);
    if (!paper) FlightBattery.renderTiles(chart.tiles);
    plot.ctx.font = '11px system-ui';
    const points = (D.path || []).filter(point => point.battery?.wh != null);
    if (!FlightBattery.analysis() || points.length < 2) {
      drawNoCurrent(plot);
      chart.geom = null;
      return;
    }
    setScales(plot, points);
    chart.geom = {points, offset: plot.offset, maxWh: plot.maxWh, width: plot.width};
    drawGrid(plot);
    if (plot.fullWh) {
      drawReserve(plot);
      drawCurve(plot);
    }
    drawLevels(plot);
    drawMeasured(plot, points, 'cell', LOAD_COLOR, 1.2);
    drawMeasured(plot, points, 'rest', REST_COLOR, 1.5);
    if (cursor != null) drawCursor(plot, D.path[cursor]);
  }

  function preparePlot(canvas, paper) {
    const {width, height} = paper || canvas.getBoundingClientRect();
    const pageRatio = canvas.ownerDocument.defaultView?.devicePixelRatio || 1;  // of the window the chart is in
    const ratio = paper?.scale || pageRatio;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    ctx.clearRect(0, 0, width, height);
    const style = getComputedStyle(document.documentElement);
    const colorOf = (name, fallback) => !paper && style.getPropertyValue(name).trim() || fallback;
    return {
      ctx, width, height,
      right: width - RIGHT,
      bottom: height - BOTTOM,
      lineColor: colorOf('--line', '#dfe3e8'),
      muteColor: colorOf('--mute', '#6b7785'),
      textColor: colorOf('--txt', '#1d2733'),
    };
  }

  function drawNoCurrent({ctx, height, muteColor}) {
    ctx.fillStyle = muteColor;
    ctx.textBaseline = 'middle';
    ctx.fillText('This log has no battery current.', LEFT, height / 2);
  }

  // Adds the ranges of both axes and x(energy in Wh), y(cell voltage); offset: the energy already used at the start
  function setScales(plot, points) {
    const {curveWh, settings, startLeft} = FlightBattery.analysis();
    plot.fullWh = curveWh;
    plot.offset = curveWh ? (1 - startLeft) * curveWh : 0;
    plot.maxWh = curveWh || Math.max(...points.map(point => point.battery.wh)) * 1.1 || 1;
    const levels = FlightBattery.levels().map(level => level.v);
    const lowest = Math.min(
      Battery.ocvOfSoc(settings.chemistry, .05) - .4,
      ...points.map(point => point.battery.cell),
      ...levels.slice(0, 2),
    );
    const highest = Math.max(
      Battery.ocvOfSoc(settings.chemistry, 1) + .05,
      ...points.map(point => point.battery.rest),
    );
    plot.minV = Math.floor(lowest * 10) / 10;
    plot.maxV = Math.ceil(highest * 10) / 10;
    plot.x = wh => LEFT + wh / plot.maxWh * (plot.width - LEFT - RIGHT);
    plot.y = volts => TOP + (1 - (volts - plot.minV) / (plot.maxV - plot.minV)) * (plot.height - TOP - BOTTOM);
  }

  function drawGrid(plot) {
    const {ctx, minV, maxV, maxWh, height, bottom} = plot;
    ctx.strokeStyle = plot.lineColor;
    ctx.lineWidth = 1;
    ctx.fillStyle = plot.muteColor;
    ctx.textBaseline = 'middle';
    for (let k = 0; k <= TICKS; k++) {
      const y = lineY(TOP + k / TICKS * (height - TOP - BOTTOM));
      drawHorizontal(plot, y);
      const volts = maxV - (maxV - minV) * k / TICKS;
      ctx.textAlign = 'left';
      ctx.fillText(volts.toFixed(2) + (k === 0 ? ' V' : ''), 2, Math.min(Math.max(y, TOP + 4), bottom - 2));
      const wh = maxWh * k / TICKS;
      ctx.textAlign = tickAlign(k);
      ctx.fillText(wh.toFixed(0) + (k === TICKS ? ' Wh used' : ''), plot.x(wh), height - 7);
    }
  }

  function tickAlign(k) {
    if (k === 0) return 'left';
    return k === TICKS ? 'right' : 'center';
  }

  function drawHorizontal({ctx, right}, y) {
    ctx.beginPath();
    ctx.moveTo(LEFT, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }

  function drawReserve({ctx, x, fullWh, bottom}) {
    const {reserve} = FlightBattery.analysis();
    const start = x((1 - reserve) * fullWh);
    ctx.fillStyle = RESERVE_FILL;
    ctx.fillRect(start, TOP, x(fullWh) - start, bottom - TOP);
    ctx.fillStyle = RESERVE_COLOR;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`reserve ${Math.round(reserve * 100)} %`, start + 4, TOP + 2);
  }

  // The chemistry's curve at rest, from full to empty
  function drawCurve({ctx, x, y, fullWh, textColor}) {
    const {chemistry} = FlightBattery.analysis().settings;
    ctx.strokeStyle = textColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let k = 0; k <= CURVE_STEPS; k++) {
      const charge = 1 - k / CURVE_STEPS;
      const wh = (1 - Battery.energyOfSoc(chemistry, charge)) * fullWh;
      ctx.lineTo(x(wh), y(Battery.ocvOfSoc(chemistry, charge)));
    }
    ctx.stroke();
  }

  function drawLevels(plot) {
    const {ctx, minV, maxV, right, bottom} = plot;
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1;
    ctx.textBaseline = 'bottom';
    let lastLabelY = -Infinity;
    for (const {name, v: volts, color} of FlightBattery.levels()) {
      ctx.strokeStyle = ctx.fillStyle = color || plot.textColor;
      if (volts < minV || volts > maxV) {  // below the plot: only its name
        ctx.textAlign = 'right';
        ctx.fillText(name + ' ▼', right - 4, bottom - 2);
        continue;
      }
      const y = lineY(plot.y(volts));
      drawHorizontal(plot, y);
      if (y - lastLabelY < LABEL_HEIGHT) continue;
      ctx.textAlign = 'left';
      ctx.fillText(name, LEFT + 4, y - 2);
      lastLabelY = y;
    }
    ctx.restore();
  }

  // key: 'cell' (under load) or 'rest'
  function drawMeasured({ctx, x, y, offset}, points, key, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const {battery} of points) ctx.lineTo(x(offset + battery.wh), y(battery[key]));
    ctx.stroke();
  }

  function drawCursor({ctx, x, y, offset}, point) {
    if (point?.battery?.wh == null) return;
    ctx.fillStyle = CURSOR_COLOR;
    ctx.beginPath();
    ctx.arc(x(offset + point.battery.wh), y(point.battery.cell), 4.5, 0, 7);
    ctx.fill();
  }

  // ---- Pointer

  const pointerX = (canvas, event) => event.clientX - canvas.getBoundingClientRect().left;

  // The path point whose energy is nearest to the pointer
  function nearestPoint({canvas, geom}, event) {
    if (!geom) return null;
    const fraction = (pointerX(canvas, event) - LEFT) / (geom.width - LEFT - RIGHT);
    const wh = fraction * geom.maxWh - geom.offset;
    const distance = point => Math.abs(point.battery.wh - wh);
    return geom.points.reduce((best, point) => distance(point) < distance(best) ? point : best);
  }

  function tipHtml({time_s: time, battery, battery_current_a: current}) {
    const row = (label, value) => `<div>${label} <b>${value}</b></div>`;
    return `<div class="mute">${rel(time)}</div>`
      + row('Cell under load', `${battery.cell.toFixed(2)} V`)
      + row('Cell at rest', `${battery.rest.toFixed(2)} V`)
      + row('Energy used', `${battery.wh.toFixed(1)} Wh`)
      + (current != null ? row('Current', `${current.toFixed(1)} A`) : '')
      + (battery.left != null ? row('Energy left', `${Math.round(battery.left * 100)} %`) : '');
  }

  function showTip(chart, tip, event) {
    const point = nearestPoint(chart, event);
    if (!point) {
      tip.style.display = 'none';
      return;
    }
    tip.innerHTML = tipHtml(point);
    tip.style.display = 'block';
    const x = pointerX(chart.canvas, event);
    const fits = x + TIP_DISTANCE + tip.offsetWidth <= chart.canvas.getBoundingClientRect().width;
    tip.style.left = `${fits ? x + TIP_DISTANCE : x - TIP_DISTANCE - tip.offsetWidth}px`;
  }

  // tip: the element for the values under the pointer
  function bindPointer(chart, {tip}) {
    chart.canvas.addEventListener('pointermove', event => showTip(chart, tip, event));
    chart.canvas.addEventListener('pointerleave', () => { tip.style.display = 'none'; });
    chart.canvas.addEventListener('click', event => {
      const point = nearestPoint(chart, event);
      if (!point) return;
      TimeSlider.bringIntoView(point.time_s);
      show(D.path.indexOf(point));
    });
  }

  return {bindPointer, draw};
})();
