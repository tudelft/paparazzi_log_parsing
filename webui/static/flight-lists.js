// The Settings and Messages tabs: the setting changes and the messages of the log, as paged tables.
// From flight-*.js: D, rel(). From other scripts: viewState, MessageLevel.
window.FlightLists = (() => {
  const NEAR_S = 30;  // messages from this long before takeoff until this long after landing are shown by default
  const pages = {changes: 0, msgs: 0};  // page shown per list; also the start of the pager's id
  let rowsPerPage = viewState.ROW_SIZES[0];

  function isWithin(time, margin) {
    return time >= D.takeoff_time_s - margin && time <= (D.landing_time_s ?? Infinity) + margin;
  }

  const isInFlight = ({time_s: time}) => isWithin(time, 0);
  const isNearFlight = ({time_s: time}) => isWithin(time, NEAR_S);

  function toFirstPage(list) {
    pages[list] = 0;
    render();
  }

  // The rows of the page shown; also draws the pager
  function rowsOfPage(rows, list) {
    const lastPage = Math.max(0, Math.ceil(rows.length / rowsPerPage) - 1);
    pages[list] = Math.min(pages[list], lastPage);
    const start = pages[list] * rowsPerPage;
    viewState.rowsPager($(list + 'Pager'), pages[list], rowsPerPage, rows.length, showPage, setRowsPerPage);
    return rows.slice(start, start + rowsPerPage);

    function showPage(page) {
      pages[list] = page;
      render();
    }
  }

  function setRowsPerPage(size) {
    rowsPerPage = size;
    pages.changes = 0;
    pages.msgs = 0;
    render();
  }

  // Rows merged from the flight's other recording (SD or GCS log) say where they come from
  function sourceHtml({log}) {
    if (!log) return '';
    return ` <span class="mute" title="Only in the ${esc(log)} of this flight">(${esc(log)})</span>`;
  }

  // ---- Setting changes

  // side: 'from' or 'to'. The name when the setting has named values (parser 1.21.0), else the number.
  function settingText(change, side) {
    return change[side + '_name'] ?? change[side + '_value'] ?? '';
  }

  // As settingText, with the number on hover
  function settingHtml(change, side) {
    const name = change[side + '_name'];
    const value = esc(change[side + '_value']);
    return name != null ? `<span title="${value}">${esc(name)}</span>` : value;
  }

  function changeRowHtml(change) {
    const inFlight = isInFlight(change);
    const newValue = change.invalid_value ? `Invalid value (${esc(change.invalid_value)})` : settingHtml(change, 'to');
    const name = `${esc(change.var || 'setting')} <span class="mute">#${change.idx}</span>`;
    return `<tr class="${inFlight ? '' : 'out'}">
      <td class="mono">${rel(change.time_s)}</td>
      <td>${name}${sourceHtml(change)}</td>
      <td class="mono">${settingHtml(change, 'from')}</td>
      <td class="mono">${newValue}</td>
      <td>${inFlight ? '<span class="tag">in flight</span>' : ''}</td></tr>`;
  }

  function renderChanges() {
    const invalid = (D.invalid_setting_reports || []).map(report => ({...report, idx: report.index}));
    const reports = [...D.setting_changes, ...invalid].sort((a, b) => a.time_s - b.time_s);
    const shown = $('allChanges').checked ? reports : reports.filter(isInFlight);
    $('settingsBadge').textContent = reports.filter(isInFlight).length;
    $('changeCount').textContent = `${shown.length} of ${reports.length} changes / invalid reports`;
    $('changes').innerHTML = rowsOfPage(shown, 'changes').map(changeRowHtml).join('')
      || '<tr><td colspan="5" class="mute">No setting changed during this flight.</td></tr>';
  }

  // ---- Messages

  function messageRowHtml(message) {
    const level = MessageLevel.of(message.text);
    const tag = level.kind === 'message' ? '' : MessageLevel.tagHtml(level);
    return `<tr class="${isInFlight(message) ? '' : 'out'} ${level.kind}">
      <td class="mono" style="white-space:nowrap">${rel(message.time_s)}</td>
      <td>${tag}${esc(level.text)}${sourceHtml(message)}</td></tr>`;
  }

  function renderMessages() {
    const kinds = MessageLevel.KINDS[$('msgLevel').value] || MessageLevel.KINDS.all;
    const near = D.info_messages.filter(isNearFlight);
    const inPeriod = $('allMsgs').checked ? D.info_messages : near;
    const shown = inPeriod.filter(message => kinds.includes(MessageLevel.of(message.text).kind));
    $('messagesBadge').textContent = near.length;
    $('msgCount').textContent = `${shown.length} of ${D.info_messages.length}`;
    $('msgs').innerHTML = rowsOfPage(shown, 'msgs').map(messageRowHtml).join('')
      || '<tr><td colspan="2" class="mute">No messages around this flight.</td></tr>';
  }

  function render() {
    renderChanges();
    renderMessages();
  }

  return {render, settingText, toFirstPage};
})();
