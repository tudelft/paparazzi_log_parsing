// The list: filtering, searching and drawing.
// The search text of a flight, kept until the flights or their files load again (searching re-reads it per keystroke).
let textCache = new WeakMap();
const text = f => { let t = textCache.get(f); if (t === undefined) textCache.set(f, t = searchText(f)); return t; };
const searchText = f => filesOf(f).map(file => file[0]).join(' ').toLowerCase() + ' ' + [...new Set([f.flight_id, ...(f.sources || []).map(s => s.flight_id)])].filter(id => id != null).map(id => '#' + id).join(' ') + ' ' + [f.takeoff_place, f.takeoff_place_short, f.landing_place, f.landing_place_short, fmtTime(f.takeoff_utc), fmtTime(f.landing_utc), f.date_ok ? '' : 'date unknown', f.date_estimated ? 'estimated date' : '', f.date_override, f.aircraft, f.aircraft_uid, f.project_name, f.operator_name, f.operator_registration, categoryText(f), f.authorisation_name, srcLabel([f]), f.pic, f.pac, f.gcs, f.goal, f.comment, f.reference, ...(f.tags || []), f.indoor ? 'indoor' : '', f.optitrack ? 'optitrack motion capture ' + (f.external_positioning || '') : '', f.takeoff_lat == null ? 'no gps' : '', ...['pic', 'pac', 'gcs'].map(r => f[r + '_user']?.display_name)].join(' ').toLowerCase();
// /?preflight_overdue=1 (Home, administrators): only flights 14 to 30 days old without a pre-flight inspection
let overdueOnly = false;
function overdue(f) {
  const age = (Date.now() - Date.parse(f.takeoff_utc || '')) / 86400000;
  return f.source_type === 'telemetry' && f.preflight == null && age >= 14 && age <= 30;
}
$('overdueOff').onclick = () => { overdueOnly = false; page = 0; window.viewState.save(true); render(); };
function render() {
  const q = $('q').value.trim().toLowerCase();
  $('overdueNotice').hidden = !overdueOnly;
  const shown = flights.filter(f => (!overdueOnly || overdue(f)) && window.flightFilters.includes(f) && filesMatch(f) && (!q || q.split(/\s+/).every(w => text(f).includes(w))));
  // newest first as the server sends them (by takeoff, else the log's start); equal times by log name and number
  const latest = f => f.takeoff_utc || f.log_start_utc || '';
  let entries = $('combine').checked ? combine(shown)
    : [...shown].sort((a, b) => latest(b).localeCompare(latest(a)) || byName(b, a)).map(f => ({flights: [f], id: f.record_key}));
  // logs without flights: same period and search, not with a Files filter or among hidden records, nor in the lists of
  // flights that need something (no pre-flight inspection, a category to check); by date with the rest
  const logText = l => [l.name, l.aircraft_names, l.project_name, TYPE_LABEL[l.log_type] || l.log_type, 'no flight',
    l.date_ok ? fmtDate(l.start_utc) : 'date unknown', l.date_override].join(' ').toLowerCase();
  const flightsOnly = overdueOnly || window.flightFilters.state.category === 'check';
  const shownLogs = window.flightFilters.state.nologs && !flightsOnly && !$('filesFilter').value && !$('hiddenRecords').checked
    ? noFlightLogs.filter(l => window.flightFilters.includesDate(l) && window.flightFilters.includesTags(l) && (!q || q.split(/\s+/).every(w => logText(l).includes(w)))) : [];
  if (shownLogs.length) {
    const logEntries = $('combine').checked ? combineLogs(shownLogs) : shownLogs.map(l => ({logs: [l], id: l.record_key}));
    const key = e => latest(e.logs ? e.logs[0] : e.flights[0]);
    entries = [...entries, ...logEntries].sort((a, b) => key(b).localeCompare(key(a)));
  }
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  page = Math.min(page, pages - 1);
  const visible = entries.slice(page * pageSize, (page + 1) * pageSize);
  window.viewState.rowsPager($('logbookPages'), page, pageSize, entries.length, n => { page = n; window.viewState.save(true); render(); },
    s => { pageSize = s; page = 0; window.viewState.save(true); render(); });
  $('rows').innerHTML = visible.map(e => e.logs ? logGroupRows(e) : groupRows(e)).join('');
  tableColumns.arrange(logTable);
  const pageIds = [...new Set(visible.flatMap(e => e.logs ? e.logs.map(l => l.record_key) : (e.flights || []).filter(selectable).flatMap(crewIds)))];
  $('selAll').checked = pageIds.length > 0 && pageIds.every(id => selected.has(id));
  $('selAll').disabled = !pageIds.length;
  renderSelBar();
  $('selAll').onchange = () => { toggleSel(pageIds, $('selAll').checked); };
  const total = shown.reduce((s, f) => s + (f.duration_s || 0), 0);
  const dist = shown.some(f => f.distance_m != null) ? shown.reduce((s, f) => s + (f.distance_m || 0), 0) : null;
  $('logbookCount').textContent = shown.reduce((s, f) => s + (f.flight_count || 1), 0).toLocaleString();
  $('summary').textContent = `${shown.reduce((s, f) => s + (f.flight_count || 1), 0)} flights` + ($('combine').checked ? ` · ${entries.length} rows` : '') + ` · ${fmtDur(total)} · ${dist == null ? 'No recorded distance' : fmtDist(dist) + ' recorded distance'}`
    + (shownLogs.length ? ` · ${shownLogs.length} ${shownLogs.length === 1 ? 'log' : 'logs'} without flights` : '');
  initMiniMaps();
  initFiles();
  window.viewState.ready();
  return shown;
}

$('rows').onclick = e => {
  if (e.target.closest('a, button, select, input, textarea')) return;
  const gr = e.target.closest('tr.group');
  if (gr) { const id = gr.dataset.gid; openGroups.has(id) ? openGroups.delete(id) : openGroups.add(id); render(); return; }
  const tr = e.target.closest('tr.flight');
  if (!tr) return;  // a flight, paper record or log without flights opens below its row
  const id = tr.dataset.id;
  open_.has(id) ? open_.delete(id) : open_.add(id);
  render();
};
let searchTimer = 0;  // redraw once typing pauses, not per keystroke
$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { page = 0; window.viewState.save(); render(); }, 150); };
$('combine').onchange = () => { page = 0; window.viewState.save(true); render(); };
