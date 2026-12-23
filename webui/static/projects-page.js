// Loading, URL and start of the Projects page.
async function load() {
  try {
    if (isAdmin()) {
      const [p, people] = await Promise.all([read('/api/admin/projects'), read('/api/admin/people')]);
      projects = p.projects;
      users = people.users;
    } else {
      projects = await read('/api/projects');
      users = [];  // External crew is for administrators
    }
    ({operators, countries = [], qualification_types: qualificationTypes = []} = await read('/api/operators'));
    ({authorisations, category_rules: categoryRules = {}} = await read('/api/authorisations'));
    $('err').textContent = '';
    render();
  } catch (error) { $('err').textContent = `Could not load projects: ${error.message}`; }
}

// Old links: ?open=<id> (the project once opened beside the list) and ?edit_project=<id> (its Edit dialog over the
// list) open that project's page, where Edit project is.
{
  const params = new URLSearchParams(location.search);
  const opened = window.viewState.integer(params.get('open') || params.get('edit_project'), null);
  if (opened) location.replace(`/projects/${opened}`);
}
// Tab, search, sort, page and rows per page are in the URL.
window.viewState.setup(p => {
  tab = ['authorisations', 'operators'].includes(p.get('tab')) ? p.get('tab') : 'projects';
  $('projectSearch').value = p.get('q') || '';
  $('projectShow').value = ['archived', 'all'].includes(p.get('show')) ? p.get('show') : '';
  const [key, dir] = (p.get('sort') || 'name-asc').split('-');
  sortKey = COLUMNS.some(c => c.key === key) ? key : 'name';
  sortDesc = dir === 'desc';
  page = window.viewState.integer(p.get('page'), 1) - 1;
  pageSize = window.viewState.rowSize(p.get('size'));
  $('showExpired').checked = p.get('expired') === '1';
}, p => {
  const set = window.viewState.set;
  set(p, 'tab', tab, 'projects'); set(p, 'q', $('projectSearch').value.trim()); set(p, 'show', $('projectShow').value);
  set(p, 'sort', `${sortKey}-${sortDesc ? 'desc' : 'asc'}`, 'name-asc');
  set(p, 'page', page + 1, 1); set(p, 'size', pageSize, 20);
  set(p, 'expired', $('showExpired').checked ? '1' : '');
}, () => render());
fetch('/api/me').then(r => r.json()).then(d => {
  me = d.user;
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
  load();
});
