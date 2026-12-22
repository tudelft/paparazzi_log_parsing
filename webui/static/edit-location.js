// The Edit location dialog (administrators): name, country, operator, category, boundary (Edit boundary…), 3D model,
// indoors and modules' fields (e.g. the agenda's booking settings). Also names a new location drawn on the map.
// Modules' fields read the ids of these fields and call syncFields when they change.
// From edit-*.js: EditServer, EditFrame, EditLocationActions, EditLocationModel.
window.EditLocation = (() => {
  const $ = id => document.getElementById(id);
  const OPERATOR_HELP = 'A site that runs its own operation, such as a test centre: flights here are under that '
    + 'operator unless set otherwise';
  const CATEGORY_HELP = 'The rules flights here are flown under, e.g. SPECIFIC with the authorisation a site needs, '
    + 'unless the flight or its project says otherwise';

  window.syncFields = () => Modules.call('locations.sync');

  async function readAll() {
    const [user, data, {operators}, {authorisations}] = await Promise.all([
      EditServer.user(),
      EditServer.read('/api/places'),
      EditServer.read('/api/operators'),
      EditServer.read('/api/authorisations'),
    ]);
    if (!user.is_admin) throw new Error('Only administrators edit locations.');
    return {data, countries: data.countries || [], operators: operators || [], authorisations: authorisations || []};
  }

  // ---- The fields

  const optionHtml = (value, label, isSelected) =>
    `<option value="${value}"${isSelected ? ' selected' : ''}>${label}</option>`;

  function countryField(place, countries) {
    const options = countries.map(([code, name]) =>
      optionHtml(code, `${esc(code)} · ${esc(name)}`, code === (place.country || '')));
    return `<label class="field">Country
      <select id="placeCountrySet"><option value="">—</option>${options.join('')}</select></label>`;
  }

  function operatorField(place, operators) {
    const options = operators.map(operator =>
      optionHtml(operator.id, esc(operatorLabel(operator)), operator.id === place.operator_id));
    return `<label class="field" title="${esc(OPERATOR_HELP)}">Operator
      <select id="placeOperator"><option value="">No preference: the project's, else our own</option>
        ${options.join('')}</select></label>`;
  }

  const categoryField = (place, authorisations) => `<label class="field" title="${esc(CATEGORY_HELP)}">Category
    <select id="placeCategory"><option value="">No preference: the project's, else OPEN</option>
      ${categoryOptions(authorisations, categoryValue(place))}</select></label>`;

  const distanceText = metres =>
    metres >= 1000 ? `${Number((metres / 1000).toFixed(1))} km` : `${Math.round(metres)} m`;

  function shapeText(shape) {
    if (shape?.type === 'circle') return `Circle · ${distanceText(shape.radius_m)} radius`;
    if (shape?.type === 'polygon') return `Polygon · ${shape.points.length} corners`;
    return '';
  }

  const boundaryField = place => `<div class="field">Boundary
    <span class="boundary-row"><span>${esc(shapeText(place.shape))}</span>
      <button type="button" class="sec" id="placeBoundaryEdit" title="Unsaved changes in this dialog are not kept"
        >${esc(EditLocationActions.boundaryLabel(place))}</button></span></div>`;

  // model: from EditLocationModel, none for a new location
  const fieldsHtml = (place, model, {countries, operators, authorisations}) => `
    <div style="display:grid;grid-template-columns:minmax(0,1fr);gap:10px">
      <label class="field">Name
        <input id="placeName" maxlength="80" required value="${esc(place.name || '')}"></label>
      <label class="field">Short name (optional, for tables)
        <input id="placeShortName" maxlength="20" value="${esc(place.short_name || '')}"></label>
      ${countryField(place, countries)}
      ${operatorField(place, operators)}
      ${categoryField(place, authorisations)}
      ${model ? boundaryField(place) + model.fieldsHtml() : ''}
      <label><input type="checkbox" id="placeIndoor"${place.indoor ? ' checked' : ''} onchange="syncFields()">
        Indoors <span class="mute">(flights here count as indoor)</span></label>
      ${Modules.html('locations.fields')}
    </div>`;

  // ---- Save

  function values() {
    const operator = $('placeOperator').value;
    return {
      name: $('placeName').value.trim(),
      short_name: $('placeShortName').value.trim() || null,
      indoor: $('placeIndoor').checked,
      operator_id: operator ? Number(operator) : null,
      country: $('placeCountrySet').value || null,
      category: $('placeCategory').value,
      ...Object.assign({}, ...Modules.call('locations.values')),
    };
  }

  // Everything of a new location, otherwise only what changed; before and now are values()
  function changedFields(before, now, isNew) {
    const body = {};
    for (const key of ['name', 'short_name', 'indoor', 'operator_id', 'country']) {
      if (isNew || now[key] !== before[key]) body[key] = now[key];
    }
    if (isNew || now.category !== before.category) Object.assign(body, categoryChoice(now.category));
    return Object.assign(body, ...Modules.call('locations.save', now, before, isNew));
  }

  // The answer, or null when it failed: the error shows in the dialog and in modules' fields
  async function send(method, url, body) {
    const response = await fetch(url, {
      method,
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    });
    if (response.ok) return response;
    const error = await EditServer.errorText(response, 'Could not save.');
    $('edError').textContent = error;
    Modules.call('locations.save_error', error);
    return null;
  }

  // These save functions give the number of changes that failed: the dialog stays open unless it is 0.
  async function saveNew(place, body, options) {
    const response = await send('POST', '/api/admin/places', {...body, shape: place.shape});
    if (!response) return 1;
    const {id} = await response.json().catch(() => ({}));
    EditFrame.notify(options, 'saved', id);
    return 0;
  }

  async function saveExisting(place, model, body, options) {
    const modelSaving = model.save();  // the 3D model first
    if (modelSaving && !await modelSaving) return 1;
    const hasChanges = Object.keys(body).length > 0;
    const isSaved = !hasChanges || !!await send('PUT', '/api/admin/places/' + place.id, body);
    if (modelSaving || (hasChanges && isSaved)) EditFrame.notify(options, 'saved');
    return isSaved ? 0 : 1;
  }

  // ---- The dialog

  // id null: a new location with options.shape
  async function open(id, options) {
    const all = await readAll();
    const isNew = id == null;
    const place = isNew ? {shape: options.shape} : all.data.places.find(other => other.id === id);
    if (!place) throw new Error('No such location.');
    EditLocationActions.setContext(all.data, place);
    const model = isNew ? null : EditLocationModel.create(place);
    let before = null;  // the values when the dialog opened

    function editBoundary() {
      $('edDialog').close();
      EditLocationActions.editBoundary(place, options);
    }

    EditFrame.open({
      title: isNew ? 'New location' : `Edit location ${place.name}`,
      fields: fieldsHtml(place, model, all),
      focus: options.focus || 'placeName',
      actions: isNew ? [] : EditLocationActions.forDialog(place, options),
      closed: () => EditFrame.notify(options, 'closed'),
      attach() {
        if (!isNew) {
          $('placeBoundaryEdit').onclick = editBoundary;
          model.attach();
        }
        Modules.call('locations.open', place, isNew ? {kind: 'new'} : {kind: 'rename', id});
        window.syncFields();
        before = values();
      },
      async save(errorAt) {
        const now = values();
        if (!now.name) {
          errorAt('name').textContent = 'A name is required.';
          return 1;
        }
        const body = changedFields(before, now, isNew);
        return isNew ? saveNew(place, body, options) : saveExisting(place, model, body, options);
      },
    });
  }

  return {actions: EditLocationActions.forRow, open};
})();
