// The Authorisations table and its dialog.
const AUTH_CATEGORIES = ['national', 'specific', 'luc'];
const today = () => Times.today();
function renderAuthorisations() {
  const admin = isAdmin();
  const expired = authorisations.filter(a => a.valid_until && a.valid_until < today());
  const shown = $('showExpired').checked ? authorisations : authorisations.filter(a => !expired.includes(a));
  $('showExpiredLabel').hidden = !expired.length;
  $('addAuthorisationButton').hidden = !admin;
  $('authorisationCount').textContent = shown.length === authorisations.length ? String(authorisations.length) : `${shown.length} of ${authorisations.length}`;
  const used = a => {
    const u = a.used || {}, parts = [[u.flights, 'flight'], [u.paper_records, 'paper record'], [u.projects, 'project'], [u.locations, 'location'], [u.planned_slots, 'planned slot']]
      .filter(([n]) => n).map(([n, w]) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`);
    return parts.join(' · ') || '—';
  };
  $('authorisationHead').innerHTML = `<tr><th>Name / number</th><th>Category</th><th>Holder</th><th>Valid</th><th title="The qualification types needed to choose it in Plan flight and Edit flight">Who may choose</th>`
    + '<th class="wide-only" title="Where it is set by hand on flights, paper records, projects, locations or planned slots; flights that get it by date are not counted">Used by</th></tr>';
  $('authorisationRows').innerHTML = shown.map(a => {
    const name = a.link && /^https?:\/\//.test(a.link) ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">${esc(a.name)}</a>` : esc(a.name);
    const valid = a.valid_from || a.valid_until ? `${esc(a.valid_from || '…')} – ${a.valid_until ? esc(a.valid_until) : 'now'}` : '<span class="mute">Always</span>';
    return `<tr${admin ? ` data-id="${a.id}" title="Click to change"` : ''}${expired.includes(a) ? ' class="mute"' : ''}>
      <td title="${esc([a.name, a.note, a.link].filter(Boolean).join(' · '))}">${name}${a.exemption ? '<span class="tag exemption" title="Only applies where it is set; never by date">exemption</span>' : ''}</td>
      <td><span class="cat">${esc(CATEGORY_LABELS[a.category] || a.category)}</span></td>
      <td>${esc(operators.find(o => o.id === a.operator_id)?.name || 'Our own operator')}</td><td>${valid}</td>
      <td title="${esc((a.qualification_types || []).map(typeName).join(' or ') || 'Everyone')}">${whoText(a.qualification_types)}</td>
      <td class="mute wide-only">${used(a)}</td></tr>`;
  }).join('') || `<tr><td colspan="6" class="mute">${authorisations.length ? 'Only expired authorisations; tick Show expired.' : 'No authorisations yet.'}</td></tr>`;
  openRows($('authorisationRows'), admin ? openAuthorisation : null);
  window.fitColumns($('authorisationRows').closest('table'), {grow: {2: 1, 4: 1}, primary: [0]});
}
function openAuthorisation(id) {
  const a = authorisations.find(x => x.id === id) || {category: 'specific'};
  const holder = '<option value="">Our own operator</option>' + operators.map(o => `<option value="${o.id}"${o.id === a.operator_id ? ' selected' : ''}>${esc(operatorLabel(o))}</option>`).join('');
  editDialog(id ? `Edit authorisation ${a.name}` : 'Add authorisation', '', `<div class="edit-grid">
    ${field('name', 'Name / number', `<input name="name" required maxlength="80" value="${esc(a.name || '')}">`)}
    ${field('category', 'Category', `<select name="category">${AUTH_CATEGORIES.map(k => `<option value="${k}"${k === a.category ? ' selected' : ''}>${CATEGORY_LABELS[k]}</option>`).join('')}</select>`)}
    ${field('operator_id', 'Holder', `<select name="operator_id">${holder}</select>`)}
    ${field('valid_from', 'Valid from', `<input type="date" name="valid_from" value="${esc(a.valid_from || '')}">`)}
    ${field('valid_until', 'Valid until', `<input type="date" name="valid_until" value="${esc(a.valid_until || '')}">`)}
    <label title="Only where it is set on a flight, project or location; never by date"><input type="checkbox" name="exemption"${a.exemption ? ' checked' : ''}> Exemption</label>
    ${field('link', 'Link', `<input name="link" maxlength="500" value="${esc(a.link || '')}">`, true)}
    ${field('note', 'Note', `<input name="note" maxlength="400" value="${esc(a.note || '')}">`, true)}
    ${typeChecks(a.qualification_types || [])}</div>`, async out => {
    const body = Object.fromEntries(['name', 'category', 'operator_id', 'valid_from', 'valid_until', 'link', 'note'].map(k => [k, val(k).value]));
    body.operator_id = body.operator_id ? +body.operator_id : null;
    body.exemption = val('exemption').checked;
    body.qualification_types = checkedTypes();
    if (id && ['name', 'category', 'valid_from', 'valid_until', 'link', 'note'].every(k => (a[k] || '') === body[k])
        && (a.operator_id ?? null) === body.operator_id && !!a.exemption === body.exemption
        && sameTypes(a.qualification_types, body.qualification_types)) return 0;  // nothing changed
    return await call(id ? 'PUT' : 'POST', id ? `/api/admin/authorisations/${id}` : '/api/admin/authorisations', body, out('name')) ? 0 : 1;
  }, null, id && (() => deleteItem('authorisation', a, `/api/admin/authorisations/${id}`)));
}
$('showExpired').onchange = () => { window.viewState.save(true); renderAuthorisations(); };
