// The rows of the list as HTML: a log, or a failed upload of which no log was stored. The clicks (data-log-action, and
// a row to open it) are handled in logs-clicks.js.
// From logs-state.js: LogsState. From logs-format.js: LogsFormat. From the theme: esc, Times, copyButton,
// estimatedDateBadge.
window.LogsRows = (() => {
  const state = LogsState;
  const NOTHING = '<span class="mute">—</span>';
  // Paparazzi logs come with a .log file, which can be missing; the other types never have one
  const TYPES_WITH_LOG_FILE = ['onboard_sd', 'gcs'];

  // ---- The columns: [title, class]; administrators also see who uploaded each log and when

  const columns = () => [
    ['No.'],
    [Times.head('Date')],
    ['Log'],
    ['Aircraft'],
    ['Project'],
    ['Flights', 'num'],
    ['Flight time', 'num'],
    ...(state.isAdmin() ? [['Uploaded']] : []),
    ['Status'],
  ];

  function headHtml() {
    const cell = ([title, className]) => `<th${className ? ` class="${className}"` : ''}>${title}</th>`;
    return `<tr>${columns().map(cell).join('')}</tr>`;
  }

  // Widths: the date and the name stay readable; Log, Aircraft and Project share what is left
  const WIDTHS = {grow: {2: 3, 3: 1, 4: 1}, primary: [1, 2]};

  // ---- The cells of a log

  // In MATLAB pprz_fetch('log', n), in Python ml.fetch(log=n)
  const numberCell = ({id}) =>
    `<td class="mono" title="Log number ${id}">${id}${window.copyButton(id, `log number ${id}`)}</td>`;

  function dateCell(log) {
    const date = log.date_ok
      ? esc(Times.dateTime(log.start_utc || log.date_override || ''))
      : `<span class="badge date-unknown"
          title="This log has no usable calendar date (often GPS week 0, shown as 1980)">date unknown</span>`;
    return `<td>${date}${estimatedDateBadge(log)}</td>`;
  }

  // On a phone, instead of the column Status
  function statusDot(log) {
    const outdated = log.outdated ? 'outdated' : '';
    const status = log.status === 'done' ? outdated : log.status;
    return status ? `<span class="status-dot ${status}" title="${esc(status)}"></span>` : '';
  }

  function nameCell(log) {
    const isWithoutLogFile = !log.has_log && (!log.log_type || TYPES_WITH_LOG_FILE.includes(log.log_type));
    const noLogFile = isWithoutLogFile ? ' · no .log' : '';
    const title = `${esc(log.name)} · log ${log.id} · ${esc(log.sha256.slice(0, 12))}…${noLogFile}`;
    const size = `<span class="size">${LogsFormat.size(log.size_bytes)}${noLogFile}</span>`;
    return `<td title="${title}">${statusDot(log)}${esc(log.name)}${size}</td>`;
  }

  function aircraftCell(log) {
    const names = log.aircraft_names || '';
    return `<td title="${esc(names)}">${esc(names.replace(/,/g, ', ')) || NOTHING}</td>`;
  }

  // data-no-open: a click beside the link does not open the log either
  function projectCell(log) {
    const name = esc(log.project_name || '');
    const project = log.project_id
      ? `<a href="/projects/${log.project_id}" title="${name}">${name}</a>`
      : '<span class="mute">No project</span>';
    return `<td data-no-open>${project}</td>`;
  }

  // One flight opens its page; several open the log, which has a link per flight
  function flightsHtml(log) {
    if (!log.num_flights) return NOTHING;
    if (log.flight_rows === 1 && log.first_flight_id) {
      return `<a href="/flight/${log.first_flight_id}" title="Open the flight">1</a>`;
    }
    return `<a href="/logs#log${log.id}" data-log-action="open"
      title="Show the flights of this log">${log.num_flights}</a>`;
  }

  function uploadedCell(log) {
    if (!state.isAdmin()) return '';
    const title = [
      `Uploaded ${Times.dateTime(log.uploaded_at, {label: true})}`,
      log.uploaded_by_name && `by ${log.uploaded_by_name}`,
      log.co_uploaders && `also by ${log.co_uploaders}`,
    ];
    return `<td title="${esc(title.filter(Boolean).join(' '))}">
      <span class="mute">${esc(Times.date(log.uploaded_at))}</span> ${esc(log.uploaded_by_name || '—')}</td>`;
  }

  function statusCell(log) {
    const status = log.status === 'done' ? ''
      : `<span class="badge ${log.status}" title="${esc(log.error || '')}">${log.status}</span>`;
    const parser = `${esc(log.parser_name || 'parser')} ${esc(log.parser_version || '?')}`;
    const outdated = log.outdated
      ? `<span class="badge outdated" title="Parsed with ${parser}; re-parse to update">outdated</span>` : '';
    return `<td>${status}${outdated}</td>`;
  }

  const logHtml = log => `<tr class="log" data-log="${log.id}">
    ${numberCell(log)}
    ${dateCell(log)}
    ${nameCell(log)}
    ${aircraftCell(log)}
    ${projectCell(log)}
    <td class="num">${flightsHtml(log)}</td>
    <td class="num">${log.flight_time_s ? LogsFormat.duration(log.flight_time_s) : NOTHING}</td>
    ${uploadedCell(log)}
    ${statusCell(log)}</tr>`;

  // ---- A failed upload

  function receiptHtml(receipt) {
    const time = esc(Times.dateTime(receipt.uploaded_at, {label: true}));
    const facts = `upload receipt ${receipt.id} · ${LogsFormat.size(receipt.size_bytes)} · ${time} · no stored log`;
    return `<tr>
      <td colspan="${columns().length - 1}">${esc(receipt.name)} <span class="mute">· ${facts}</span></td>
      <td><span class="badge error">${esc(receipt.status)}</span>
        <div class="mute">${esc(receipt.error || '')}</div></td></tr>`;
  }

  const isReceipt = row => row.row_type === 'ingest';
  const html = row => isReceipt(row) ? receiptHtml(row) : logHtml(row);

  return {WIDTHS, columnCount: () => columns().length, headHtml, html, isReceipt};
})();
