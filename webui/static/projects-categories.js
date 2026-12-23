// The Categories table and its dialog.
const PIC_CHECKED = ['open', 'specific', 'luc'];  // as categories.PIC_CHECKED
function renderCategories() {
  const admin = isAdmin();
  const picText = ids => ids?.length ? esc(ids.map(typeName).join(' or ')) : '<span class="mute">Not checked</span>';
  $('categoryRows').innerHTML = Object.entries(CATEGORY_LABELS).map(([key, label]) =>
    `<tr${admin ? ` data-key="${key}" title="${key === 'open' ? 'Click to change what the PIC needs' : 'Click to change who may choose it'}"` : ''} style="${admin ? 'cursor:pointer' : ''}"><td><span class="cat">${esc(label)}</span>${key === 'open' ? ' <span class="mute">default</span>' : ''}</td>
      <td>${key === 'open' ? whoText() : whoText(categoryRules[key])}</td><td>${PIC_CHECKED.includes(key) ? picText(categoryRules[key]) : '<span class="mute">—</span>'}</td></tr>`).join('');
  $('categoryRows').onclick = e => { const tr = e.target.closest('tr[data-key]'); if (tr && admin) openCategory(tr.dataset.key); };
}
function openCategory(key) {
  const open = key === 'open';
  editDialog(open ? 'PIC qualification for OPEN' : `Who may choose ${CATEGORY_LABELS[key]}`,
    open ? 'Everyone may choose OPEN. Flights whose PIC had none of these on the day of the flight are marked (check).'
      : 'In Plan flight and Edit flight (administrators always may). Each authorisation of this category also needs this.'
        + (PIC_CHECKED.includes(key) ? ' Flights whose PIC had none of these on the day of the flight are marked (check).' : ''),
    open ? typeChecks(categoryRules[key] || [], 'PIC needs one of', 'valid on the day of the flight; none ticked: not checked')
      : typeChecks(categoryRules[key] || []), async out => {
      const types = checkedTypes();
      if (sameTypes(types, categoryRules[key])) return 0;
      return await call('PUT', `/api/admin/categories/${key}`, {qualification_types: types}, out('qualification_types')) ? 0 : 1;
    });
}
