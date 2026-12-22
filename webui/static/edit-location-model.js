// The 3D model in the Edit location dialog: its file and where it is drawn, in fields or on the map (Place on map…).
// Saved with the dialog, before the other fields.
// From edit-*.js: EditServer, EditFrame, EditLocationOutline, EditLocationActions (loads the map editor); from
// area_editor.js: openModelPlacer.
window.EditLocationModel = (() => {
  const $ = id => document.getElementById(id);
  const UP_AXES = ['+y', '+z', '-y', '-z', '+x', '-x'];
  const UP_HELP = 'The axis of the model that points up: +Y in glTF (GLB), mostly +Z in CAD and Gazebo';
  // The number fields: [key, label, unit, help]; their ids are pm_<key>
  const NUMBERS = [
    ['heading_deg', 'Heading °', 'degrees', "Turned clockwise seen from above; 0: the model's +X points east"],
    ['east_m', 'East m', 'metres', 'Moved east of the centre of the location'],
    ['north_m', 'North m', 'metres', 'Moved north of the centre of the location'],
    ['height_m', 'Up m', 'metres', 'Raised above the ground (the height of the first recorded position)'],
    ['scale', 'Scale', '', "Of the model's units to metres: 1 for metres, 0.001 for millimetres"],
  ];
  const MODEL_HELP = 'Drawn in the 3D view of the flights here, around the centre of the location (GLB, STL or OBJ, at '
    + 'most 10 MB; in metres)';

  // ---- The fields. model: the saved one, or none

  function numberField([key, label, unit, help], model) {
    const unitLabel = unit ? ` aria-label="${label} (${unit})"` : '';
    return `<label class="field" title="${esc(help)}">${label}
      <input type="number" id="pm_${key}" step="any" value="${model ? model[key] : ''}"${unitLabel}></label>`;
  }

  function upField(model) {
    const selected = model?.up || '+y';
    const options = UP_AXES.map(axis => `<option${axis === selected ? ' selected' : ''}>${axis}</option>`);
    return `<label class="field" title="${esc(UP_HELP)}">Up
      <select id="pm_up">${options.join('')}</select></label>`;
  }

  function fieldsHtml(model) {
    const name = model?.name || '';
    const hidden = model ? '' : ' hidden';
    return `<div class="field" title="${esc(MODEL_HELP)}">3D model
      <span class="boundary-row">
        <span id="placeModelName" class="model-name" title="${esc(name)}">${esc(name || 'None')}</span>
        <button type="button" class="sec" id="placeModelChoose">${model ? 'Replace…' : 'Upload…'}</button>
        <button type="button" class="sec" id="placeModelMap"${hidden}
          title="Move and turn the model's outline on the map or aerial photo">Place on map…</button>
        <input type="file" id="placeModelFile" accept=".glb,.stl,.obj" hidden></span></div>
      <div id="placeModelPlace" style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px"${hidden}>
        ${upField(model)}
        ${NUMBERS.map(number => numberField(number, model)).join('')}
      </div>`;
  }

  // Where a new model starts; GLB files have +Y up, others mostly +Z
  const startPlacement = fileName => ({
    up: /\.glb$/i.test(fileName) ? '+y' : '+z',
    heading_deg: 0, east_m: 0, north_m: 0, height_m: 0, scale: 1,
  });

  function readPlacement() {
    const placement = {up: $('pm_up').value};
    for (const [key] of NUMBERS) placement[key] = Number($('pm_' + key).value);
    return placement;
  }

  // ---- The map

  // The middle of a location's boundary: [lat, lon]
  function centreOf(shape) {
    if (shape.type === 'circle') return shape.center;
    return [0, 1].map(axis => {
      const values = shape.points.map(point => point[axis]);
      return (Math.min(...values) + Math.max(...values)) / 2;
    });
  }

  // Where there is an aerial photo
  const isInNetherlands = ([lat, lon]) => lat > 50.7 && lat < 53.7 && lon > 3.2 && lon < 7.3;

  async function readTemplate(file, savedModel) {
    if (!file) return Model3d.load(savedModel);
    return Model3d.parse(await file.arrayBuffer(), Model3d.formatOf(file.name));
  }

  async function readOutline(file, savedModel) {
    await EditLocationActions.loadMapEditor();
    if (!window.Model3d) await EditServer.loadScript('/model3d.js');
    await Model3d.three();
    const template = await readTemplate(file, savedModel);
    if (!template) throw new Error('The 3D model could not be read.');
    return EditLocationOutline.fromAbove(template, $('pm_up').value, Number($('pm_scale').value) || 1);
  }

  // ---- The model of one location while its dialog is open

  // Gives fieldsHtml(), attach() (after the fields are on the page) and save(): null when nothing changed, otherwise a
  // promise that is true when saved; the error then shows in the dialog.
  function create(place) {
    let savedModel = place.model;
    let file = null;  // the chosen one, uploaded by save
    let start = savedModel ? {...savedModel} : null;  // null: no model, no placement

    function chooseFile() {
      const chosen = $('placeModelFile').files[0];
      if (!chosen) return;
      file = chosen;
      start ||= startPlacement(file.name);
      $('placeModelName').textContent = file.name;
      $('placeModelName').title = file.name;
      for (const [key, value] of Object.entries(start)) {
        const field = $('pm_' + key);
        if (field && field.value === '') field.value = value;
      }
      if (!savedModel) $('pm_up').value = startPlacement(file.name).up;  // a select is never empty
      $('placeModelPlace').hidden = false;
      $('placeModelMap').hidden = false;
    }

    // Done on the map puts the position and heading into the fields, saved with the dialog.
    async function placeOnMap() {
      $('edError').textContent = '';
      let footprint;
      try {
        footprint = await readOutline(file, savedModel);
      } catch (error) {
        $('edError').textContent = error.message || 'The 3D model could not be read.';
        return;
      }
      const centre = savedModel ? [savedModel.lat, savedModel.lon] : centreOf(place.shape);
      const valueOf = key => Number($('pm_' + key).value) || 0;
      openModelPlacer({
        title: `Place 3D model · ${place.name}`,
        centre,
        boundary: place.shape,
        footprint,
        aerial: isInNetherlands(centre),
        place: {east_m: valueOf('east_m'), north_m: valueOf('north_m'), heading_deg: valueOf('heading_deg')},
        onSave: placement => {
          for (const [key, value] of Object.entries(placement)) $('pm_' + key).value = value;
        },
      });
    }

    function attach() {
      $('placeModelChoose').onclick = () => $('placeModelFile').click();
      $('placeModelFile').onchange = chooseFile;
      $('placeModelMap').onclick = placeOnMap;
    }

    async function send(placement) {
      const form = new FormData();
      if (file) form.append('file', file);
      form.append('placement', JSON.stringify(placement));
      const response = await fetch(`/api/admin/places/${place.id}/model`, {method: 'POST', body: form});
      if (!response.ok) {
        $('edError').textContent = await EditServer.errorText(response, 'Could not save the 3D model.');
        return false;
      }
      savedModel = (await response.json()).model;
      file = null;  // when the other fields fail, the next Save does not upload it again
      return true;
    }

    function save() {
      if (!start) return null;
      const placement = readPlacement();
      const isMoved = Object.keys(placement).some(key => placement[key] !== savedModel?.[key]);
      return file || isMoved ? send(placement) : null;
    }

    return {attach, fieldsHtml: () => fieldsHtml(savedModel), save};
  }

  return {create};
})();
