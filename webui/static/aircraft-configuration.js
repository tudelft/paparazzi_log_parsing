// The Configuration tab of an aircraft: its hardware, entered by hand, and its software, from the logs. A click on a
// row shows what it was before.
// From edit-*.js: EditFrame, EditServer. From theme.js: esc(), viewState.
window.AircraftConfiguration = (() => {
  let pane = null;
  let page = null;  // {id, changed()} of the aircraft page
  let configuration = null;  // the answer of the server
  let openKey = '';  // the part or item whose history shows

  const flightCount = row => row.flights || '';
  const periodText = row => `${row.since || 'start'} – ${row.until || 'now'}`;
  const valueHtml = row => row.value ? esc(row.value) : '<span class="mute">Removed</span>';

  // ---- The tables

  const logLink = row => row.entry_id
    ? `<a href="?tab=technical-log&amp;entry=${row.entry_id}">Entry</a>` : '';

  function historyHtml(row, isHardware) {
    const canCorrect = isHardware && configuration.can_change;
    const button = canCorrect ? `<button type="button" class="sec" data-correct="${row.id}"
      title="Correct a mistake in this line">Edit</button>` : '';
    return `<tr><td title="${esc(row.value)}">${valueHtml(row)}</td><td>${esc(periodText(row))}</td>
      <td class="num">${flightCount(row)}</td><td class="row-edit">${button}</td></tr>`;
  }

  // What was fitted before the lines entered so far
  const earlierButton = isHardware => isHardware && configuration.can_change ? `<div class="row">
    <button type="button" class="sec" data-earlier>Add earlier part</button></div>` : '';

  const historyRowHtml = (history, isHardware) => `<tr class="log-details"><td colspan="5">
    <table class="aircraft-table history-table">
      <colgroup><col><col style="width:210px"><col style="width:64px"><col style="width:64px"></colgroup>
      <tbody>${history.map(row => historyHtml(row, isHardware)).join('')}</tbody></table>
    ${earlierButton(isHardware)}</td></tr>`;

  function rowHtml(name, history, isHardware) {
    const [current] = history;
    const isExpanded = openKey === name;
    const earlier = history.length > 1 ? ` <span class="mute">+${history.length - 1}</span>` : '';
    return `<tr data-item="${esc(name)}" tabindex="0" aria-expanded="${isExpanded}">
      <td title="${esc(name)}">${esc(name)}${earlier}</td>
      <td title="${esc(current.value)}">${valueHtml(current)}</td>
      <td>${esc(current.since || '')}</td><td class="num">${flightCount(current)}</td>
      <td class="log-by">${isHardware ? logLink(current) : ''}</td>
    </tr>${isExpanded ? historyRowHtml(history, isHardware) : ''}`;
  }

  function tableHtml(names, rows, emptyText) {
    const [first, value, last] = names;
    return `<table class="aircraft-table">
      <colgroup><col style="width:28%"><col><col style="width:100px"><col style="width:64px">
        <col class="log-by" style="width:110px"></colgroup>
      <thead><tr><th>${first}</th><th>${value}</th><th>Since</th><th class="num">Flights</th>
        <th class="log-by">${last}</th></tr></thead>
      <tbody>${rows.join('') || `<tr><td colspan="5" class="mute">${emptyText}</td></tr>`}</tbody></table>`;
  }

  function render() {
    if (!configuration) return;
    const {hardware, software, can_change: canChange} = configuration;
    const parts = hardware.map(item => rowHtml(item.part, item.history, true));
    const items = software.map(item => rowHtml(item.item, item.history, false));
    const button = canChange ? `<button type="button" class="primary" data-change style="margin-left:auto">
      ${hardware.length ? 'Change part' : 'Add part'}</button>` : '';
    pane.innerHTML = `<div class="bar" style="margin-bottom:8px"><h2 style="margin:0">Hardware</h2>
        <span class="mute">entered by hand</span>${button}</div>
      ${tableHtml(['Part', 'Fitted now', 'Log'], parts, 'No parts entered yet.')}
      <div class="bar" style="margin:20px 0 8px"><h2 style="margin:0">Software</h2>
        <span class="mute">from the logs</span></div>
      ${tableHtml(['Item', 'Last flown', ''], items, 'No software in the logs of this aircraft.')}`;
  }

  // ---- Dialogs

  const field = (name, label, control, isWide) => EditFrame.fieldHtml(name, label, control, isWide);
  const fieldValue = name => EditFrame.control(name)?.value.trim() || '';

  function currentOf(name) {
    const item = configuration.hardware.find(({part}) => part.toLowerCase() === name.toLowerCase());
    return item?.history[0];
  }

  // Replacing what is fitted now belongs in the technical log; entering what is or was on the aircraft does not
  function onPart(event) {
    if (event.target.name === 'note' && event.target.value) EditFrame.control('log').checked = true;
    if (!['part', 'fitted_on'].includes(event.target.name)) return;
    const current = currentOf(fieldValue('part'));
    const isReplacing = Boolean(current) && fieldValue('fitted_on') >= (current.since || '0');
    EditFrame.control('log').checked = isReplacing;
    EditFrame.control('value').placeholder = isReplacing ? `Now ${current.value || 'removed'}; empty: removed` : '';
  }

  async function save(method, url, body, errorElement) {
    const isSaved = await EditServer.send(method, url, body, errorElement);
    if (isSaved) page.changed();
    return isSaved ? 0 : 1;
  }

  function titleOf(earlierPart) {
    if (earlierPart) return 'Add earlier part';
    return configuration.hardware.length ? 'Change part' : 'Add part';
  }

  // earlierPart: the part to add an earlier value to; without it a change of today
  function openChange(earlierPart = '') {
    const names = configuration.hardware.map(({part}) => `<option value="${esc(part)}">`).join('');
    EditFrame.open({
      title: titleOf(earlierPart),
      what: earlierPart ? 'It counts until the next line in the history; flights from then show it.' : '',
      focus: earlierPart ? 'value' : 'part',
      fields: `<div class="edit-grid">
        ${field('part', 'Part', `<input name="part" list="partNames" required maxlength="60" autocomplete="off"
          value="${esc(earlierPart)}" placeholder="Motors, battery, camera…">
          <datalist id="partNames">${names}</datalist>`)}
        ${field('fitted_on', 'Fitted on (empty: from the start)', `<input type="date" name="fitted_on"
          value="${earlierPart ? '' : LogEntry.today()}">`)}
        ${field('value', 'Fitted', '<input name="value" maxlength="200">', true)}
        ${field('note', 'Note for the technical log', '<input name="note" maxlength="1000">', true)}
        <label class="check-field wide"><input type="checkbox" name="log"> Add to the technical log</label></div>`,
      attach() {
        document.getElementById('edFields').onchange = onPart;
      },
      save: errorAt => save('POST', `/api/drones/${page.id}/parts`, {
        part: fieldValue('part'),
        value: fieldValue('value'),
        fitted_on: fieldValue('fitted_on'),
        note: fieldValue('note'),
        log: EditFrame.control('log').checked,
      }, errorAt('form')),
    });
  }

  function askDelete(part, row) {
    const text = `<p style="margin:0">Take back <b>${esc(part)}: ${valueHtml(row)}</b> (${esc(periodText(row))})? Its
      entry in the technical log stays.</p>`;
    EditFrame.act('Delete line', text, 'Delete',
      async errorElement => !await save('DELETE', `/api/drone-parts/${row.id}`, null, errorElement), true);
  }

  function openCorrection(id) {
    const item = configuration.hardware.find(({history}) => history.some(row => row.id === id));
    const row = item.history.find(candidate => candidate.id === id);
    EditFrame.open({
      title: 'Edit part',
      what: 'Corrects this line; use Change part when something else was fitted.',
      fields: `<div class="edit-grid">
        ${field('part', 'Part', `<input name="part" required maxlength="60" value="${esc(item.part)}">`)}
        ${field('fitted_on', 'Date', `<input type="date" name="fitted_on" value="${esc(row.since || '')}">`)}
        ${field('value', 'Fitted', `<input name="value" maxlength="200" value="${esc(row.value)}">`, true)}</div>`,
      focus: 'value',
      remove: () => askDelete(item.part, row),
      save: errorAt => save('PUT', `/api/drone-parts/${id}`, {
        part: fieldValue('part'),
        value: fieldValue('value'),
        fitted_on: fieldValue('fitted_on'),
      }, errorAt('form')),
    });
  }

  // ---- Events

  function toggle(name) {
    openKey = openKey === name ? '' : name;
    window.viewState.save();
    render();
  }

  function onClick(event) {
    const correct = event.target.closest('[data-correct]');
    if (correct) openCorrection(Number(correct.dataset.correct));
    else if (event.target.closest('[data-earlier]')) openChange(openKey);
    else if (event.target.closest('[data-change]')) openChange();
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
  }

  const writeUrl = params => window.viewState.set(params, 'part', openKey);

  return {load, readUrl, render, setup, tab, writeUrl};
})();
