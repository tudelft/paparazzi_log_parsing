// The rows of logs without flights.
// A log without flights: its log number (as on the Logs page and in ml.fetch(log=n), marked as a log), date (or the
// date chip), start and end, duration, type with a "no flight" chip, aircraft and project; the log name links to its
// details on the Logs page.
const logNumber = id => `<span class="log-num" title="Log number ${id} (a log without flights, not a flight number)"><small>log</small>${id}</span>`;
function logRow(l, cls = '') {
  const ids = [l.record_key];
  const date = l.date_ok ? esc(fmtDate(l.start_utc) || l.date_override || '') : l.can_edit_date
    ? `<button type="button" class="badge date-unknown" data-set-date="${esc(l.record_key)}" title="Click to set the date (this log has no usable calendar date, often GPS week 0, shown as 1980)">date unknown</button>`
    : '<span class="badge date-unknown" title="This log has no usable calendar date (often GPS week 0, shown as 1980)">date unknown</span>';
  const open = open_.has(l.record_key);
  return `<tr class="flight nolog ${cls}${open ? ' open' : ''}${ticked(ids) ? ' ticked' : ''}" data-id="${esc(l.record_key)}"><td class="exp">${open ? '▾' : '▸'}</td>${chk(ids)}<td data-col="No." class="num mono">${logNumber(l.id)}${window.copyButton(l.id, `log number ${l.id}`)}</td>
    <td data-col="Date (UTC)">${date}</td><td data-col="Takeoff">${esc(fmtHm(l.start_utc))}</td><td data-col="Landing">${esc(fmtHm(l.end_utc)) || '<span class="mute">–</span>'}</td><td data-col="Flights">0</td>
    <td data-col="Duration">${fmtDur(l.duration_s)}</td><td data-col="Flown"></td>
    <td data-col="Source">${esc(TYPE_LABEL[l.log_type] || l.log_type || 'Log')}<span class="badge no-flight" title="This log was parsed but produced no flight">no flight</span></td>
    <td data-col="Aircraft">${esc(l.aircraft_names || '')}</td><td data-col="Project">${l.project_id != null ? `<a href="/projects/${l.project_id}">${esc(l.project_name || '')}</a>` : ''}</td>
    <td data-col="Tags"></td><td data-col="Operator"></td><td data-col="Category"></td><td data-col="Pre-flight"></td><td data-col="Takeoff location"></td><td data-col="Landing location"></td><td data-col="PIC"></td><td data-col="PAC"></td><td data-col="GCS"></td><td data-col="Goal"></td>
    <td data-col="Comment"><a href="/logs#log${l.id}" title="Log details: ${esc(l.name)}">${esc(l.name)}</a></td></tr>`
    + (open ? `<tr><td colspan="${COLUMN_COUNT}" class="detail">${logDetail(l)}</td></tr>` : '');
}
// An opened log without flights: what it is, why it has no flight, and what to do with it.
function logDetail(l) {
  const size = l.size_bytes == null ? '' : l.size_bytes >= 1e6 ? (l.size_bytes / 1e6).toFixed(1) + ' MB' : Math.ceil(l.size_bytes / 1e3) + ' kB';
  const when = l.date_ok ? `${esc(fmtTime(l.start_utc) || l.date_override || '')}${l.end_utc ? ' – ' + esc(fmtHm(l.end_utc)) : ''}` : 'No usable calendar date';
  const kv = (k, v) => v ? `<span class="mute">${k}</span><span>${v}</span>` : '';
  return `<div class="nolog-detail">
    <p style="margin:0 0 8px">The parser found no flight in this log (no takeoff). It may be a ground test, a bench run or a log
      that stopped before takeoff.${l.outdated ? ' <strong>It was parsed with an older parser:</strong> re-parsing may find flights.' : ''}</p>
    <div class="kv-grid">${kv('File', esc(l.name) + (size ? ` <span class="mute">· ${size}</span>` : '') )}
      ${kv('Type', esc(TYPE_LABEL[l.log_type] || l.log_type || 'Log'))}${kv('Recorded', when + (l.duration_s ? ` <span class="mute">· ${fmtDur(l.duration_s)}</span>` : ''))}
      ${kv('Aircraft', esc(l.aircraft_names || ''))}${kv('Project', l.project_id != null ? `<a href="/projects/${l.project_id}">${esc(l.project_name || '')}</a>` : '<span class="mute">None</span>')}
      ${kv('Uploaded', esc(fmtDate(l.uploaded_at)) + (l.uploaded_by_name ? ' by ' + esc(l.uploaded_by_name) : ''))}</div>
    <div class="actions" style="margin-top:10px"><a class="btn" href="/logs#log${l.id}">Open in Logs</a>
      <a class="btn sec" href="/api/logs/${l.id}/download" title="Download the log (all its files)">Download</a>
      ${!l.date_ok && l.can_edit_date ? `<button type="button" class="sec" data-set-date="${esc(l.record_key)}">Set date…</button>` : ''}
      <button type="button" class="sec" data-reparse-log="${l.id}" title="Parse this log again with the current parser">Re-parse</button></div>
  </div>`;
}
function logGroupRows(g) {
  const ls = g.logs;
  if (ls.length === 1) return logRow(ls[0]);
  const isOpen = openGroups.has(g.id), first = ls[0], last = ls[ls.length - 1];
  const ids = ls.map(l => l.record_key), numbers = ls.map(l => l.id).join(' ');
  const uniq = values => [...new Set(values.filter(Boolean))];
  const times = esc('Logs: ' + ls.map(l => `${fmtHm(l.start_utc)}–${fmtHm(l.end_utc) || '?'}`).join(', '));
  const projects = uniq(ls.map(l => l.project_id)).map(id => ls.find(l => l.project_id === id))
    .map(l => `<a href="/projects/${l.project_id}">${esc(l.project_name || '')}</a>`).join(', ');
  const names = ls.map(l => l.name).join(', ');
  return `<tr class="group nolog-group${ticked(ids) ? ' ticked' : ''}" data-gid="${esc(g.id)}"><td class="exp">${isOpen ? '▾' : '▸'}</td>${chk(ids)}
    <td data-col="No." class="num"><span class="grp-count" title="${ls.length} logs without flights in this row: ${esc(numbers)}">${ls.length}×</span>${window.copyButton(numbers, `the ${ls.length} log numbers of this row`)}</td>
    <td data-col="Date (UTC)">${esc(fmtDate(first.start_utc) || first.date_override || '')}</td><td data-col="Takeoff"><span class="times" title="${times}">${esc(fmtHm(first.start_utc))}</span></td>
    <td data-col="Landing"><span class="times" title="${times}">${esc(fmtHm(last.end_utc)) || '<span class="mute">–</span>'}</span></td><td data-col="Flights">0</td>
    <td data-col="Duration">${fmtDur(ls.reduce((s, l) => s + (l.duration_s || 0), 0))}</td><td data-col="Flown"></td>
    <td data-col="Source">${esc(uniq(ls.map(l => TYPE_LABEL[l.log_type] || l.log_type || 'Log')).join(' + '))}<span class="badge no-flight" title="These logs were parsed but produced no flight">no flight</span></td>
    <td data-col="Aircraft">${esc(first.aircraft_names || '')}</td><td data-col="Project">${projects}</td>
    <td data-col="Tags"></td><td data-col="Operator"></td><td data-col="Category"></td><td data-col="Pre-flight"></td><td data-col="Takeoff location"></td><td data-col="Landing location"></td><td data-col="PIC"></td><td data-col="PAC"></td><td data-col="GCS"></td><td data-col="Goal"></td>
    <td data-col="Comment"><span title="${esc(names)}">${ls.length} logs</span></td></tr>`
    + (isOpen ? ls.map(l => logRow(l, 'sub')).join('') : '');
}
