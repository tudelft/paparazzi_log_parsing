// The Configuration tab of an aircraft: its hardware, entered by hand, and its software, from the logs. A click on a
// row shows what it was before; the parts are put in another order by their handle.
// From aircraft-named-configurations.js: NamedConfigurations.
// From aircraft-software.js: AircraftSoftware. From aircraft-part-dialogs.js: PartDialogs.
// From aircraft-part-value.js: PartValue.
// From detail-format.js: DetailFormat. From training-drag.js: TrainingDrag.
// From theme.js: esc(), Times, viewState.
window.AircraftConfiguration = (() => {
  const historyHeadHtml = (value, periods) => `
    <colgroup><col><col style="width:290px"><col style="width:64px"><col style="width:76px"><col style="width:64px">
    </colgroup><thead><tr><th>${value}</th><th>${periods}</th><th class="num">Flights</th><th class="num">Time</th>
      <th></th></tr></thead>`;
  let pane = null;
  let page = null;  // {id, flights(), changed()} of the aircraft page
  let configuration = null;  // the answer of the server
  let openKey = '';  // the part or item whose history shows

  let orderSaved = Promise.resolve();  // the last change of the order, so that the next one waits for it

  const HOUR_S = 3600;

  const flightCount = row => row.flights || '';

  function timeText({duration_s: seconds}) {
    if (!seconds) return '';
    return seconds >= HOUR_S ? DetailFormat.hours(seconds) : DetailFormat.duration(seconds);
  }

  const {periodText, valueHtml} = PartDialogs;

  // ---- The tables

  const logLink = row => row.entry_id
    ? `<a href="?tab=technical-log&amp;entry=${row.entry_id}">Entry</a>` : '';

  function historyHtml(row) {
    const button = configuration.can_change ? `<button type="button" class="sec" data-correct="${row.id}"
      title="Correct a mistake in this line">Edit</button>` : '';
    return `<tr><td title="${esc(PartValue.text(row))}">${valueHtml(row)}</td><td>${esc(periodText(row))}</td>
      <td class="num">${flightCount(row)}</td><td class="num">${timeText(row)}</td>
      <td class="row-edit">${button}</td></tr>`;
  }

  const totalHtml = total => `<tr><td title="${esc(PartValue.text(total))}">${esc(PartValue.text(total))}</td>
    <td>${total.periods || 'By configuration'}</td>
    <td class="num">${flightCount(total)}</td><td class="num">${timeText(total)}</td><td></td></tr>`;

  // The flights of each value over all its periods and named configurations, when it has more than one of those
  function totalsHtml({history, by_configuration: configured = []}) {
    const totals = new Map();
    for (const row of history.filter(({value}) => value)) {
      const key = PartValue.text(row).toLowerCase();
      const total = totals.get(key) || {value: row.value, amount: row.amount, periods: 0, flights: 0, duration_s: 0};
      total.periods += 1;
      total.flights += row.flights;
      total.duration_s += row.duration_s;
      totals.set(key, total);
    }
    for (const row of configured) {
      const key = PartValue.text(row).toLowerCase();
      const total = totals.get(key) || {value: row.value, amount: row.amount, periods: 0, flights: 0, duration_s: 0};
      total.flights += row.flights;
      total.duration_s += row.duration_s;
      totals.set(key, total);
    }
    const rows = [...totals.values()].sort((a, b) => b.flights - a.flights);
    if (!configured.length && !rows.some(({periods}) => periods > 1)) return '';
    return `<table class="aircraft-table history-table part-totals">${historyHeadHtml('Total', 'Periods')}
      <tbody>${rows.map(totalHtml).join('')}</tbody></table>`;
  }

  // What was fitted before the lines entered so far
  const historyButtons = isHardware => isHardware && configuration.can_change ? `<div class="row">
    <button type="button" class="sec" data-earlier>Add earlier part</button>
    <button type="button" class="sec" data-rename>Rename part</button></div>` : '';

  const historyTableHtml = (item, isHardware) => `<table class="aircraft-table history-table">
    ${historyHeadHtml('History', 'Period')}
    <tbody>${isHardware ? item.history.map(historyHtml).join('') : AircraftSoftware.historyHtml(item, timeText)}
    </tbody></table>`;

  const historyRowHtml = (item, isHardware) => `<tr class="log-details"><td colspan="5">
    ${item.history.length ? historyTableHtml(item, isHardware) : ''}
    ${totalsHtml(item)}${historyButtons(isHardware)}</td></tr>`;

  // A part that only named configurations have
  function configuredPart({by_configuration: configured}) {
    const sum = key => configured.reduce((total, row) => total + row[key], 0);
    return {value: 'By configuration', since: null, flights: sum('flights'), duration_s: sum('duration_s')};
  }

  const canOrder = () => configuration.can_change && configuration.hardware.length > 1;

  const handleHtml = name => `<button type="button" class="drag-handle"
    aria-label="Move ${esc(name)}: drag, or use the arrow keys" title="Drag, or use ↑ and ↓">⋮⋮</button>`;

  // index: its place in the list. Each has its own tbody, so that its history moves along with it
  function rowHtml(name, item, isHardware, index) {
    const {history} = item;
    const current = history[0] || configuredPart(item);
    const isExpanded = openKey === name;
    const earlier = history.length > 1 ? ` <span class="mute">+${history.length - 1}</span>` : '';
    const handle = isHardware && canOrder() ? handleHtml(name) : '';
    return `<tbody data-id="${index}"><tr data-item="${esc(name)}" tabindex="0" aria-expanded="${isExpanded}">
      <td title="${esc(name)}">${handle}${esc(name)}${earlier}</td>
      <td title="${esc(PartValue.text(current))}">${isHardware ? valueHtml(current)
        : AircraftSoftware.valueHtml(item, current)}</td>
      <td title="${esc(Times.dateTime(current.since))}">${esc(Times.date(current.since))}</td>
      <td class="num">${flightCount(current)}</td>
      <td class="log-by">${isHardware ? logLink(current) : ''}</td>
    </tr>${isExpanded ? historyRowHtml(item, isHardware) : ''}</tbody>`;
  }

  function tableHtml(id, names, rows, emptyText) {
    const [first, value, last] = names;
    return `<table class="aircraft-table" id="${id}">
      <colgroup><col style="width:28%"><col><col style="width:100px"><col style="width:64px">
        <col class="log-by" style="width:110px"></colgroup>
      <thead><tr><th>${first}</th><th>${value}</th><th>Since</th><th class="num">Flights</th>
        <th class="log-by">${last}</th></tr></thead>
      ${rows.join('') || `<tbody><tr><td colspan="5" class="mute">${emptyText}</td></tr></tbody>`}</table>`;
  }

  function render() {
    if (!configuration) return;
    const {hardware, software, can_change: canChange} = configuration;
    const parts = hardware.map((item, index) => rowHtml(item.part, item, true, index));
    const items = software.map((item, index) => rowHtml(item.item, item, false, index));
    const button = canChange ? `<button type="button" class="primary" data-change style="margin-left:auto">
      ${hardware.length ? 'Change part' : 'Add part'}</button>` : '';
    const named = NamedConfigurations.html(configuration, timeText);
    const top = named ? '20px' : 0;
    pane.innerHTML = `${named}<div class="bar" style="margin:${top} 0 8px"><h2 style="margin:0">Hardware</h2>
        <span class="mute">entered by hand</span>
        <span class="dialog-error" id="partOrderError" role="alert"></span>${button}</div>
      ${tableHtml('partsTable', ['Part', 'Fitted now', 'Log'], parts, 'No parts entered yet.')}
      <div class="bar" style="margin:20px 0 8px"><h2 style="margin:0">Software</h2>
        <span class="mute">from the logs</span></div>
      ${tableHtml('softwareTable', ['Item', 'Last flown', ''], items, 'No software in the logs of this aircraft.')}`;
    if (canOrder()) bindOrder();
  }

  // ---- The order: dragged by the handle, or moved with ↑ and ↓ when that has the focus

  function bindOrder() {
    TrainingDrag.bindSaved(document.getElementById('partsTable'), {
      itemSelector: 'tbody[data-id]',
      handleSelector: '.drag-handle',
      save: saveOrder,
    });
  }

  // Shows at once; when it could not be saved, the order of the server comes back with the reason
  function saveOrder(places) {
    const focused = document.activeElement.closest('.drag-handle')?.closest('tbody').querySelector('[data-item]');
    const name = focused?.dataset.item;
    configuration.hardware = places.map(place => configuration.hardware[place]);
    const parts = configuration.hardware.map(({part}) => part);
    render();
    if (name) pane.querySelector(`#partsTable [data-item="${CSS.escape(name)}"] .drag-handle`).focus();
    orderSaved = orderSaved.then(() => sendOrder(parts));
  }

  async function sendOrder(parts) {
    const failure = document.createElement('span');
    if (await EditServer.send('PUT', `/api/drones/${page.id}/part-order`, {parts}, failure)) return;
    await load().catch(() => {});  // offline: what shows stays, with the reason
    document.getElementById('partOrderError').textContent = `Order not saved: ${failure.textContent}`;
  }

  // ---- Events

  const dialogs = () => PartDialogs.of(page, configuration.hardware);

  // Keeps its history open
  function renamed(name) {
    openKey = name;
    window.viewState.save();
  }

  function toggle(name) {
    openKey = openKey === name ? '' : name;
    AircraftSoftware.close();
    window.viewState.save();
    render();
  }

  function onClick(event) {
    if (event.target.closest('.drag-handle')) return;
    if (NamedConfigurations.onClick(event, page, configuration)) return;
    if (AircraftSoftware.onClick(event, render, page.flights())) return;
    const correct = event.target.closest('[data-correct]');
    if (correct) dialogs().openCorrection(Number(correct.dataset.correct));
    else if (event.target.closest('[data-earlier]')) dialogs().openChange(openKey);
    else if (event.target.closest('[data-rename]')) dialogs().openRename(openKey, renamed);
    else if (event.target.closest('[data-change]')) dialogs().openChange();
    else if (!event.target.closest('a') && event.target.closest('[data-item]')) {
      toggle(event.target.closest('[data-item]').dataset.item);
    }
  }

  function onKey(event) {
    if (event.key !== 'Enter' || !event.target.matches('[data-item]')) return;
    const {item} = event.target.dataset;
    toggle(item);
    pane.querySelector(`[data-item="${CSS.escape(item)}"]`)?.focus();
  }

  function setup(element, aircraftPage) {
    pane = element;
    page = aircraftPage;
    pane.onclick = onClick;
    pane.onkeydown = onKey;
  }

  // ---- For the page

  async function load() {
    configuration = await EditServer.read(`/api/drones/${page.id}/configuration`);
    render();
  }

  function tab() {
    if (!configuration) return null;
    const {hardware, software, can_change: canChange} = configuration;
    return hardware.length || software.length || canChange ? ['Configuration'] : null;
  }

  function readUrl(params) {
    openKey = params.get('part') || '';
    AircraftSoftware.readUrl(params);
  }

  function writeUrl(params) {
    window.viewState.set(params, 'part', openKey);
    AircraftSoftware.writeUrl(params);
  }

  return {load, readUrl, render, setup, tab, writeUrl};
})();
