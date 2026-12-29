// The description file of a 3D model: its axes and moving parts as JSON, with the part files by name.
// From model3d.js: Model3d. From model-editor-*.js: ModelEditorDialog, ModelEditorFiles, ModelEditorPanel,
// ModelEditorState, ModelEditorValues, ModelEditorView.
window.ModelEditorDescription = (() => {
  const {AXES, areAcross, parseCurve} = ModelEditorValues;
  const UNITS = 'pprz';  // of the actuator values; files without it can have servo values (1100 to 1900)
  const FIELDS = ['actuator', 'motion', 'axis', 'pivot', 'min', 'neutral', 'max', 'angle_min', 'angle_max', 'curve',
    'on'];

  // ---- Download

  function describePart(part) {
    const fields = FIELDS.map(field => [field, part[field] ?? null]);
    const source = part.node ? {node: part.node} : {file_name: part.file_name};
    return {...source, ...Object.fromEntries(fields)};
  }

  function download() {
    const {name, axes, parts} = ModelEditorState.current;
    if (!areAcross(...axes.split(','))) {
      ModelEditorDialog.showError('Choose different axes for the nose and up.');
      return;
    }
    const text = JSON.stringify({model: name, axes, units: UNITS, parts: parts.map(describePart)}, null, 2) + '\n';
    const link = document.createElement('a');
    link.download = `${(name || 'model').replace(/\.[^.]*$/, '')}.json`;
    link.href = URL.createObjectURL(new Blob([text], {type: 'application/json'}));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  // ---- Load

  // null, with an error shown, when it is not a description
  async function read(editor, file) {
    let description = null;
    try {
      description = JSON.parse(await file.text());
    } catch {
      // not JSON: the same message
    }
    if (Array.isArray(description?.parts)) return description;
    if (ModelEditorFiles.isClosed(editor)) return null;
    ModelEditorDialog.showError(`${file.name} is not a description of a 3D model.`);
    return null;
  }

  // The object, the part file given with the description, or the one that the model already has; null when not found
  async function findSource(editor, {node, file_name: fileName}, objectNames, files) {
    if (typeof node === 'string' && objectNames.has(node)) return {node};
    if (typeof fileName !== 'string' || !fileName) return null;
    const file = files.find(({name}) => name === fileName);
    if (file) return ModelEditorFiles.readPart(editor, file);
    const known = editor.parts.find(part => part.file_name === fileName && (part.file || part.key));
    if (!known) return null;
    const {file: stored, url, format, key, upload} = known;
    return {file: stored, url, format, key, upload, file_name: fileName};
  }

  function validCurve(curve) {
    if (!Array.isArray(curve)) return null;
    return parseCurve(curve.map(point => Array.isArray(point) ? point.join(':') : '').join(','));
  }

  function makePart(source, described) {
    const part = {...source};
    for (const field of FIELDS) part[field] = described[field] ?? null;
    part.motion = part.motion === 'spin' ? 'spin' : 'tilt';
    if (!/^(local)?[+-][xyz]$/.test(part.axis || '')) part.axis = '+x';
    part.curve = validCurve(part.curve);
    if (part.curve) {
      part.min = part.curve[0][0];
      part.max = part.curve.at(-1)[0];
    }
    return part;
  }

  // A part cannot move with itself, also not through other parts
  function breakLoops(parts) {
    parts.forEach((part, index) => {
      let host = part.on;
      for (let steps = 0; host != null && steps <= parts.length; steps++) {
        if (host === index) {
          part.on = null;
          return;
        }
        host = parts[host].on;
      }
    });
  }

  // {parts, missing}: missing has the names of the parts that were not found or could not be read
  async function readParts(editor, described, files) {
    const objectNames = new Set(Model3d.names(editor.template));
    const parts = [], missing = [];
    const newNumbers = new Map();  // "on" counts the parts of the file, also those left out here
    for (const [index, item] of described.entries()) {
      if (!item || typeof item !== 'object') continue;
      let source = null;
      try {
        source = await findSource(editor, item, objectNames, files);
      } catch (error) {
        missing.push(`${item.file_name} (${error.message})`);
        continue;
      }
      if (!source) {
        missing.push(item.node || item.file_name || `part ${index + 1}`);
        continue;
      }
      newNumbers.set(index, parts.length);
      parts.push(makePart(source, item));
    }
    for (const part of parts) part.on = newNumbers.get(part.on) ?? null;
    breakLoops(parts);
    return {parts, missing};
  }

  // The parts of a file from before the units were in it, corrected by the server with the aircraft's airframes
  async function inPprz(editor, parts) {
    const response = await fetch(`/api/drones/${editor.aircraft.id}/model-parts-in-pprz`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({parts}),
    }).catch(() => null);
    return response?.ok ? (await response.json()).parts : null;
  }

  // files: the part files given with it
  async function apply(editor, description, files) {
    const described = description.units === UNITS ? description.parts : await inPprz(editor, description.parts);
    if (ModelEditorFiles.isClosed(editor)) return;
    if (!described) {
      ModelEditorDialog.showError('The units of the description could not be checked. Load it again.');
      return;
    }
    const {parts, missing} = await readParts(editor, described, files);
    if (ModelEditorFiles.isClosed(editor)) return;
    ModelEditorView.stopPicking();  // these are other parts
    const [nose, up] = String(description.axes || '').split(',');
    if (AXES.includes(nose) && AXES.includes(up) && areAcross(nose, up)) editor.axes = `${nose},${up}`;
    Object.assign(editor, {parts, testValues: {}, focusedPart: null});
    if (missing.length) {
      ModelEditorDialog.showError('Not in the model or not chosen with the description, left out: '
        + `${missing.join(', ')}.`);
    }
    ModelEditorPanel.render();
    ModelEditorView.rebuild();
  }

  return {apply, download, read};
})();
