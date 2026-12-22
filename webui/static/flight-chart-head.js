// The line above a chart: its series (× takes one off), the choices to add one, and the buttons of the chart.
// flight-chart-list.js handles the clicks: data-drop, data-rename, data-axis, data-save-plot, data-save-image,
// data-remove-chart, data-move-chart. The last two are not shown when there is one chart (flight.html).
// From flight-*.js: FlightBattery, MessageSeries, SavedPlots, Series, SpectrumChart.
window.ChartHead = (() => {
  const ANY_MESSAGE = 'any-message';  // the choice that opens MessageDialog

  const MOVE_HANDLE = '<button type="button" class="chart-move" data-move-chart aria-label="Move this chart: ↑ or ↓" '
    + 'title="Drag to change the order">⠿</button>';

  const REMOVE_BUTTON = '<button type="button" class="chart-close" data-remove-chart aria-label="Remove this chart" '
    + 'title="Remove this chart">×</button>';

  const SAVE_BUTTON = '<button type="button" class="rm" data-save-plot '
    + 'title="Keep this chart for the flights of the project or aircraft">Save plot…</button>';

  const IMAGE_BUTTON = '<button type="button" class="rm" data-save-image '
    + 'title="Save this chart as an image (PNG)">Save image</button>';

  // The keys that can be drawn. An X/Y chart needs both, and different ones; a spectrum is only of messages.
  function shownKeys({kind, keys}) {
    const shown = keys.filter(Series.isAvailable);
    if (kind === Series.SPECTRUM) return shown.filter(MessageSeries.isKey);
    if (kind !== Series.XY) return shown;
    return shown.length === 2 && shown[0] !== shown[1] ? shown : [];
  }

  // For a saved plot, an image and its file: the title, else after the series
  function nameOf(chart) {
    if (chart.title) return chart.title;
    if (chart.kind === Series.DISCHARGE) return 'Battery discharge curve';
    const labels = shownKeys(chart).map(key => Series.all[key].label);
    if (chart.kind === Series.XY) return `${labels[1]} against ${labels[0]}`;
    return (chart.kind === Series.SPECTRUM ? 'Spectrum of ' : '') + labels.join(', ');
  }

  // ---- Parts

  const titleHtml = title => title ? `<span class="chart-title">${esc(title)}</span>` : '';
  const noteHtml = note => note ? ` <span class="mute">${esc(note)}</span>` : '';

  // Its name; a click makes it a field to change it (askName)
  function nameButtonHtml(key, text) {
    const title = `${Series.fullLabel(key)} · click to give it another name; links, saved plots and sets keep it`;
    return `<button type="button" class="chip-name" data-rename="${key}" title="${esc(title)}">${esc(text)}</button>`;
  }

  // A field in place of the name; answer(name) once, with null when it stays as it is
  function askName(button, answer) {
    const key = button.dataset.rename;
    const field = document.createElement('input');
    const before = Series.all[key].label;
    Object.assign(field, {className: 'chip-input', value: before, maxLength: Series.MAX_NAME});
    field.setAttribute('aria-label', `Name of ${Series.fullLabel(key)}`);
    field.placeholder = Series.fullLabel(key);
    let isDone = false;
    const finish = name => {
      if (isDone) return;
      isDone = true;
      field.remove();
      answer(name === before ? null : name);
    };
    field.onblur = () => finish(field.value);
    field.onkeydown = event => {
      if (!['Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();  // Escape also closes the full screen
      finish(event.key === 'Enter' ? field.value : null);
    };
    button.replaceWith(field);
    field.focus();
    field.select();
  }

  function chipHtml(key, colors) {
    const {label, note} = Series.all[key];
    const swatches = colors.map(color => `<span class="sw" style="--c:${color}"></span>`).join('');
    return `<span class="chip-series">${swatches}${nameButtonHtml(key, label)}${noteHtml(note)}`
      + `<button type="button" data-drop="${key}" aria-label="Remove ${esc(label)}">×</button></span>`;
  }

  function timeColors(key) {
    const {color, ownLines} = Series.all[key];
    return ownLines?.length ? ownLines.map(line => line.color) : [color];
  }

  const optionHtml = (key, chosen) =>
    `<option value="${key}"${key === chosen ? ' selected' : ''}>${esc(Series.all[key].label)}</option>`;

  // The series in their groups; isOffered(key) says which ones
  function choicesHtml(isOffered, chosen) {
    const groups = Series.groups
      .map(([name, keys]) => [name, keys.filter(isOffered)])
      .filter(([, keys]) => keys.length);
    const anyMessage = MessageSeries.isOffered() ? `<option value="${ANY_MESSAGE}">Any message…</option>` : '';
    return anyMessage + groups.map(([name, keys]) =>
      `<optgroup label="${name}">${keys.map(key => optionHtml(key, chosen)).join('')}</optgroup>`).join('');
  }

  // "+ Add" with the series that are not in the chart yet
  function addSeriesHtml(isOffered) {
    const choices = choicesHtml(isOffered);
    if (!choices) return '';
    return '<select class="add-series" aria-label="Add a series to this chart"><option value="">+ Add</option>'
      + choices + '</select>';
  }

  // The choice of X (0) or Y (1); a field of any message is not in the groups
  function axisHtml(key, axis) {
    const name = 'XY'[axis];
    const isInGroup = Series.groups.some(([, keys]) => keys.includes(key));
    return `<label class="chart-axis">${name} <select data-axis="${axis}" aria-label="${name} of this chart">`
      + '<option value="">Choose…</option>'
      + (key && !isInGroup ? optionHtml(key, key) : '')
      + `${choicesHtml(Series.isAvailable, key)}</select></label>${key ? nameButtonHtml(key, '✎') : ''}${noteHtml(Series.all[key]?.note)}`;
  }

  function buttonsHtml(chart) {
    const hasSeries = shownKeys(chart).length > 0;
    const isCurve = chart.kind === Series.DISCHARGE;
    return '<span class="chart-buttons">'
      + (hasSeries && SavedPlots.canSave() ? SAVE_BUTTON : '')
      + (hasSeries || isCurve ? IMAGE_BUTTON : '')
      + REMOVE_BUTTON
      + '</span>';
  }

  // ---- By kind

  function seriesHtml(chart) {
    const {kind, keys, title} = chart;
    if (kind === Series.DISCHARGE) return titleHtml('Discharge curve') + FlightBattery.buttonHtml();
    if (kind === Series.XY) return titleHtml(title) + keys.map(axisHtml).join('');
    const shown = shownKeys(chart);
    const isNew = key => Series.isAvailable(key) && !shown.includes(key);
    if (kind === Series.SPECTRUM) {
      return titleHtml(title || 'Spectrum')
        + shown.map(key => chipHtml(key, SpectrumChart.colorsOf(shown, key))).join('')
        + addSeriesHtml(key => isNew(key) && MessageSeries.isKey(key));
    }
    return titleHtml(title)
      + shown.map(key => chipHtml(key, timeColors(key))).join('')
      + addSeriesHtml(isNew)
      + (shown.length ? '' : '<span class="mute">Add a series to show it here</span>')
      + (Series.usesBatterySettings(shown) ? FlightBattery.buttonHtml() : '');
  }

  const html = chart => MOVE_HANDLE + seriesHtml(chart) + buttonsHtml(chart);

  return {ANY_MESSAGE, askName, html, nameOf, shownKeys};
})();
