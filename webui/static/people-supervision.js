function profileState(key, value) {
  const url = new URL(location.href);
  if (value) url.searchParams.set('p_' + key, value); else url.searchParams.delete('p_' + key);
  if (key !== 'page' && key !== 'sort') url.searchParams.delete('p_page');
  history.replaceState(history.state, '', url);
  // the search and folding change only the Supervision table: redraw just that (a full render per keystroke is slow)
  if (key === 'sq' || key === 'fold') renderSupervision(); else render();
}
const profileParam = key => new URLSearchParams(location.search).get('p_' + key) || '';
function supervisionGroups() {
  const withEnded = profileParam('ended') === '1', groups = new Map();
  for (const x of profileList) {
    const status = endStatus(x);  // an incomplete profile can have ended too
    if (status === 'ended' && !withEnded) continue;
    for (const s of x.profile?.supervisors || []) {
      if (!me.is_admin && s.id !== me.id) continue;
      const key = s.id ? 'u' + s.id : 'x' + s.name.toLowerCase();
      if (!groups.has(key)) groups.set(key, {id: s.id, name: s.name, people: []});
      groups.get(key).people.push({...x, status});
    }
  }
  for (const g of groups.values()) g.people.sort((a, b) => byRole(a.profile?.role, b.profile?.role) || byEndDesc(a.profile, b.profile)
    || a.name.localeCompare(b.name));
  return [...groups.values()].sort((a, b) => (!a.id - !b.id) || a.name.localeCompare(b.name));
}
function renderSupervision() {
  const q = profileParam('sq').toLowerCase();
  const byId = new Map(profileList.map(x => [x.id, x]));
  const groups = supervisionGroups().map(g => ({...g, people: g.people.filter(x => !q || [g.name, x.name, x.profile?.work || '', ...x.projects.map(p => p.name)].join(' ').toLowerCase().includes(q))}))
    .filter(g => g.people.length);
  const people = new Set(groups.flatMap(g => g.people.map(x => x.id)));
  $('supervisionCount').textContent = `${groups.length} ${groups.length === 1 ? 'supervisor' : 'supervisors'} · ${people.size} ${people.size === 1 ? 'person' : 'people'}`;
  const folded = new Set(profileParam('fold').split(',').filter(Boolean));
  const month = d => { const t = new Date(d + 'T00:00:00Z'); return isNaN(t) ? d : t.toLocaleDateString('en-GB', {month: 'short', year: 'numeric', timeZone: 'UTC'}); };
  $('supervisionGroups').innerHTML = groups.map(g => {
    const own = g.id && byId.get(g.id)?.profile, key = g.id ? 'u' + g.id : 'x' + g.name.toLowerCase(), shut = folded.has(key);
    const sub = g.id ? [own?.role, own?.department].filter(Boolean).map(esc).join(' · ') : 'External supervisor';
    return `<tr class="sup" data-fold="${esc(key)}" aria-expanded="${!shut}" title="Click to ${shut ? 'show' : 'fold'} the people of ${esc(g.name)}"><td colspan="5"><span class="fold" aria-hidden="true">${shut ? '▸' : '▾'}</span>
        <span class="sup-name">${g.id ? `<a href="/people/${g.id}">${esc(g.name)}</a>` : esc(g.name)}</span>
        <span class="mute"> · ${sub ? sub + ' · ' : ''}${g.people.length} ${g.people.length === 1 ? 'person' : 'people'}</span></td></tr>`
      + (shut ? '' : g.people.map(x => `<tr class="member"><td title="${esc([x.name, x.profile?.work].filter(Boolean).join(': '))}"><a href="/people/${x.id}">${esc(x.name)}</a></td>
        <td title="${esc(x.profile?.role || '')}">${esc(x.profile?.role || '')}</td>
        <td class="${x.status === 'ended' || x.status === 'soon' ? 'end-' + x.status : ''}" title="${esc(x.profile?.end_date || '')}${x.status === 'ended' ? ' (ended)' : x.status === 'soon' ? ' (within 3 months)' : ''}">${x.profile?.indefinite ? 'Indefinite' : esc(month(x.profile?.end_date || ''))}</td>
        <td title="${esc(x.profile?.work || '')}">${esc(x.profile?.work || '')}</td>
        <td class="projects" title="${esc(x.projects.map(p => p.name).join(', '))}">${x.projects.slice(0, 3).map(p => `<a class="chip" href="/projects/${p.id}">${esc(p.name)}</a>`).join('')}${x.projects.length > 3 ? `<span class="mute">+${x.projects.length - 3} more</span>` : ''}${x.projects.length ? '' : '<span class="mute">—</span>'}</td></tr>`).join(''));
  }).join('') || '<tr><td colspan="5" class="mute">No matching people.</td></tr>';
  $('supervisionGroups').onclick = e => {
    const row = e.target.closest('tr.sup');
    if (!row || e.target.closest('a')) return;
    const set = new Set(profileParam('fold').split(',').filter(Boolean)), k = row.dataset.fold;
    if (set.has(k)) set.delete(k); else set.add(k);
    profileState('fold', [...set].join(','));
  };
}
