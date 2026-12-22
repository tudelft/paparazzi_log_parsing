function renderDirectory() {
  const admin = !!me?.is_admin, cols = drawnColumns(), totals = picTotals();
  const all = directoryUsers();
  const rows = matchingPeople($('directorySearch').value).filter(u => {
    if (dirFilter.qual && !currentQuals(u).some(q => q.category === dirFilter.qual)) return false;
    if (dirFilter.access && !ACCESS_FILTERS[dirFilter.access][1](u)) return false;
    if (!(dirFilter.role || dirFilter.dept || dirFilter.status)) return true;
    const x = profileOf(u);
    return (!dirFilter.role || roleOf(u) === dirFilter.role) && (!dirFilter.dept || deptOf(u) === dirFilter.dept)
      && (!dirFilter.status || !!x && (dirFilter.status === 'missing' ? profileStatus(x) === 'missing' : endStatus(x) === dirFilter.status));
  });
  $('directoryCount').textContent = rows.length === all.length ? String(rows.length) : `${rows.length} of ${all.length}`;
  $('directoryCount').classList.toggle('tab-title', rows.length === all.length);  // the tab has the total; "x of y" stays
  $('picError').hidden = !picError;
  $('picError').textContent = picError;
  const name = u => u.display_name || u.username;
  const t = u => totals.get(u.id) || {count: 0, seconds: 0, last: ''};
  const byName = (a, b) => name(a).localeCompare(name(b), undefined, {sensitivity: 'base'});
  const text = f => (a, b) => { const x = f(a), y = f(b); return x && y ? String(x).localeCompare(String(y)) : !x - !y; };  // empty last
  const compare = {
    name: byName, account: text(signInText), login: (a, b) => (a.last_login || '').localeCompare(b.last_login || ''),  // never = oldest
    flights: (a, b) => t(a).count - t(b).count, hours: (a, b) => t(a).seconds - t(b).seconds, last: (a, b) => t(a).last.localeCompare(t(b).last),
    role: (a, b) => { const x = profileValue('role', a), y = profileValue('role', b);
      return x && y ? byRole(x, y) || (dirDesc ? -1 : 1) * byEndDesc(profileOf(a)?.profile, profileOf(b)?.profile) : !x - !y; },
  }[dirSort] || text(u => profileValue(dirSort, u));
  const q = $('directorySearch').value, named = new Set(rows.filter(u => nameMatch(u, q)));
  const sorted = rows.sort((a, b) => named.has(b) - named.has(a) || (dirDesc ? compare(b, a) : compare(a, b)) || byName(a, b));
  dirPage = Math.min(dirPage, Math.max(0, Math.ceil(sorted.length / dirSize) - 1));
  const sum = cols.reduce((n, c) => n + c.w, 0);
  $('peopleCols').innerHTML = cols.map(c => `<col class="c-${c.key}" style="width:${(100 * c.w / sum).toFixed(2)}%">`).join('')
    + (admin ? '<col style="width:96px">' : '');
  $('peopleHead').innerHTML = '<tr>' + cols.map(c => {
    const on = dirSort === c.sort, cls = `c-${c.key}${c.num ? ' num' : ''}`;
    const title = c.title ? ` title="${esc(c.title)}"` : '';
    if (!c.sort) return `<th class="${cls}"${title}>${esc(c.label)}</th>`;
    return `<th class="${cls}"${on ? ` aria-sort="${dirDesc ? 'descending' : 'ascending'}"` : ''}${title}><span data-sort="${c.sort}">${esc(c.label)}${on ? (dirDesc ? ' ▼' : ' ▲') : ''}</span></th>`;
  }).join('') + (admin ? '<th><span class="sr-only">Edit</span></th>' : '') + '</tr>';
  window.viewState.rowsPager($('peoplePages'), dirPage, dirSize, sorted.length, n => { dirPage = n; dirUrl(true); renderDirectory(); },
    s => { dirSize = s; dirPage = 0; dirUrl(true); renderDirectory(); });
  const loading = picFlights === null ? `<span class="mute" title="${esc(picError || 'Loading PIC totals…')}">…</span>` : null;
  const none = '<span class="mute">—</span>';
  const td = (c, inner, title) => `<td class="c-${c.key}${c.num ? ' num' : ''}"${title ? ` title="${esc(title)}"` : ''}>${inner}</td>`;
  const cell = (c, u) => {
    const s = t(u), x = profileOf(u), p = x?.profile;
    switch (c.key) {
      case 'name': return td(c, `${esc(name(u))}${u.is_external ? ' <span class="mute">· external</span>' : ''}`, name(u) + (admin ? ' · @' + u.username : ''));
      case 'licences': {
        const items = ((u.qualifications && u.qualifications.items) || []).filter(q => q.status === 'approved' && !q.expired);
        return td(c, qualBits(u.qualifications), items.map(q => q.category).join(', '));
      }
      case 'flights': return td(c, loading || (s.count || '<span class="mute">0</span>'));
      case 'hours': return td(c, loading || (s.seconds ? (s.seconds / 3600).toFixed(1) : '<span class="mute">0</span>'));
      case 'last': return td(c, loading || (s.last ? esc(s.last) : none));
      case 'account': return td(c, `<span class="mute">${esc(signInText(u))}</span>`, signInText(u));
      case 'login': return td(c, u.last_login ? `<span class="mute">${esc(Times.date(u.last_login))}</span>` : '<span class="mute">never</span>',
        u.last_login ? Times.dateTime(u.last_login, {seconds: true, label: true}) : 'Never signed in');
    }
    if (c.key === 'role' && roleOf(u)) return td(c, esc(roleOf(u)), roleOf(u));
    if (c.key === 'dept') return td(c, esc(deptOf(u)), [deptOf(u), (p || u).department_group].filter(Boolean).join(' · '));
    // profile columns: one profile per person; none yet (not signed in since profiles were turned on, external crew)
    if (!p) return c.key === 'role' && x ? td(c, '<span class="mute missing">not filled in</span>') : td(c, '');
    if (c.key === 'sup') return td(c, (p.supervisors || []).map(v => v.id ? `<a href="/people/${v.id}">${esc(v.name)}</a>` : `${esc(v.name)} <span class="mute">(ext.)</span>`).join(', ') || none, supervisorText(p));
    if (c.key === 'end') {
      const st = profileStatus(x);
      const chip = st === 'missing' ? ' <span class="chip pending">incomplete</span>' : st === 'ended' ? ' <span class="chip warn">ended</span>' : st === 'soon' ? ' <span class="chip pending">ends soon</span>' : '';
      return td(c, (p.indefinite ? 'Indefinite' : esc(p.end_date || '')) + chip
        + (p.to_confirm ? ' <span class="chip pending" title="Filled in by an administrator or an import; the person checks it at the next sign-in">to confirm</span>' : ''));
    }
    if (c.key === 'confirmed') return td(c, `<span class="mute">${esc(Times.date(p.updated_at))}</span>`);
    const v = profileValue(c.key, u);
    return td(c, esc(v), v);
  };
  $('directoryPeople').innerHTML = sorted.slice(dirPage * dirSize, (dirPage + 1) * dirSize).map(u =>
    `<tr data-id="${u.id}" title="Open the page of ${esc(name(u))}">${cols.map(c => cell(c, u)).join('')}${admin ? EditDialogs.rowButton(true, `Edit person ${name(u)}`, true) : ''}</tr>`).join('')
    || `<tr><td colspan="${cols.length + (admin ? 1 : 0)}" class="mute">No matching people.</td></tr>`;
  lastDirectoryRows = sorted;
  // short columns sized to their content, Research / work and Supervisors (2:1) get the rest; the Edit buttons keep theirs
  window.fitColumns($('peopleCols').closest('table'), {grow: Object.fromEntries(cols.flatMap((c, i) => c.grow ? [[i, c.grow]] : [])),
    keep: admin ? [cols.length] : [], primary: cols.flatMap((c, i) => c.key === 'name' ? [i] : [])});
}
let lastDirectoryRows = [];
$('peopleHead').onclick = e => {
  const th = e.target.closest('[data-sort]');
  if (!th) return;
  if (dirSort === th.dataset.sort) dirDesc = !dirDesc;
  else { dirSort = th.dataset.sort; dirDesc = ['flights', 'hours', 'last'].includes(dirSort); }
  dirPage = 0;
  dirUrl(true);
  renderDirectory();
};
