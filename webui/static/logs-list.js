function logsQuery() {
  const p = new URLSearchParams();
  p.set('limit', String(LOG_PAGE));
  p.set('offset', String(logOffset));
  p.set('status', $('logStatus').value);
  if ($('logSearch').value.trim()) p.set('q', $('logSearch').value.trim());
  if (onlyLog) p.set('log', String(onlyLog));
  return '?' + p.toString();
}
// Columns of the log list; admins also see who uploaded each log and when.
// columns sized by fitColumns (theme.js): Log (and the date) kept readable, Log, Aircraft and Project share the rest
const logColumns = () => [['No.'], [Times.head('Date')], ['Log'], ['Aircraft'], ['Project'],
  ['Flights', 'num'], ['Flight time', 'num'], ...(me?.is_admin ? [['Uploaded']] : []), ['Status']];
// The list is refreshed by polling (uploads and parsing change it): every 3 s while logs are being parsed, otherwise
// every 30 s. A refresh that finds the same rows leaves the table alone, and an opened log keeps its details while they
// reload, so the page does not flicker.
let refreshBusy = false, refreshWanted = false, working = false, lastRows = '';
const detailHtml = new Map();
async function refresh() {
  if (refreshBusy) { refreshWanted = true; return; }
  refreshBusy = true;
  try {
  const query = logsQuery();
  const [st, response] = await Promise.all([fetch('/api/status').then(r => r.json()), fetch('/api/logs' + query)]);
  const body = await response.json();
  if (query !== logsQuery()) { refreshWanted = true; return; }
  if (!response.ok) {
    $('pageInfo').textContent = body.error || 'Could not load logs';
    $('logs').innerHTML = '';
    return;
  }
  paintStatus(st);
  const logs = Array.isArray(body) ? body : (body.logs || []);
  logTotal = Array.isArray(body) ? logs.length : (body.total || 0);
  const lastOffset = Math.max(0, Math.ceil(logTotal / LOG_PAGE) - 1) * LOG_PAGE;
  if (logOffset > lastOffset) {
    logOffset = lastOffset;
    refreshWanted = true;
    return;
  }
  $('pageInfo').textContent = logTotal ? '' : 'No matching results.';
  $('logCount').textContent = logTotal.toLocaleString();
  const cols = logColumns();
  $('logHead').innerHTML = '<tr>' + cols.map(c => `<th${c[1] ? ` class="${c[1]}"` : ''}>${c[0]}</th>`).join('') + '</tr>';
  if (onlyLog) $('pageInfo').innerHTML = `Showing log ${onlyLog} only · <a href="/logs" onclick="event.preventDefault(); showAllLogs()">Show all logs</a>`;
  window.viewState.rowsPager($('uploadPages'), Math.floor(logOffset / LOG_PAGE), LOG_PAGE, logTotal,
    n => { logOffset = n * LOG_PAGE; window.viewState.save(true); refresh(); },
    s => { LOG_PAGE = s; logOffset = 0; window.viewState.save(true); refresh(); });
  const tb = $('logs');
  const details = [];
  const rowsKey = JSON.stringify([logs, [...expanded], me?.is_admin, cols.length]);
  if (rowsKey === lastRows && !document.querySelector('#logs .menu-pop:not([hidden])')) {
    // same rows: only the opened logs' details are re-read (and redrawn when they changed)
    await Promise.all(logs.filter(l => expanded.has(l.id)).map(l => loadDetail(l.id)));
    window.viewState.ready();
    return;
  }
  if (rowsKey === lastRows) return;  // a menu of an opened log is open: leave everything as it is
  lastRows = rowsKey;
  tb.innerHTML = '';
  for (const l of logs) {
    const tr = document.createElement('tr');
    if (l.row_type === 'ingest') {
      tr.innerHTML = `<td colspan="${cols.length - 1}">${esc(l.name)} <span class="mute">· upload receipt ${l.id} · ${fmtSize(l.size_bytes)} · ${esc(Times.dateTime(l.uploaded_at, {label: true}))} · no stored log</span></td>
        <td><span class="badge error">${esc(l.status)}</span><div class="mute">${esc(l.error || '')}</div></td>`;
      tb.appendChild(tr);
      continue;
    }
    tr.className = 'log';
    const projectCell = l.project_id ? `<a href="/projects/${l.project_id}" onclick="event.stopPropagation()" title="${esc(l.project_name || '')}">${esc(l.project_name || '')}</a>` : '<span class="mute">No project</span>';
    const dateLabel = l.date_ok
      ? esc(Times.dateTime(l.start_utc || l.date_override || ''))
      : '<span class="badge date-unknown" title="This log has no usable calendar date (often GPS week 0, shown as 1980)">date unknown</span>';
    // one flight opens its flight page; several open the log with a link per flight
    const flights = !l.num_flights ? '<span class="mute">—</span>'
      : l.flight_rows === 1 && l.first_flight_id ? `<a href="/flight/${l.first_flight_id}" onclick="event.stopPropagation()" title="Open the flight">1</a>`
      : `<a href="/logs#log${l.id}" onclick="event.preventDefault(); event.stopPropagation(); expanded.add(${l.id}); refresh()" title="Show the flights of this log">${l.num_flights}</a>`;
    const status = l.status === 'done' ? '' : `<span class="badge ${l.status}" title="${esc(l.error || '')}">${l.status}</span>`;
    const outdated = l.outdated ? `<span class="badge outdated" title="Parsed with ${esc(l.parser_name || 'parser')} ${esc(l.parser_version || '?')}; re-parse to update">outdated</span>` : '';
    const dotState = l.status !== 'done' ? l.status : l.outdated ? 'outdated' : '';  // on a phone, instead of Status
    const dot = dotState ? `<span class="status-dot ${dotState}" title="${esc(dotState)}"></span>` : '';
    const noLog = !l.has_log && (!l.log_type || l.log_type === 'onboard_sd' || l.log_type === 'gcs') ? ' · no .log' : '';
    const uploaded = me?.is_admin ? `<td title="${esc([`Uploaded ${Times.dateTime(l.uploaded_at, {label: true})}`, l.uploaded_by_name ? `by ${l.uploaded_by_name}` : '', l.co_uploaders ? `also by ${l.co_uploaders}` : ''].filter(Boolean).join(' '))}"><span class="mute">${esc(Times.date(l.uploaded_at))}</span> ${esc(l.uploaded_by_name || '—')}</td>` : '';
    // the log number: pprz_fetch('log', n) in MATLAB, ml.fetch(log=n) in Python
    tr.innerHTML = `<td class="mono" title="Log number ${l.id}">${l.id}${window.copyButton(l.id, `log number ${l.id}`)}</td>
      <td>${dateLabel}${estimatedDateBadge(l)}</td>
      <td title="${esc(l.name)} · log ${l.id} · ${esc(l.sha256.slice(0, 12))}…${noLog}">${dot}${esc(l.name)}<span class="size">${fmtSize(l.size_bytes)}${noLog}</span></td>
      <td title="${esc(l.aircraft_names || '')}">${esc((l.aircraft_names || '').replace(/,/g, ', ')) || '<span class="mute">—</span>'}</td>
      <td onclick="event.stopPropagation()">${projectCell}</td>
      <td class="num">${flights}</td><td class="num">${l.flight_time_s ? fmtDur(l.flight_time_s) : '<span class="mute">—</span>'}</td>
      ${uploaded}<td>${status}${outdated}</td>`;
    tr.onclick = e => { if (!e.target.closest('a, button, select, input')) toggle(l.id); };  // ⧉ copies, it does not open
    tb.appendChild(tr);
    if (expanded.has(l.id)) {
      const d = document.createElement('tr');
      d.innerHTML = `<td colspan="${cols.length}" class="detail" id="d${l.id}">${detailHtml.get(l.id) || 'loading…'}</td>`;
      tb.appendChild(d);
      details.push(loadDetail(l.id));
    }
  }
  window.fitColumns(tb.closest('table'), {grow: {2: 3, 3: 1, 4: 1}, primary: [1, 2]});
  await Promise.all(details);
  if (query !== logsQuery()) { refreshWanted = true; return; }
  window.viewState.ready();
  } finally {
    refreshBusy = false;
    if (refreshWanted) { refreshWanted = false; refresh(); }
  }
}

function toggle(id) { expanded.has(id) ? expanded.delete(id) : expanded.add(id); refresh(); }
