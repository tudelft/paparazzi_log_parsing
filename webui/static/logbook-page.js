// Loading, the state in the URL and the start.
const realFetch = window.fetch;
window.fetch = async (...args) => {
  const r = await realFetch(...args);
  if (r.status === 401) location.href = '/login';
  return r;
};
// The logbook itself (the largest answer) is asked for at once, next to the lists below; the first loadFlights uses it.
let earlyLogbook = fetch('/api/logbook?compact=1');
earlyLogbook.catch(() => {});
// a link in a pre-flight reminder email: /?preflight=<flight> or /?preflight=all (read before the filters rewrite the address)
const preflightWanted = new URLSearchParams(location.search).get('preflight');
// /?incomplete=all: the link in the incomplete flights email and on Home
const incompleteWanted = new URLSearchParams(location.search).has('incomplete');
fetch('/api/me').then(r => r.json()).then(async d => {
  me = d.user;
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
  [projects, people] = await Promise.all([
    fetch('/api/projects').then(r => r.json()),
    fetch('/api/people').then(r => r.json()),
  ]);
  fillBulkMenus();
  syncEditUi();
  loadFlights();
  checkParsing();
  window.Preflight.notice($('preflightNotice'));
  if (preflightWanted) window.Preflight.open(preflightWanted === 'all' ? {all: true} : {flight: +preflightWanted || -1});
  window.Incomplete.notice($('incompleteNotice'));
  if (incompleteWanted) window.Incomplete.open({all: true});
});
// a date set here can bring a flight under the pre-flight reminder too
window.addEventListener('flightscompleted', () => {
  window.Incomplete.notice($('incompleteNotice'));
  window.Preflight.notice($('preflightNotice'));
  loadFlights();
});
window.addEventListener('preflightconfirmed', () => { window.Preflight.notice($('preflightNotice')); loadFlights(); });
async function loadFlights() {
  const generation = ++loadGeneration;
  pathCache.clear();
  try {
    loadLogbookFiles();
    const withoutFlights = loadNoFlightLogs();
    const early = !$('hiddenRecords').checked && earlyLogbook;
    earlyLogbook = null;
    const r = await (early || fetch('/api/logbook?compact=1' + ($('hiddenRecords').checked ? '&hidden=1' : '')));
    const d = await r.json();
    await withoutFlights;
    if (generation !== loadGeneration) return;
    if (!r.ok) throw new Error(d.error || 'Could not load the logbook');
    flights = d;
    textCache = new WeakMap();
    const available = new Set([...flights.flatMap(crewIds), ...noFlightLogs.map(l => l.record_key)]);
    for (const id of selected) if (!available.has(id)) selected.delete(id);
    syncEditUi();
    render();
  } catch (error) { if (generation === loadGeneration) $('bulkMsg').textContent = error.message; }
}
document.addEventListener('attachmentsuploaded', loadLogbookFiles);  // the general Upload added files
window.addEventListener('flightfilterschange', async () => {
  selected.clear(); page = 0; window.viewState.save(true);
  if (window.flightFilters.state.nologs && !noFlightLoaded) await loadNoFlightLogs();
  render();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) { selected.clear(); render(); }
});
window.viewState.setup((p, extra) => {
  page = window.viewState.integer(p.get('page'), 1) - 1;
  pageSize = window.viewState.rowSize(p.get('size'));
  $('q').value = p.get('q') || '';
  $('combine').checked = p.get('group') !== 'none';
  $('hiddenRecords').checked = p.get('hidden') === '1';
  overdueOnly = p.get('preflight_overdue') === '1';
  wantedFiles = p.get('files') || '';  // applied once the categories are loaded
  $('filesFilter').value = filesChoices.some(([value]) => value === wantedFiles) ? wantedFiles : '';
  syncFiles();
  selected.clear();
  open_.clear(); (extra.open || []).forEach(id => open_.add(id));
  openGroups.clear(); (extra.groups || []).forEach(id => openGroups.add(id));
}, p => {
  const set = window.viewState.set;
  set(p,'page',page+1,1); set(p,'size',pageSize,20); set(p,'q',$('q').value);
  set(p,'group',$('combine').checked ? 'day' : 'none','day');
  set(p,'hidden',$('hiddenRecords').checked ? '1' : '');
  set(p,'preflight_overdue',overdueOnly ? '1' : '');
  set(p,'files',$('filesFilter').value || wantedFiles);
  return {open:[...open_], groups:[...openGroups]};
}, loadFlights, {usesFilters: true});
