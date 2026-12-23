// Loads the item, draws the page and keeps its state in the URL.
const realFetch = window.fetch;
window.fetch = async (...args) => {
  const r = await realFetch(...args);
  if (r.status === 401) location.href = '/login';
  return r;
};
fetch('/api/me').then(r => r.json()).then(d => {
  me = d.user;
  $('who').textContent = me.display_name + (me.is_admin ? ' (admin)' : '');
  profileOn = !!d.person_profile && KIND === 'people';
  if (D) loadProfile();
});
const namesLoaded = KIND !== 'locations' ? Promise.resolve() : Promise.all([
  fetch('/api/operators').then(r => r.ok ? r.json() : {}).then(d => { operators = d.operators || []; }),
  fetch('/api/authorisations').then(r => r.ok ? r.json() : {}).then(d => { authorisations = d.authorisations || []; })]).catch(() => {});
// The item (again after Edit <item> saved a change: its details, chips and map follow).
async function loadItem() {
  const r = await fetch(`/api/detail/${KIND}/${ITEM_ID}`);
  if (!r.ok) { $('page').hidden = true; $('missing').style.display = 'block'; document.title = 'Not found'; return; }
  const first = !D;
  D = await r.json();
  await namesLoaded;
  $('page').hidden = false;
  renderHead();
  if (first) { moduleCards(); loadProfile(); personAdminTabs(); }
  render();
}
loadItem();
function render() {
  if (!D) return;
  const list = shown();
  // Without flights (in the flight filters) the chart, breakdowns and takeoff map would be empty: left out
  $('timeCard').hidden = $('breakdowns').hidden = !list.length;
  document.querySelector('.mapCard').hidden = !list.length && KIND !== 'locations';
  renderTotals(list);
  // Nothing at all yet (e.g. a project used only for GitHub): one line instead of the tiles
  const nothing = !D.flights.length && !D.logs.length;
  $('totals').hidden = nothing;
  $('nothingYet').hidden = !nothing;
  if (nothing) $('roleSummary').hidden = true;
  renderChart(list);
  renderBreakdowns(list);
  DetailTables.renderFlights(list);
  DetailTables.renderLogs();
  renderMap(list);
  renderTabs();
  window.viewState.ready();
}

window.addEventListener('flightfilterschange', () => {
  pages.flights.page = pages.logs.page = 0;
  window.viewState.save(true);
  render();
});
$('step').onchange = () => { window.viewState.save(true); renderChart(shown()); };
window.viewState.setup((p, extra) => {
  for (const key of ['flights','logs']) {
    pages[key].page = window.viewState.integer(p.get(key+'_page'),1)-1;
    pages[key].size = window.viewState.rowSize(p.get(key+'_size'));
  }
  $('step').value = ['day','week','month','year'].includes(p.get('step')) ? p.get('step') : 'month';
  tab = /^[a-z][a-z0-9_-]*$/.test(p.get('tab') || '') ? p.get('tab') : 'overview';
  expandedBreakdowns.clear(); (extra.breakdowns || []).forEach(k => expandedBreakdowns.add(k));
}, p => {
  const set = window.viewState.set;
  for (const key of ['flights','logs']) {
    set(p,key+'_page',pages[key].page+1,1); set(p,key+'_size',pages[key].size,20);
  }
  set(p,'step',$('step').value,'month');
  set(p,'tab',tab,'overview');
  return {breakdowns:[...expandedBreakdowns]};
}, render, {usesFilters: true});
