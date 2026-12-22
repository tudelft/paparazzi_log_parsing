// The Edit location dialog and its rare actions. From edit-*.js: EditServer, EditFrame.
window.EditLocation = (() => {
  const $ = id => document.getElementById(id);
  const {read, call, me, script, style} = EditServer;
  const {editDialog, actDialog, done} = EditFrame;
  // ---- Edit location (administrators): name, country, operator, category, indoors and modules' fields (e.g. the
  // agenda's booking settings) and its boundary (Edit boundary…, with a module also its flight area); ⋯: modules' items and
  // Delete location. A row on Locations has its own ⋯ with Edit boundary… and the same items (EditDialogs.more) ----
  let areaEditorLoad = null;
  // The window-filling boundary editor (area_editor.js) needs Leaflet and Leaflet.draw: loaded when first used.
  function areaEditor() {
    if (window.openAreaEditor && window.L?.Draw) return Promise.resolve();
    style('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css');
    style('https://unpkg.com/leaflet-draw@1.0.4/dist/leaflet.draw.css');
    return areaEditorLoad = areaEditorLoad || (async () => {
      if (!window.L) await script('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js');
      if (!window.L.Draw) await script('https://unpkg.com/leaflet-draw@1.0.4/dist/leaflet.draw.js');
      if (!window.openAreaEditor) await script('/area_editor.js');
    })();
  }
  // What modules' location hooks read: whether Outdoor operations are on, and the location in the dialog.
  const placeContext = {operations: false, place: null};
  window.syncFields = () => Modules.call('locations.sync');  // modules' fields call it when they change
  // A location's boundary editor (with a module also its flight area) and its rare actions: the dialog's ⋯ and the ⋯
  // of a row on Locations (EditDialogs.more). Both need what Edit location reads (placeContext for modules' hooks).
  const hasArea = p => !!Modules.first('locations.area', p);
  const boundaryLabel = p => hasArea(p) ? 'Edit boundary and flight area…' : 'Edit boundary…';
  async function editBoundary(p, opts) {
    const withArea = hasArea(p);
    try { await areaEditor(); } catch (e) { actDialog('Edit boundary', `<p style="margin:0">${esc(e.message)}</p>`, 'Close', async () => true); return; }
    openAreaEditor({title: (withArea ? 'Boundary and flight area · ' : 'Boundary · ') + p.name, boundary: p.shape,
      points: p.flight_area, editBoundary: true, editArea: withArea, areaRequired: false,
      onSave: async (area, shape) => {
        const ok = await call('PUT', '/api/admin/places/' + p.id, withArea ? {shape, flight_area: area} : {shape}, null);
        if (!ok) actDialog('Edit boundary', '<p style="margin:0">Could not save the boundary.</p>', 'Close', async () => true);
        else done(opts, 'saved');
      }});
  }
  // [[label, run, danger]]; withBoundary: also Edit boundary… (the dialog shows it as a field instead)
  function locationMore(p, opts, withBoundary) {
    const ctx = {reload: () => done(opts, 'saved'), confirm: actDialog, place: p};
    return [
      ...(withBoundary ? [[boundaryLabel(p), () => editBoundary(p, opts)]] : []),
      ...Modules.call('locations.more', p, ctx).flat().filter(Boolean),
      ['Delete location…', () => actDialog('Delete location', `<p style="margin:0">Delete <b>${esc(p.name)}</b>? Takeoffs and landings inside it no longer show its name; the flights stay.</p>`,
        'Delete location', async out => {
          if (!await call('DELETE', '/api/admin/places/' + p.id, null, out)) return false;
          done(opts, 'deleted');
          return true;
        }, true), true],
    ];
  }
  // A location model's outline seen from above: [[east, north], ...] in metres (up axis turned up, scaled, not yet
  // turned by its heading), the convex hull of its shapes' corners (at most ~20000 per shape).
  function modelFootprint(template, up, scale) {
    const model = template.clone(true), root = new THREE.Group(), axis = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]}[up[1]];
    model.quaternion.setFromUnitVectors(new THREE.Vector3(...axis).multiplyScalar(up[0] === '-' ? -1 : 1), new THREE.Vector3(0, 1, 0));
    root.add(model);
    root.updateMatrixWorld(true);
    const points = [], v = new THREE.Vector3();
    model.traverse(o => {
      const pos = o.isMesh && o.geometry?.attributes?.position;
      if (!pos) return;
      for (let i = 0, step = Math.max(1, Math.floor(pos.count / 20000)); i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        points.push([v.x * scale, -v.z * scale]);
      }
    });
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = list => list.reduce((h, q) => {
      while (h.length > 1 && cross(h.at(-2), h.at(-1), q) <= 0) h.pop();
      h.push(q);
      return h;
    }, []);
    const lower = half(points), upper = half([...points].reverse());
    return [...lower.slice(0, -1), ...upper.slice(0, -1)];
  }
  const km = m => m >= 1000 ? `${+(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
  const shapeText = sh => !sh ? '' : sh.type === 'circle' ? `Circle · ${km(sh.radius_m)} radius`
    : sh.type === 'polygon' ? `Polygon · ${sh.points.length} corners` : '';
  async function openLocation(id, opts) {
    const [user, data, ops, auths] = await Promise.all([me(), read('/api/places'), read('/api/operators'), read('/api/authorisations')]);
    if (!user.is_admin) throw new Error('Only administrators edit locations.');
    const isNew = id == null;  // a new location: its shape was drawn on the Locations map
    const p = isNew ? {shape: opts.shape} : data.places.find(x => x.id === id);
    if (!p) throw new Error('No such location.');
    Object.assign(placeContext, {operations: !!data.operations, place: p});
    const operators = ops.operators || [], authorisations = auths.authorisations || [];
    const country = p.country || '', category = categoryValue(p);
    let was = null;
    const values = () => ({name: $('placeName').value.trim(), indoor: $('placeIndoor').checked,
      operator_id: $('placeOperator').value ? +$('placeOperator').value : null, country: $('placeCountrySet').value || null,
      category: $('placeCategory').value, ...Object.assign({}, ...Modules.call('locations.values'))});
    const more = isNew ? [] : [...locationMore(p, opts, false).slice(0, -1),
      ...(p.model ? [['Remove 3D model…', () => actDialog('Remove 3D model', `<p style="margin:0">Remove the 3D model <b>${esc(p.model.name || '')}</b> of ${esc(p.name)}? Flights here are drawn without it.</p>`,
        'Remove', async out => {
          if (!await call('DELETE', `/api/admin/places/${p.id}/model`, null, out)) return false;
          done(opts, 'saved');
          return true;
        }, true), true]] : []),
      ...locationMore(p, opts, false).slice(-1)];
    const model = {file: null, place: p.model ? {...p.model} : null};
    const placeNum = (key, label, unit, step, tip) => `<label class="field" title="${esc(tip)}">${label}<input type="number" id="pm_${key}" step="${step}" value="${model.place ? model.place[key] : ''}"${unit ? ` aria-label="${label} (${unit})"` : ''}></label>`;
    const placement = () => model.place && {up: $('pm_up').value, ...Object.fromEntries(['heading_deg', 'east_m', 'north_m', 'height_m', 'scale']
      .map(k => [k, +$('pm_' + k).value]))};
    window.edPlaceModel = input => {
      const f = input.files[0];
      if (!f) return;
      model.file = f;
      if (!model.place) model.place = {up: /\.glb$/i.test(f.name) ? '+y' : '+z', heading_deg: 0, east_m: 0, north_m: 0, height_m: 0, scale: 1};
      $('placeModelName').textContent = f.name;
      $('placeModelName').title = f.name;
      for (const [k, v] of Object.entries(model.place)) if ($('pm_' + k) && $('pm_' + k).value === '') $('pm_' + k).value = v;
      $('placeModelPlace').hidden = $('placeModelMap').hidden = false;
    };
    // Place on map…: the model's outline from above (its shapes' convex hull, with the up axis and scale typed here) on
    // the map; Done puts the position and heading into the fields, saved with the dialog.
    window.edPlaceModelMap = async () => {
      const error = msg => { $('edError').textContent = msg; };
      error('');
      let footprint;
      try {
        await areaEditor();
        if (!window.Model3d) await script('/model3d.js');
        await Model3d.three();
        const template = model.file ? await Model3d.parse(await model.file.arrayBuffer(), Model3d.formatOf(model.file.name)) : await Model3d.load(p.model);
        if (!template) throw new Error('The 3D model could not be read.');
        footprint = modelFootprint(template, $('pm_up').value, +$('pm_scale').value || 1);
      } catch (e) { error(e.message || 'The 3D model could not be read.'); return; }
      const sh = p.shape, centre = p.model ? [p.model.lat, p.model.lon] : sh.type === 'circle' ? sh.center
        : [0, 1].map(i => (Math.min(...sh.points.map(q => q[i])) + Math.max(...sh.points.map(q => q[i]))) / 2);
      const [lat, lon] = centre;
      openModelPlacer({title: `Place 3D model · ${p.name}`, centre, boundary: sh, footprint,
        aerial: lat > 50.7 && lat < 53.7 && lon > 3.2 && lon < 7.3,  // the aerial photo: the Netherlands only
        place: Object.fromEntries(['east_m', 'north_m', 'heading_deg'].map(k => [k, +$('pm_' + k).value || 0])),
        onSave: place => { for (const [k, v] of Object.entries(place)) $('pm_' + k).value = v; }});
    };
    window.edBoundary = () => { $('edDialog').close(); editBoundary(p, opts); };
    editDialog({
      title: isNew ? 'New location' : `Edit location ${p.name}`,
      fields: `<div style="display:grid;grid-template-columns:minmax(0,1fr);gap:10px">
        <label class="field">Name<input id="placeName" maxlength="80" required value="${esc(p.name || '')}"></label>
        <label class="field">Country<select id="placeCountrySet"><option value="">—</option>${(data.countries || []).map(([code, name]) =>
          `<option value="${code}"${code === country ? ' selected' : ''}>${esc(code)} · ${esc(name)}</option>`).join('')}</select></label>
        <label class="field" title="A site that runs its own operation, such as a test centre: flights here are under that operator unless set otherwise">Operator<select id="placeOperator"><option value="">No preference: the project's, else our own</option>${operators.map(o =>
          `<option value="${o.id}"${o.id === p.operator_id ? ' selected' : ''}>${esc(operatorLabel(o))}</option>`).join('')}</select></label>
        <label class="field" title="The rules flights here are flown under, e.g. SPECIFIC with the authorisation a site needs, unless the flight or its project says otherwise">Category<select id="placeCategory"><option value="">No preference: the project's, else OPEN</option>${categoryOptions(authorisations, category)}</select></label>
        ${isNew ? '' : `<div class="field">Boundary<span class="boundary-row"><span>${esc(shapeText(p.shape))}</span>
          <button type="button" class="sec" onclick="edBoundary()" title="Unsaved changes in this dialog are not kept">${esc(boundaryLabel(p))}</button></span></div>`}
        ${isNew ? '' : `<div class="field" title="Drawn in the 3D view of the flights here, around the centre of the location (GLB, STL or OBJ, at most 10 MB; in metres)">3D model<span class="boundary-row"><span id="placeModelName" class="model-name" title="${esc(p.model?.name || '')}">${esc(p.model?.name || 'None')}</span>
          <button type="button" class="sec" onclick="document.getElementById('placeModelFile').click()">${p.model ? 'Replace…' : 'Upload…'}</button>
          <button type="button" class="sec" id="placeModelMap" onclick="edPlaceModelMap()"${p.model ? '' : ' hidden'} title="Move and turn the model's outline on the map or aerial photo">Place on map…</button>
          <input type="file" id="placeModelFile" accept=".glb,.stl,.obj" hidden onchange="edPlaceModel(this)"></span></div>
        <div id="placeModelPlace" style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px"${p.model ? '' : ' hidden'}>
          <label class="field" title="The axis of the model that points up: +Y in glTF (GLB), mostly +Z in CAD and Gazebo">Up<select id="pm_up">${['+y', '+z', '-y', '-z', '+x', '-x'].map(a =>
            `<option${a === (model.place?.up || '+y') ? ' selected' : ''}>${a}</option>`).join('')}</select></label>
          ${placeNum('heading_deg', 'Heading °', 'degrees', 'any', 'Turned clockwise seen from above; 0: the model\'s +X points east')}
          ${placeNum('east_m', 'East m', 'metres', 'any', 'Moved east of the centre of the location')}
          ${placeNum('north_m', 'North m', 'metres', 'any', 'Moved north of the centre of the location')}
          ${placeNum('height_m', 'Up m', 'metres', 'any', 'Raised above the ground (the height of the first recorded position)')}
          ${placeNum('scale', 'Scale', '', 'any', 'Of the model\'s units to metres: 1 for metres, 0.001 for millimetres')}
        </div>`}
        <label><input type="checkbox" id="placeIndoor"${p.indoor ? ' checked' : ''} onchange="syncFields()"> Indoors <span class="mute">(flights here count as indoor)</span></label>
        ${Modules.html('locations.fields')}
      </div>`,
      focus: opts.focus || 'placeName',
      more,
      closed: () => done(opts, 'closed'),
      after() {
        Modules.call('locations.open', p, isNew ? {kind: 'new'} : {kind: 'rename', id});
        window.syncFields();
        was = values();
      },
      // a new location with everything; an existing one with only what changed (nothing sent when unchanged)
      async save(out) {
        const v = values();
        if (!v.name) { out('name').textContent = 'A name is required.'; return 1; }
        const body = {};
        for (const k of ['name', 'indoor', 'operator_id', 'country']) if (isNew || v[k] !== was[k]) body[k] = v[k];
        if (isNew || v.category !== was.category) Object.assign(body, categoryChoice(v.category));
        Object.assign(body, ...Modules.call('locations.save', v, was, isNew));  // what modules' fields changed
        const where = !isNew && placement();
        if (where && (model.file || Object.keys(where).some(k => where[k] !== p.model?.[k]))) {  // the 3D model first
          const form = new FormData();
          if (model.file) form.append('file', model.file);
          form.append('placement', JSON.stringify(where));
          const r = await fetch(`/api/admin/places/${id}/model`, {method: 'POST', body: form});
          if (!r.ok) { $('edError').textContent = (await r.json().catch(() => ({}))).error || 'Could not save the 3D model.'; return 1; }
          if (!Object.keys(body).length) { try { opts.saved?.(); } catch (e) { console.error(e); } return 0; }
        }
        if (!Object.keys(body).length) return 0;
        if (isNew) body.shape = p.shape;
        const r = await fetch(isNew ? '/api/admin/places' : '/api/admin/places/' + id,
          {method: isNew ? 'POST' : 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
        if (!r.ok) {
          const error = (await r.json().catch(() => ({}))).error || 'Could not save.';
          $('edError').textContent = error;
          Modules.call('locations.save_error', error);
          return 1;
        }
        const created = isNew ? (await r.json().catch(() => ({}))).id : undefined;
        try { opts.saved?.(created); } catch (e) { console.error(e); }
        return 0;
      },
    });
  }
  return {openLocation, locationMore, placeContext};
})();
