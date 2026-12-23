// Administrators: Unlinked names (when there are any) and Shared names are tabs next to the fleet, always shown.
let pageTab = 'fleet';
function paintPageTabs(open) {
  const tabs = [['fleet', 'Aircraft', data.drones.length]];
  if (isAdmin() && open) tabs.push(['unlinked', 'Unlinked names', open]);
  if (isAdmin()) tabs.push(['shared', 'Shared names', (data.ambiguous || []).length]);
  if (!tabs.some(t => t[0] === pageTab)) pageTab = 'fleet';
  window.pageTabs($('pageTabs'), tabs, pageTab, key => { pageTab = key; window.viewState.save(true); render(); });
  $('fleetCard').hidden = pageTab !== 'fleet';
  $('unlinkedCard').hidden = pageTab !== 'unlinked';
  $('sharedCard').hidden = pageTab !== 'shared';
  window.tabsHead($('pageTabs'), $(pageTab + 'Card'));
}
function render() {
  // My aircraft only for people who are the responsible person of an aircraft (kept while ticked, so it can be cleared)
  $('mineLabel').hidden = !$('mineOnly').checked && !(me && data.drones.some(d => d.manager_id === me.id));
  $('addSection').hidden = $('manageWrap').hidden = !isAdmin();
  $('requestSection').hidden = !(data.request_projects || []).length;
  if ($('requestSection').hidden) $('requestDialog').close();
  renderRequests();
  const open = isAdmin() ? data.unlinked.length : 0;  // also with HIDE_UNLINKED_AIRCRAFT: admins link them here
  paintPageTabs(open);
  renderUnlinked();
  renderShared();
  renderFleet();
}
// The searches redraw only their own table, once typing pauses.
let searchTimer = 0;
const afterTyping = run => { clearTimeout(searchTimer); searchTimer = setTimeout(run, 150); };
$('q').oninput = () => afterTyping(() => { page = 0; window.viewState.save(); renderFleet(); });
$('unlinkedQ').oninput = () => afterTyping(() => { window.viewState.save(); renderUnlinked(); });
$('statusFilter').onchange = $('mineOnly').onchange = $('showDiscarded').onchange = $('onlyWithLogs').onchange = () => { page = 0; window.viewState.save(true); render(); };
// Search, filters, sort and page tab live in the URL, so Back returns to the same view.
// Old links: ?open=<id> (the aircraft once opened beside the list, also with &edit=1) open the aircraft page.
{
  const opened = window.viewState.integer(new URLSearchParams(location.search).get('open'), null);
  if (opened) location.replace(`/aircraft/${opened}`);
}
window.viewState.setup(p => {
  $('q').value = p.get('q') || '';
  $('statusFilter').value = p.get('status') || '';
  $('mineOnly').checked = p.get('mine') === '1';
  $('showDiscarded').checked = p.get('discarded') === '1';
  $('onlyWithLogs').checked = p.get('with_logs') === '1';
  const [key, dir] = (p.get('sort') || 'serial-desc').split('-');
  sortKey = ['serial', ...FLEET_COLUMNS.map(c => c.sort).filter(Boolean)].includes(key) ? key : 'serial';
  sortDesc = key === sortKey ? dir === 'desc' : true;
  page = window.viewState.integer(p.get('page'), 1) - 1;
  pageTab = ['unlinked', 'shared'].includes(p.get('tab')) ? p.get('tab') : 'fleet';
  $('unlinkedQ').value = p.get('uq') || '';
  pageSize = window.viewState.rowSize(p.get('size'));
  sharedOpen = p.get('sname') || '';
}, p => {
  const set = window.viewState.set;
  set(p, 'q', $('q').value); set(p, 'status', $('statusFilter').value);
  set(p, 'mine', $('mineOnly').checked ? '1' : '');
  set(p, 'discarded', $('showDiscarded').checked ? '1' : ''); set(p, 'with_logs', $('onlyWithLogs').checked ? '1' : '');
  set(p, 'sort', `${sortKey}-${sortDesc ? 'desc' : 'asc'}`, 'serial-desc');
  set(p, 'page', page + 1, 1); set(p, 'size', pageSize, 20);
  set(p, 'tab', pageTab, 'fleet'); set(p, 'uq', $('unlinkedQ').value);
  set(p, 'sname', pageTab === 'shared' ? sharedOpen : '');
}, () => render());
fetch('/api/me').then(r => r.json()).then(d => {
  me = d.user;
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
  $('fleetHint').textContent = d.user.is_admin
    ? 'Each aircraft has a unique serial (TUDxxxxx) that stays with it if you rename it. Click a row to open the aircraft page. Edit (in the row, or on the aircraft page) changes its details, aliases and project history; ⋯ in that dialog has the rare actions. Manage ▾ → Import CSV adds the fleet from the organisation CSV; the Project column becomes the current period on that aircraft (from Date Bought, no end date). Add more periods only for airframes that moved project. Removing an aircraft keeps the logs.'
    : 'Aircraft on a project you belong to, and the ones you are the responsible person of (My aircraft). Click a row to open the aircraft page; Edit is in the rows of the aircraft whose details you may change. Each aircraft has a unique serial (TUDxxxxx). Names in the logs that differ from the nice name are aliases.';
  loadPeople();
  load();
});
