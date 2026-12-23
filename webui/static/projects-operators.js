// The Operators table and its dialog: the UAS operator registrations flights are flown under. Administrators click a
// row to change or delete one.
// From projects-state.js: ProjectsState, $. From projects-dialog.js: ProjectsDialog. From projects-types.js:
// ProjectsTypes. From the theme: esc, fitColumns.
window.ProjectsOperators = (() => {
  const state = ProjectsState;
  const {fieldHtml, optionHtml} = ProjectsDialog;

  // ---- The table

  const HEAD = `<tr>
    <th>Name</th>
    <th>Registration number</th>
    <th>Country</th>
    <th>Own</th>
    <th title="The qualification types needed to choose it in Plan flight and Edit flight">Who may choose</th>
  </tr>`;

  function countryName(code) {
    const [, name] = state.countries.find(([countryCode]) => countryCode === code) || [];
    return name || code || '';
  }

  function rowHtml({id, name, registration, country, own, note, qualification_types: types}) {
    const who = own ? [] : types;  // everyone may choose our own operator
    return `<tr${state.isAdmin() ? ` data-id="${id}" title="Click to change"` : ''}>
      <td title="${esc([name, note].filter(Boolean).join(' · '))}">${esc(name)}</td>
      <td class="mono" title="${esc(registration || '')}">${esc(registration || '')}</td>
      <td title="${esc(countryName(country))}">${esc(country || '')}</td>
      <td>${own ? '<span class="cat">Own operator</span>' : ''}</td>
      <td title="${esc(ProjectsTypes.whoText(who))}">${ProjectsTypes.whoHtml(who)}</td>
    </tr>`;
  }

  function emptyText() {
    if (!state.hasOperators) return 'Could not be loaded.';
    return state.isAdmin() ? 'No operators yet. Add our own operator registration first.' : 'No operators yet.';
  }

  function emptyHtml() {
    return `<tr><td colspan="5" class="mute">${emptyText()}</td></tr>`;
  }

  function render() {
    // anyone adds a partner's; only administrators change or mark our own
    $('addOperatorButton').hidden = !state.hasOperators;
    $('operatorCount').textContent = state.hasOperators ? String(state.operators.length) : '';
    $('operatorHead').innerHTML = HEAD;
    const body = $('operatorRows');
    body.innerHTML = state.operators.map(rowHtml).join('') || emptyHtml();
    ProjectsDialog.onRowClick(body, state.isAdmin() ? open : null);
    window.fitColumns(body.closest('table'), {grow: {0: 1, 4: 1}, primary: [0]});  // Name and Who may choose
  }

  // ---- The dialog

  const NEW_INTRO = 'The UAS operator registration of a partner (or, for administrators, our own).';
  const TEXT_FIELDS = ['name', 'registration', 'country', 'note'];

  function countryOptions(selected) {
    const options = state.countries.map(([code, name]) => optionHtml(code, `${esc(code)} · ${esc(name)}`, selected));
    return `<option value="">—</option>${options.join('')}`;
  }

  // Our own operator has no types: everyone may choose it
  const hasTypes = operator => state.isAdmin() && !operator.own;

  function fieldsHtml(operator) {
    const {name, registration, country, own, note, qualification_types: types} = operator;
    const inputHtml = (field, value, attributes) => `<input name="${field}" ${attributes} value="${esc(value || '')}">`;
    const ownHtml = `<label title="Our own registration: the default for every flight">
      <input type="checkbox" name="own"${own ? ' checked' : ''}> Our own operator</label>`;
    return `<div class="edit-grid">
      ${fieldHtml('name', 'Name', inputHtml('name', name, 'required maxlength="80"'))}
      ${fieldHtml('registration', 'Registration number', inputHtml('registration', registration, 'maxlength="40"'))}
      ${fieldHtml('country', 'Country', `<select name="country">${countryOptions(country)}</select>`)}
      ${state.isAdmin() ? ownHtml : ''}
      ${fieldHtml('note', 'Note',
        inputHtml('note', note, 'maxlength="400" placeholder="e.g. authorisation flown under"'), {isWide: true})}
      ${hasTypes(operator) ? ProjectsTypes.ticksHtml(types) : ''}
    </div>`;
  }

  function enteredValues(operator) {
    const entered = Object.fromEntries(TEXT_FIELDS.map(name => [name, ProjectsDialog.control(name).value]));
    if (state.isAdmin()) entered.own = ProjectsDialog.control('own').checked;
    if (hasTypes(operator)) entered.qualification_types = ProjectsTypes.ticked();
    return entered;
  }

  function isUnchanged(operator, entered) {
    const hasSameTypes = !entered.qualification_types
      || ProjectsTypes.isSame(operator.qualification_types, entered.qualification_types);
    return TEXT_FIELDS.every(name => (operator[name] || '') === entered[name])
      && !!operator.own === entered.own
      && hasSameTypes;
  }

  // id null: a new one
  function open(id) {
    const operator = state.operators.find(item => item.id === id) || {};
    const url = `/api/admin/operators/${id}`;
    async function save(errorOf) {
      const entered = enteredValues(operator);
      if (id && isUnchanged(operator, entered)) return true;
      return state.send(id ? 'PUT' : 'POST', id ? url : '/api/operators', entered, errorOf('name'));
    }
    const mayDelete = id && state.isAdmin();
    ProjectsDialog.open({
      title: id ? `Edit operator ${operator.name}` : 'Add operator',
      intro: id ? '' : NEW_INTRO,
      fieldsHtml: fieldsHtml(operator),
      save,
      remove: mayDelete ? () => ProjectsDialog.confirmDelete('operator', operator, url) : null,
    });
  }

  return {open, render};
})();
