// A spectrum: how strong each frequency is in the values of messages, for the time the charts show. The server
// makes it from every logged value (logbook/spectrum.py). The amplitudes are on a logarithmic axis, so that a weak
// vibration shows beside the slow movements of the flight. Hover shows the values.
// A chart is one of flight-chart-list.js with shown: its keys; `geom` is added here: what the pointer needs of the
// last drawing.
// From flight-*.js: spanT(), Charts, MessageSeries, PlotAxes, Series.
window.SpectrumChart = (() => {
  // Pixels around the plot
  const LEFT = 58;
  const RIGHT = 14;
  const TOP = 8;
  const BOTTOM = 18;
  const {TICKS} = PlotAxes;
  const WAIT_MS = 300;  // after the last change of the zoom
  const MIN_DECADES = 2;
  const MAX_DECADES = 5;  // smaller amplitudes are below the plot
  const RPM_PER_HZ = 60;
  // {key: {wanted, shown, timer, lines, note}}; wanted and shown: the part of the flight, as in the address
  const spectra = {};

  // ---- From the server

  // The spectrum of a series, asked for when the time shown is another one; until then the last one stays
  function spectrumOf(key) {
    const series = Series.all[key];
    MessageSeries.read(key);
    if (series.state !== 'ready') return {lines: [], note: series.note};
    const spectrum = spectra[key] ??= {wanted: null, shown: null, timer: null, lines: [], note: ''};
    const wanted = spanT().map(time => time.toFixed(2)).join('&to=');
    if (spectrum.wanted !== wanted) {
      spectrum.wanted = wanted;
      spectrum.note = 'Reading every value…';
      clearTimeout(spectrum.timer);
      spectrum.timer = setTimeout(() => load(series.source, spectrum), WAIT_MS);
    }
    return spectrum;
  }

  async function load({message, fields, scale}, spectrum) {
    const {wanted} = spectrum;
    let lines = [];
    let note = '';
    try {
      const {groups} = await MessageSeries.ask(`/${message}/spectrum?fields=${fields}&from=${wanted}`);
      lines = groups.flatMap(group => linesOf(group, scale));
      if (!lines.length) note = 'Too few values in this part of the flight for a spectrum';
    } catch (error) {
      note = error.message;
    }
    if (spectrum.wanted !== wanted) return;  // the zoom has changed by now
    Object.assign(spectrum, {lines, note, shown: wanted});
    Charts.redraw();
  }

  function linesOf({id, step, elements}, scale) {
    return elements.map((values, element) => ({
      name: MessageSeries.lineName(id, element, elements.length),
      step,
      values: values.map(value => value * scale),
    })).filter(({values}) => values.length);
  }

  // Whether the spectrum for the time shown is still on its way
  const isBusy = key => MessageSeries.isBusy(key) || spectra[key]?.wanted !== spectra[key]?.shown;

  // ---- Colours: each line its own, also with the same motors or sensors in several series

  function colorsOf(keys, key) {
    const countOf = other => Series.all[other].ownLines.length;
    const first = keys.slice(0, keys.indexOf(key)).reduce((sum, other) => sum + countOf(other), 0);
    return Series.all[key].ownLines.map((_, i) => MessageSeries.colorAt(first + i));
  }

  // [{label, unit, color, step, values}] of every series
  function allLines(keys) {
    return keys.flatMap(key => {
      const {label, unit, ownLines} = Series.all[key];
      const colors = colorsOf(keys, key);
      return spectrumOf(key).lines.map(line => ({
        ...line,
        label: `${label} ${line.name}`.trim(),
        unit,
        color: colors[ownLines.findIndex(({name}) => name === line.name)],
      }));
    });
  }

  // ---- Drawing

  // paper: {width, height, scale} for an exported chart
  function draw(chart, cursor, paper) {
    const plot = PlotAxes.prepare(chart.canvas, paper);
    plot.ctx.font = '11px system-ui';
    chart.geom = null;
    const lines = allLines(chart.shown);
    const note = chart.shown.map(key => spectrumOf(key).note).find(Boolean) || '';
    const decades = decadesOf(lines);
    if (!decades) {
      PlotAxes.write(plot, note || (chart.shown.length ? 'No values' : 'Add a series of a message'));
      return;
    }
    const maxHz = Math.max(...lines.map(({step, values}) => step * (values.length - 1)));
    const perHz = (plot.width - LEFT - RIGHT) / maxHz;
    const perDecade = (plot.height - TOP - BOTTOM) / (decades.high - decades.low);
    plot.x = hz => LEFT + hz * perHz;
    plot.y = value => TOP + (decades.high - Math.log10(value)) * perDecade;
    chart.geom = {lines, maxHz, perHz};
    drawGrid(plot, decades, maxHz, unitOf(lines));
    for (const line of lines) drawLine(plot, line);
    if (note) drawNote(plot, note);
  }

  // The powers of ten below and above the amplitudes; null without any
  function decadesOf(lines) {
    let low = Infinity;
    let high = 0;
    for (const {values} of lines) {
      for (const value of values) {
        if (value > high) high = value;
        if (value > 0 && value < low) low = value;
      }
    }
    if (!high) return null;
    const top = Math.ceil(Math.log10(high));
    const bottom = Math.floor(Math.log10(low));
    return {high: top, low: Math.max(Math.min(bottom, top - MIN_DECADES), top - MAX_DECADES)};
  }

  // Of the axis: only when all have the same one
  function unitOf(lines) {
    return lines.every(({unit}) => unit === lines[0].unit) ? lines[0].unit : '';
  }

  function drawGrid({ctx, x, y, width, height, colorOf}, {low, high}, maxHz, unit) {
    const bottom = height - BOTTOM;
    ctx.strokeStyle = colorOf('--line', '#dfe3e8');
    ctx.fillStyle = colorOf('--mute', '#6b7785');
    ctx.lineWidth = 1;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.beginPath();
    for (let power = low; power <= high; power++) {
      const top = Math.round(y(10 ** power)) + .5;  // on half a pixel: a sharp line
      ctx.moveTo(LEFT, top);
      ctx.lineTo(width - RIGHT, top);
      const text = Number(`1e${power}`) + (power === high ? ` ${unit}` : '');
      ctx.fillText(text, 2, Math.min(Math.max(top, TOP + 4), bottom - 2));
    }
    ctx.stroke();
    ctx.textAlign = 'center';
    const axis = {low: 0, high: maxHz};
    PlotAxes.round(axis);
    for (let k = 0; k <= TICKS; k++) {
      const hz = axis.high * k / TICKS;
      if (hz <= maxHz) ctx.fillText(`${PlotAxes.text(hz)} Hz`, x(hz), height - 7);
    }
  }

  // Not at 0 Hz, which is the mean
  function drawLine({ctx, x, y, width, height}, {color, step, values}) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(LEFT, TOP, width - LEFT - RIGHT, height - TOP - BOTTOM);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    values.forEach((value, i) => {
      if (i && value > 0) ctx.lineTo(x(i * step), y(value));
    });
    ctx.stroke();
    ctx.restore();
  }

  function drawNote({ctx, width, colorOf}, note) {
    ctx.fillStyle = colorOf('--mute', '#6b7785');
    ctx.textAlign = 'right';
    ctx.fillText(note, width - RIGHT - 4, TOP + 8);
  }

  // ---- Pointer

  function tipHtml(hz, lines) {
    const rows = lines.map(({label, unit, color, step, values}) => {
      const value = values[Math.round(hz / step)];
      const text = value == null ? '–' : `${Number(value.toPrecision(3))} ${esc(unit)}`;
      return `<div><span class="sw" style="background:${color}"></span>${esc(label)} <b>${text}</b></div>`;
    });
    const rpm = Math.round(hz * RPM_PER_HZ).toLocaleString('en');
    return `<div class="mute">${hz.toFixed(1)} Hz · ${rpm} per minute</div>${rows.join('')}`;
  }

  // hover: the line at the pointer; tip: the element for the values there
  function bindPointer(chart, {hover, tip}) {
    const {canvas} = chart;
    const showAt = event => {
      const x = event.clientX - canvas.getBoundingClientRect().left;
      const hz = chart.geom ? (x - LEFT) / chart.geom.perHz : -1;
      const isInside = hz >= 0 && hz <= chart.geom?.maxHz;
      hover.style.display = isInside ? 'block' : 'none';
      hover.style.left = x + 'px';
      PlotAxes.showTip(canvas, tip, event, isInside && tipHtml(hz, chart.geom.lines));
    };
    canvas.addEventListener('pointermove', showAt);
    canvas.addEventListener('pointerleave', () => { hover.style.display = tip.style.display = 'none'; });
  }

  return {bindPointer, colorsOf, draw, isBusy};
})();
