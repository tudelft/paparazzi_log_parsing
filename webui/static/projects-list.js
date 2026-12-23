// The table of projects.
// ---- Projects: a table; a row opens the project page (/projects/<id>), where Edit project is ----
// mine: only for the others (Your role); administrators see the managers first in Members instead.
// The operator and category, when set, are small tags after the name.
const COLUMNS = [
  {key: 'name', label: 'Project', sort: true, phone: true},
  {key: 'description', label: 'Description', sort: true},
  {key: 'members', label: 'Members', sort: true},
  {key: 'role', label: 'Your role', sort: true, mine: true, phone: true},
  {key: 'logs', label: 'Logs', sort: true, num: true, phone: true},
  {key: 'last', label: 'Last log', sort: true, wide: true},
  {key: 'edit', label: '', phone: true}];  // the Edit button on projects this user may edit
// widths: fitColumns (theme.js), the name and members kept readable and Description taking the rest; `phone`: kept on a phone
// `wide`: left out of a narrow window too
const narrow = window.matchMedia('(max-width:600px)'), medium = window.matchMedia('(max-width:900px)');
narrow.addEventListener('change', () => render());
medium.addEventListener('change', () => render());
let sortKey = 'name', sortDesc = false, page = 0, pageSize = 20;
const canEdit = p => isAdmin() || !!p.can_manage;
const editProject = (id, focus) => EditDialogs.open('project', id, {focus, saved: load, deleted: load});
const memberNames = p => (p.members || []).map(m => m.display_name || m.username);
const SHOWN = 5;  // member names shown in the list before +N (all of them on hover)
const managerNames = p => (p.members || []).filter(m => m.role === 'manager').map(m => m.display_name || m.username);
const operatorText = p => { const o = operators.find(x => x.id === p.operator_id); return o ? operatorLabel(o) : ''; };
function categoryLabel(p) {
  if (p.authorisation_id) { const a = authorisations.find(x => x.id === p.authorisation_id);
    return a ? `${CATEGORY_LABELS[a.category] || a.category} · ${a.name}` : 'Authorisation'; }
  return p.category ? CATEGORY_LABELS[p.category] || p.category : '';
}
function sortValue(p, key) {
  return {name: p.name, description: p.description || '', members: (p.members || []).length, logs: p.log_count || 0,
    last: p.last_log_utc ? Date.parse(p.last_log_utc) || 0 : 0,  // none sorts as the oldest
    role: ACCESS.findIndex(a => a[0] === p.role)}[key];
}
function render() {
  paintTabs();
  renderCategories();
  renderAuthorisations();
  renderOperators();
  const admin = isAdmin(), q = $('projectSearch').value.trim().toLocaleLowerCase();
  $('addProjectButton').hidden = $('manageWrap').hidden = !admin;
  $('hint').textContent = admin
    ? 'A project is a set of flight logs and members (also used for GitHub teams, courses and operations). Click a row to open the project page. Edit (in the row, or on the project page) changes its name, description, flight defaults and members in one dialog, and Delete… in that dialog deletes it (its logs stay). ⋯ → Archive project… moves an old project under Archived: it keeps its flights, logs and members but is no longer offered when choosing a project. Manage ▾ → Import CSV sets the members of many projects at once. Categories and Operators are only shown to administrators.'
    : projects.some(p => p.can_manage)
      ? 'Projects you belong to, with your role. Click a row to open the project page; on a project you manage, Edit (in the row, or on the project page) changes its members and default location (only administrators appoint managers).'
      : 'Projects you belong to, with your role. Click a row to open the project page with its flights.';
  // Active (default), Archived or All; the choice is offered once a project is archived
  const archived = projects.filter(p => p.archived).length, show = $('projectShow').value;
  $('projectShow').hidden = !archived && !show;
  $('projectShow').options[1].textContent = `Archived (${archived})`;
  const listed = projects.filter(p => show === 'all' || !!p.archived === (show === 'archived'));
  const shown = listed.filter(p => !q || [p.name, p.description, ...memberNames(p)].some(v => v && v.toLocaleLowerCase().includes(q)));
  $('projectCount').textContent = shown.length === listed.length ? String(listed.length) : `${shown.length} of ${listed.length}`;
  $('projectCount').classList.toggle('tab-title', shown.length === listed.length);  // the tab or Archived (n) has the total; "x of y" stays
  const cols = COLUMNS.filter(c => !(c.admin && !admin) && !(c.mine && admin) && (!narrow.matches || c.phone) && !(medium.matches && c.wide));
  $('projectHead').innerHTML = '<tr>' + cols.map(c => {
    const on = sortKey === c.key;
    if (c.key === 'edit') return '<th><span class="sr-only">Edit</span></th>';
    if (!c.sort) return `<th>${esc(c.label)}</th>`;
    return `<th class="${c.num ? 'num' : ''}"${on ? ` aria-sort="${sortDesc ? 'descending' : 'ascending'}"` : ''}><span data-sort="${c.key}">${esc(c.label)}${on ? (sortDesc ? ' ▼' : ' ▲') : ''}</span></th>`;
  }).join('') + '</tr>';
  const sorted = [...shown].sort((a, b) => {
    const x = sortValue(a, sortKey), y = sortValue(b, sortKey);
    const c = typeof x === 'number' ? x - y : (x && y ? String(x).localeCompare(String(y)) : !x - !y);
    return (sortDesc ? -c : c) || a.name.localeCompare(b.name);
  });
  page = Math.min(page, Math.max(0, Math.ceil(sorted.length / pageSize) - 1));
  window.viewState.rowsPager($('projectPages'), page, pageSize, sorted.length, n => { page = n; window.viewState.save(true); render(); },
    s => { pageSize = s; page = 0; window.viewState.save(true); render(); });
  const none = '<span class="mute">—</span>';
  const cell = (c, p) => {
    // the name is no separate target: a plain-looking link to the same page as the row (keyboard, open in new tab)
    if (c.key === 'name') {
      const op = operatorText(p), cat = categoryLabel(p);
      const tag = (v, what) => v ? `<span class="name-tag" title="${esc(`${what}: ${v}`)}">${esc(v)}</span>` : '';
      return `<td title="${esc(p.name)}"><a class="plain" href="/projects/${p.id}">${esc(p.name)}</a>${p.archived ? tag('Archived', 'Archived') : ''}${tag(op, 'Operator')}${tag(cat, 'Category')}</td>`;
    }
    if (c.key === 'description') return `<td title="${esc(p.description || '')}">${p.description ? esc(p.description) : none}</td>`;
    if (c.key === 'last') return p.last_log_utc
      ? `<td title="${esc(Times.date(p.last_log_utc))}">${esc(Times.format(p.last_log_utc, {month: 'short', year: 'numeric'}))}</td>` : `<td>${none}</td>`;
    if (c.key === 'role') return `<td><span class="role" title="${esc(ACCESS_HELP)}">${esc(accessLabel(p.role))}</span></td>`;
    if (c.key === 'members') {  // one list: administrators see the managers first, in bold
      const managers = admin ? managerNames(p) : [], names = [...managers, ...memberNames(p).filter(n => !managers.includes(n))];
      const shownNames = names.slice(0, SHOWN).map(n => managers.includes(n) ? `<b>${esc(n)}</b>` : esc(n));
      const full = names.map(n => managers.includes(n) ? `${n} (manager)` : n).join(', ');
      return `<td title="${esc(full)}">${names.length ? shownNames.join(', ') + (names.length > SHOWN ? ` <span class="mute">+${names.length - SHOWN}</span>` : '') : '<span class="mute">Nobody yet</span>'}</td>`; }
    if (c.key === 'edit') return EditDialogs.rowButton(canEdit(p), `Edit project ${p.name}`, admin);
    return `<td class="num">${p.log_count || '<span class="mute">0</span>'}</td>`;
  };
  $('projectRows').innerHTML = sorted.slice(page * pageSize, (page + 1) * pageSize).map(p =>
    `<tr data-id="${p.id}" title="Open the project page of ${esc(p.name)}">${cols.map(c => cell(c, p)).join('')}</tr>`).join('')
    || `<tr><td colspan="${cols.length}" class="mute">${listed.length ? 'No matching projects.' : show === 'archived' ? 'No archived projects.' : 'No projects yet.'}</td></tr>`;
  const at = key => cols.findIndex(c => c.key === key);
  // Members (up to SHOWN names and +N) as wide as its names, up to 520 px; Description takes the rest and gives way first
  const grow = at('description') >= 0 ? {[at('description')]: 1} : {}, caps = at('members') >= 0 ? {[at('members')]: 520} : {};
  window.fitColumns($('projectTable'), {grow, caps, primary: [at('name')], keep: [at('edit')]});
  window.viewState.ready();
}
$('projectHead').onclick = e => {
  const th = e.target.closest('[data-sort]');
  if (!th) return;
  if (sortKey === th.dataset.sort) sortDesc = !sortDesc; else { sortKey = th.dataset.sort; sortDesc = ['logs', 'members', 'last'].includes(sortKey); }
  page = 0; window.viewState.save(true); render();
};
$('projectRows').onclick = e => {
  const tr = e.target.closest('tr[data-id]');
  if (tr && e.target.closest('[data-row-edit]')) { editProject(+tr.dataset.id); return; }
  const more = e.target.closest('[data-row-more]');
  if (tr && more) { EditDialogs.more('project', +tr.dataset.id, more, {saved: load}); return; }
  if (!tr || e.target.closest('a, button, input')) return;
  const url = `/projects/${tr.dataset.id}`;
  if (e.metaKey || e.ctrlKey || e.button === 1) open(url, '_blank'); else location.href = url;
};
$('projectSearch').oninput = () => { page = 0; window.viewState.save(); render(); };
$('projectShow').onchange = () => { page = 0; window.viewState.save(true); render(); };
