// The rows of logs without flights. The number is the log number, as on the Logs page and in ml.fetch(log=n), marked
// as a log; the name links to its details on the Logs page. With Group by day there is one row per aircraft and day.
// From logbook-state.js: LogbookState. From logbook-format.js: LogbookFormat. From logbook-columns.js:
// LogbookColumns. From logbook-cells.js: LogbookCells. From logbook-rows.js: LogbookRows. From the theme: esc,
// copyButton.
window.LogbookLogRows = (() => {
  const state = LogbookState;
  const {clock, date, dateTime, duration} = LogbookFormat;
  const {NO_TIME, arrow, detailRowHtml, rowHtml, timeHtml, timesOf} = LogbookRows;

  const typeLabel = log => LogbookFormat.logType(log.log_type) || 'Log';
  const dayOf = log => esc(date(log.start_utc) || log.date_override || '');

  const projectHtml = log => log.project_id == null
    ? '' : LogbookCells.link('projects', log.project_id, log.project_name || '');

  const noFlightBadge = tip => `<span class="badge no-flight" title="${tip}">no flight</span>`;

  // ---- An open log: what it is, why it has no flight, and what to do with it

  function sizeText(bytes) {
    if (bytes == null) return '';
    return bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + ' MB' : Math.ceil(bytes / 1e3) + ' kB';
  }

  function recordedHtml(log) {
    const muted = log.duration_s ? ` <span class="mute">· ${duration(log.duration_s)}</span>` : '';
    if (!log.date_ok) return 'No usable calendar date' + muted;
    const end = log.end_utc ? ' – ' + esc(clock(log.end_utc)) : '';
    return esc(dateTime(log.start_utc) || log.date_override || '') + end + muted;
  }

  function factsHtml(log) {
    const size = sizeText(log.size_bytes);
    const uploader = log.uploaded_by_name ? ' by ' + esc(log.uploaded_by_name) : '';
    const facts = [
      ['File', esc(log.name) + (size && ` <span class="mute">· ${size}</span>`)],
      ['Type', esc(typeLabel(log))],
      ['Recorded', recordedHtml(log)],
      ['Aircraft', esc(log.aircraft_names || '')],
      ['Project', projectHtml(log) || '<span class="mute">None</span>'],
      ['Uploaded', esc(date(log.uploaded_at)) + uploader],
    ];
    return facts.filter(([, html]) => html)
      .map(([label, html]) => `<span class="mute">${label}</span><span>${html}</span>`).join('');
  }

  const reparseHtml = log => `<button type="button" class="sec" data-reparse-log="${log.id}"
    title="Parse this log again with the current parser">Re-parse</button>`;

  function detailHtml(log) {
    const canSetDate = !log.date_ok && log.can_edit_date;
    const oldParser = '<strong>It was parsed with an older parser:</strong> re-parsing may find flights.';
    return `<div class="nolog-detail">
      <p style="margin:0 0 8px">The parser found no flight in this log (no takeoff). It may be a ground test, a bench
        run or a log that stopped before takeoff. ${log.outdated ? oldParser : ''}</p>
      <div class="kv-grid">${factsHtml(log)}</div>
      <div class="actions" style="margin-top:10px"><a class="btn" href="/logs#log${log.id}">Open in Logs</a>
        <a class="btn sec" href="/api/logs/${log.id}/download" title="Download the log (all its files)">Download</a>
        ${canSetDate
          ? `<button type="button" class="sec" data-set-date="${esc(log.record_key)}">Set date…</button>` : ''}
        ${log.can_reparse ? reparseHtml(log) : ''}</div>
    </div>`;
  }

  // ---- Rows

  function numberCell(log) {
    const tip = `Log number ${log.id} (a log without flights, not a flight number)`;
    return {
      className: 'num mono',
      html: `<span class="log-num" title="${tip}"><small>log</small>${log.id}</span>`
        + copyButton(log.id, `log number ${log.id}`),
    };
  }

  function logHtml(log, isInDay = false) {
    const isOpen = state.openEntries.has(log.record_key);
    const row = rowHtml({
      classes: ['flight', 'nolog', isInDay && 'sub', isOpen && 'open'],
      name: 'data-id',
      id: log.record_key,
      keys: [log.record_key],
      arrow: arrow(isOpen),
      contents: {
        'No.': numberCell(log),
        'Date (UTC)': log.date_ok ? dayOf(log) : LogbookCells.dateUnknown(log),
        'Takeoff': esc(clock(log.start_utc)),
        'Landing': esc(clock(log.end_utc)) || NO_TIME,
        'Flights': 0,
        'Duration': duration(log.duration_s),
        'Source': esc(typeLabel(log)) + noFlightBadge('This log was parsed but produced no flight'),
        'Aircraft': esc(log.aircraft_names || ''),
        'Project': projectHtml(log),
        'Comment': `<a href="/logs#log${log.id}" title="Log details: ${esc(log.name)}">${esc(log.name)}</a>`,
      },
    });
    return row + (isOpen ? detailRowHtml(detailHtml(log)) : '');
  }

  // "3×", with a button that copies the log numbers
  function dayNumberCell(logs) {
    const numbers = logs.map(log => log.id).join(' ');
    const tip = `${logs.length} logs without flights in this row: ${numbers}`;
    return {
      className: 'num',
      html: `<span class="grp-count" title="${esc(tip)}">${logs.length}×</span>`
        + copyButton(numbers, `the ${logs.length} log numbers of this row`),
    };
  }

  function projectsHtml(logs) {
    const byId = new Map();
    for (const log of logs) {
      if (log.project_id && !byId.has(log.project_id)) byId.set(log.project_id, log);
    }
    return [...byId.values()].map(projectHtml).join(', ');
  }

  function dayHtml(day) {
    const {logs} = day;
    if (logs.length === 1) return logHtml(logs[0]);
    const isOpen = state.openDays.has(day.id);
    const [first] = logs;
    const last = logs[logs.length - 1];
    const times = 'Logs: ' + timesOf(logs, 'start_utc', 'end_utc');
    const types = state.unique(logs.map(typeLabel)).join(' + ');
    const names = logs.map(log => log.name).join(', ');
    const row = rowHtml({
      classes: ['group', 'nolog-group'],
      name: 'data-gid',
      id: day.id,
      keys: logs.map(log => log.record_key),
      arrow: arrow(isOpen),
      contents: {
        'No.': dayNumberCell(logs),
        'Date (UTC)': dayOf(first),
        'Takeoff': timeHtml(esc(clock(first.start_utc)), times),
        'Landing': timeHtml(esc(clock(last.end_utc)) || NO_TIME, times),
        'Flights': 0,
        'Duration': duration(logs.reduce((total, log) => total + (log.duration_s || 0), 0)),
        'Source': esc(types) + noFlightBadge('These logs were parsed but produced no flight'),
        'Aircraft': esc(first.aircraft_names || ''),
        'Project': projectsHtml(logs),
        'Comment': `<span title="${esc(names)}">${logs.length} logs</span>`,
      },
    });
    return row + (isOpen ? logs.map(log => logHtml(log, true)).join('') : '');
  }

  return {dayHtml};
})();
