// The Authorisations table and its dialog: the rules a flight can be flown under within a category. Administrators add
// them and click a row to change or delete one.
// From projects-state.js: ProjectsState, $. From projects-dialog.js: ProjectsDialog. From projects-types.js:
// ProjectsTypes. From the theme: CATEGORY_LABELS, esc, fitColumns, operatorLabel, Times.
window.ProjectsAuthorisations = (() => {
  const state = ProjectsState;
  const {fieldHtml, optionHtml} = ProjectsDialog;

  const CATEGORIES = ['national', 'specific', 'luc'];  // those that can have one

  // ---- The table

  const USED_HELP = 'Where it is set by hand on flights, paper records, projects, locations or planned slots; flights '
    + 'that get it by date are not counted';
  const HEAD = `<tr>
    <th>Name / number</th>
    <th>Category</th>
    <th>Holder</th>
    <th>Valid</th>
    <th title="The qualification types needed to choose it in Plan flight and Edit flight">Who may choose</th>
    <th class="wide-only" title="${USED_HELP}">Used by</th>
  </tr>`;

  const isExpired = authorisation => !!authorisation.valid_until && authorisation.valid_until < Times.today();

  function nameHtml({name, link, exemption}) {
    const isWebLink = /^https?:\/\//.test(link || '');
    const tag = '<span class="tag exemption" title="Only applies where it is set; never by date">exemption</span>';
    return (isWebLink ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(name)}</a>` : esc(name))
      + (exemption ? tag : '');
  }

  function validHtml({valid_from: from, valid_until: until}) {
    if (!from && !until) return '<span class="mute">Always</span>';
    return `${esc(from || '…')} – ${esc(until || 'now')}`;
  }

  // '3 flights · 1 project'
  function usedText(authorisation) {
    const used = authorisation.used || {};
    const counts = [
      [used.flights, 'flight'],
      [used.paper_records, 'paper record'],
      [used.projects, 'project'],
      [used.locations, 'location'],
      [used.planned_slots, 'planned slot'],
    ];
    return counts.filter(([count]) => count)
      .map(([count, what]) => `${count.toLocaleString()} ${what}${count === 1 ? '' : 's'}`)
      .join(' · ') || '—';
  }

  function rowHtml(authorisation) {
    const {id, name, note, link, category, operator_id: holderId, qualification_types: types} = authorisation;
    const holder = state.operators.find(operator => operator.id === holderId);
    return `<tr${state.isAdmin() ? ` data-id="${id}" title="Click to change"` : ''}${
      isExpired(authorisation) ? ' class="mute"' : ''}>
      <td title="${esc([name, note, link].filter(Boolean).join(' · '))}">${nameHtml(authorisation)}</td>
      <td><span class="cat">${esc(CATEGORY_LABELS[category] || category)}</span></td>
      <td>${esc(holder?.name || 'Our own operator')}</td>
      <td>${validHtml(authorisation)}</td>
      <td title="${esc(ProjectsTypes.whoText(types))}">${ProjectsTypes.whoHtml(types)}</td>
      <td class="mute wide-only">${usedText(authorisation)}</td>
    </tr>`;
  }

  // The holders and qualification types come with the operators
  const isLoaded = () => state.hasAuthorisations && state.hasOperators;

  function emptyText() {
    if (!isLoaded()) return 'Could not be loaded.';
    return state.authorisations.length ? 'Only expired authorisations; tick Show expired.' : 'No authorisations yet.';
  }

  function emptyHtml() {
    return `<tr><td colspan="6" class="mute">${emptyText()}</td></tr>`;
  }

  function countText(shownCount, allCount) {
    if (!isLoaded()) return '';
    return shownCount === allCount ? String(allCount) : `${shownCount} of ${allCount}`;
  }

  function render() {
    const all = isLoaded() ? state.authorisations : [];
    const shown = $('showExpired').checked ? all : all.filter(authorisation => !isExpired(authorisation));
    $('showExpiredLabel').hidden = !all.some(isExpired);
    $('addAuthorisationButton').hidden = !state.isAdmin() || !isLoaded();
    $('authorisationCount').textContent = countText(shown.length, all.length);
    $('authorisationHead').innerHTML = HEAD;
    const body = $('authorisationRows');
    body.innerHTML = shown.map(rowHtml).join('') || emptyHtml();
    ProjectsDialog.onRowClick(body, state.isAdmin() ? open : null);
    window.fitColumns(body.closest('table'), {grow: {2: 1, 4: 1}, primary: [0]});  // Holder and Who may choose
  }

  $('showExpired').onchange = () => {
    state.saveUrl(true);
    render();
  };

  // ---- The dialog

  const TEXT_FIELDS = ['name', 'category', 'valid_from', 'valid_until', 'link', 'note'];

  function fieldsHtml(authorisation) {
    const {name, category, valid_from: from, valid_until: until, exemption, link, note} = authorisation;
    const categories = CATEGORIES.map(key => optionHtml(key, CATEGORY_LABELS[key], category));
    const holders = state.operators.map(operator =>
      optionHtml(operator.id, esc(operatorLabel(operator)), authorisation.operator_id));
    const inputHtml = (field, value, attributes) => `<input name="${field}" ${attributes} value="${esc(value || '')}">`;
    return `<div class="edit-grid">
      ${fieldHtml('name', 'Name / number', inputHtml('name', name, 'required maxlength="80"'))}
      ${fieldHtml('category', 'Category', `<select name="category">${categories.join('')}</select>`)}
      ${fieldHtml('operator_id', 'Holder',
        `<select name="operator_id"><option value="">Our own operator</option>${holders.join('')}</select>`)}
      ${fieldHtml('valid_from', 'Valid from', inputHtml('valid_from', from, 'type="date"'))}
      ${fieldHtml('valid_until', 'Valid until', inputHtml('valid_until', until, 'type="date"'))}
      <label title="Only where it is set on a flight, project or location; never by date">
        <input type="checkbox" name="exemption"${exemption ? ' checked' : ''}> Exemption</label>
      ${fieldHtml('link', 'Link', inputHtml('link', link, 'maxlength="500"'), {isWide: true})}
      ${fieldHtml('note', 'Note', inputHtml('note', note, 'maxlength="400"'), {isWide: true})}
      ${ProjectsTypes.ticksHtml(authorisation.qualification_types)}
    </div>`;
  }

  function enteredValues() {
    const valueOf = name => ProjectsDialog.control(name).value;
    return {
      ...Object.fromEntries(TEXT_FIELDS.map(name => [name, valueOf(name)])),
      operator_id: Number(valueOf('operator_id')) || null,
      exemption: ProjectsDialog.control('exemption').checked,
      qualification_types: ProjectsTypes.ticked(),
    };
  }

  function isUnchanged(authorisation, entered) {
    return TEXT_FIELDS.every(name => (authorisation[name] || '') === entered[name])
      && (authorisation.operator_id ?? null) === entered.operator_id
      && !!authorisation.exemption === entered.exemption
      && ProjectsTypes.isSame(authorisation.qualification_types, entered.qualification_types);
  }

  // id null: a new one
  function open(id) {
    const existing = state.authorisations.find(authorisation => authorisation.id === id);
    const authorisation = existing || {category: 'specific'};
    const url = id ? `/api/admin/authorisations/${id}` : '/api/admin/authorisations';
    async function save(errorOf) {
      const entered = enteredValues();
      if (id && isUnchanged(authorisation, entered)) return true;
      return state.send(id ? 'PUT' : 'POST', url, entered, errorOf('name'), errorOf);
    }
    ProjectsDialog.open({
      title: id ? `Edit authorisation ${authorisation.name}` : 'Add authorisation',
      fieldsHtml: fieldsHtml(authorisation),
      save,
      remove: id ? () => ProjectsDialog.confirmDelete('authorisation', authorisation, url) : null,
    });
  }

  // ---- The URL

  function restore(params) {
    $('showExpired').checked = params.get('expired') === '1';
  }

  function save(params) {
    window.viewState.set(params, 'expired', $('showExpired').checked ? '1' : '');
  }

  return {open, render, restore, save};
})();
