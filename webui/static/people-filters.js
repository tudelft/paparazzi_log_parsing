let dirTimer = 0;  // the search redraws once typing pauses
// Sign-in filter (administrators): label and test per choice; ?access= in the URL.
const ACCESS_FILTERS = {
  admin: ['Administrators', u => !!u.is_admin],
  sso: ['TU Delft SSO', u => !u.is_external && !!(u.has_sso || u.provider === 'saml')],
  local: ['Local password', u => !u.is_external && !!u.has_password && !u.password_ended],
  never: ['Never signed in', u => !u.is_external && !u.last_login],
  disabled: ['Account disabled', u => !u.is_external && !u.is_active]};
let dirSort = 'name', dirDesc = false, dirPage = 0, dirSize = 20, dirFilter = {role: '', dept: '', status: '', qual: '', access: ''};
function readPersonUrl(p) {
  selectedPerson = +p.get('person') || null;
  selectedTab = ['profile', 'qualifications', 'api', 'aliases'].includes(p.get('ptab')) ? p.get('ptab') : 'details';
  $('directorySearch').value = p.get('search') || '';
  $('showExternal').checked = p.get('external') === '1';
  $('onlyWithFlights').checked = p.get('flown') === '1';
  dirFilter = {role: p.get('role') || '', dept: p.get('dept') || '', status: ['missing', 'soon', 'ended'].includes(p.get('status')) ? p.get('status') : '',
    qual: p.get('qual') || '', access: ACCESS_FILTERS[p.get('access')] ? p.get('access') : ''};
  $('dirStatus').value = dirFilter.status;
  const [key, dir] = (p.get('sort') || 'name-asc').split('-');
  dirSort = PEOPLE_COLUMNS.some(c => c.sort === key) ? key : 'name';
  dirDesc = dir === 'desc';
  dirPage = Math.max(0, (parseInt(p.get('pg'), 10) || 1) - 1);
  dirSize = window.viewState.rowSize(p.get('size'));
}
function setDirFilter(select) { dirFilter[select.dataset.filter] = select.value; dirPage = 0; dirUrl(true); render(); }
function dirUrl(push) {
  const url = new URL(location.href);
  for (const [k, v] of [['search', $('directorySearch').value.trim()], ['external', $('showExternal').checked ? '1' : ''],
    ['flown', $('onlyWithFlights').checked ? '1' : ''], ['role', dirFilter.role], ['dept', dirFilter.dept],
    ['status', dirFilter.status], ['qual', dirFilter.qual], ['access', dirFilter.access], ['sort', dirSort === 'name' && !dirDesc ? '' : `${dirSort}-${dirDesc ? 'desc' : 'asc'}`],
    ['pg', dirPage ? dirPage + 1 : ''], ['size', dirSize === 20 ? '' : dirSize]]) {
    if (v) url.searchParams.set(k, v); else url.searchParams.delete(k);
  }
  if (url.href !== location.href) history[push ? 'pushState' : 'replaceState'](history.state, '', url);
}
readPersonUrl(new URLSearchParams(location.search));
$('filterButton').onclick = () => {
  const open = $('filterForm').hidden;
  $('filterForm').hidden = !open;
  $('filterButton').setAttribute('aria-expanded', String(open));
  if (open) $('filterForm').querySelector('select:not([hidden]), input')?.focus();
};
$('filterClose').onclick = () => $('filterButton').click();
$('filterClear').onclick = () => {
  dirFilter = {role: '', dept: '', status: '', qual: '', access: ''};
  $('showExternal').checked = $('onlyWithFlights').checked = false;
  dirPage = 0; dirUrl(true); render();
};
document.addEventListener('click', e => { if (!$('filterForm').hidden && !e.target.closest('#filterMenu')) $('filterButton').click(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('filterForm').hidden) { $('filterButton').click(); $('filterButton').focus(); } });
// Role and Department for everyone, profile status only for viewers who see profiles; the choices come from the people listed.
function paintDirFilters() {
  $('peopleFilters').hidden = !profileOn;
  $('dirStatusLabel').hidden = !showsRoles();
  const active = [dirFilter.access && ACCESS_FILTERS[dirFilter.access][0], dirFilter.qual, dirFilter.role, dirFilter.dept, dirFilter.status && $('dirStatus').querySelector(`[value="${dirFilter.status}"]`)?.textContent,
    $('showExternal').checked && 'Show external', $('onlyWithFlights').checked && 'Only with flights'].filter(Boolean);
  $('filterButton').textContent = active.length ? `Filters · ${active.length}` : 'Filters';
  $('filterButton').classList.toggle('active', !!active.length);
  $('filterButton').title = active.join(' · ') || 'Role, department, profile status, sign-in, qualification, external people and only people with flights';
  const opts = (sel, label, key, values, order) => {
    sel.innerHTML = `<option value="">${label}</option>` + [...new Set([...values.filter(Boolean), dirFilter[key]].filter(Boolean))].sort(order)
      .map(v => `<option>${esc(v)}</option>`).join('');
    sel.value = dirFilter[key];
  };
  opts($('dirRole'), 'All roles', 'role', directoryUsers().map(roleOf), byRole);
  opts($('dirDept'), 'All departments', 'dept', directoryUsers().map(deptOf));
  // Qualification (admins, like the Current licences column): the types people hold now
  $('dirQualLabel').hidden = $('dirAccessLabel').hidden = !me?.is_admin;
  $('dirAccess').innerHTML = '<option value="">Any sign-in</option>' + Object.entries(ACCESS_FILTERS)
    .map(([k, [label]]) => `<option value="${k}">${esc(label)}</option>`).join('');
  $('dirAccess').value = dirFilter.access;
  // the types people hold now, in the order and groups of Qualification types (typeOptions: optgroups once grouped)
  const held = new Set([...people.users.flatMap(u => currentQuals(u).map(q => q.category)), dirFilter.qual].filter(Boolean));
  const heldTypes = qualificationTypes.filter(t => held.has(t.name));
  const unknown = [...held].filter(name => !heldTypes.some(t => t.name === name)).map(name => ({name, grp: ''}));
  $('dirQual').innerHTML = '<option value="">Any qualification</option>'
    + window.typeOptions([...heldTypes, ...unknown], t => `<option>${esc(t.name)}</option>`);
  $('dirQual').value = dirFilter.qual;
  $('dirStatus').value = dirFilter.status;
  saveColumns();
}
