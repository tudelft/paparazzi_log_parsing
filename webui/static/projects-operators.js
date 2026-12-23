// The Operators table and its dialog, and the table of external crew.
const countryName = code => (countries.find(c => c[0] === code) || [])[1] || code || '';
const countryOptions = selected => '<option value="">—</option>' + countries.map(([code, name]) =>
  `<option value="${code}"${code === selected ? ' selected' : ''}>${esc(code)} · ${esc(name)}</option>`).join('');
function renderOperators() {
  const admin = isAdmin();
  $('addOperatorButton').hidden = !me;  // anyone adds a partner's operator; only admins change or mark our own
  $('operatorCount').textContent = String(operators.length);
  $('operatorHead').innerHTML = `<tr><th>Name</th><th>Registration number</th><th>Country</th><th>Own</th><th title="The qualification types needed to choose it in Plan flight and Edit flight">Who may choose</th></tr>`;
  $('operatorRows').innerHTML = operators.map(o => `<tr${admin ? ` data-id="${o.id}" title="Click to change"` : ''}>
    <td title="${esc([o.name, o.note].filter(Boolean).join(' · '))}">${esc(o.name)}</td>
    <td class="mono" title="${esc(o.registration || '')}">${esc(o.registration || '')}</td><td title="${esc(countryName(o.country))}">${esc(o.country || '')}</td>
    <td>${o.own ? '<span class="cat">Own operator</span>' : ''}</td>
    <td title="${esc(o.own ? 'Everyone' : (o.qualification_types || []).map(typeName).join(' or ') || 'Everyone')}">${o.own ? '<span class="mute">Everyone</span>' : whoText(o.qualification_types)}</td></tr>`).join('')
    || `<tr><td colspan="5" class="mute">No operators yet${admin ? '. Add our own operator registration first.' : '.'}</td></tr>`;
  openRows($('operatorRows'), admin ? openOperator : null);
  window.fitColumns($('operatorRows').closest('table'), {grow: {0: 1, 4: 1}, primary: [0]});
  // external crew (admins): the operator each flies for, set through the selection bar
  const crew = users.filter(u => u.is_external && u.is_active);
  $('crewOperators').hidden = !admin || !crew.length;
  const unset = crew.filter(u => !u.operator_id).length;
  $('crewCount').textContent = `· ${crew.length}${unset ? ` (${unset} not set)` : ''}`;
  $('crewRows').innerHTML = crew.map(u => {
    const o = operators.find(x => x.id === u.operator_id);
    return `<tr data-id="${u.id}" title="Click to set the operator"><td><a href="/people/${u.id}">${esc(u.display_name || u.username)}</a></td>
      <td>${o ? esc(operatorLabel(o)) : '<span class="warn">Not set</span>'}</td></tr>`;
  }).join('');
  openRows($('crewRows'), openCrewOperator);
}
function openOperator(id) {
  const o = operators.find(x => x.id === id) || {};
  const admin = isAdmin();
  editDialog(id ? `Edit operator ${o.name}` : 'Add operator', id ? '' : 'The UAS operator registration of a partner (or, for administrators, our own).', `<div class="edit-grid">
    ${field('name', 'Name', `<input name="name" required maxlength="80" value="${esc(o.name || '')}">`)}
    ${field('registration', 'Registration number', `<input name="registration" maxlength="40" value="${esc(o.registration || '')}">`)}
    ${field('country', 'Country', `<select name="country">${countryOptions(o.country || '')}</select>`)}
    ${admin ? `<label title="Our own registration: the default for every flight"><input type="checkbox" name="own"${o.own ? ' checked' : ''}> Our own operator</label>` : ''}
    ${field('note', 'Note', `<input name="note" maxlength="400" placeholder="e.g. authorisation flown under" value="${esc(o.note || '')}">`, true)}
    ${admin && !o.own ? typeChecks(o.qualification_types || []) : ''}</div>`, async out => {
    const body = {name: val('name').value, registration: val('registration').value, country: val('country').value, note: val('note').value};
    if (admin) body.own = val('own').checked;
    if (admin && !o.own) body.qualification_types = checkedTypes();
    if (id && ['name', 'registration', 'country', 'note'].every(k => (o[k] || '') === body[k]) && !!o.own === body.own
        && (!('qualification_types' in body) || sameTypes(o.qualification_types, body.qualification_types))) return 0;
    return await call(id ? 'PUT' : 'POST', id ? `/api/admin/operators/${id}` : '/api/operators', body, out('name')) ? 0 : 1;
  }, null, id && admin && (() => deleteItem('operator', o, `/api/admin/operators/${id}`)));
}
