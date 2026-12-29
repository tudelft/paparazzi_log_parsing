// The list of moving parts of the open 3D model dialog: adding and removing them, their first values, and which part
// moves with which. A part is a named object of the model file (node) or a part file (file_name).
// From model-editor-panel.js, model-editor-state.js, model-editor-view.js: ModelEditorPanel, ModelEditorState,
// ModelEditorView.
window.ModelEditorParts = (() => {
  const nameOf = part => part.node || part.file_name || 'part file';

  // The axis across these two, along the wing: nose +x and up +z give y
  const thirdAxis = (nose, up) => ['x', 'y', 'z'].find(axis => axis !== nose.at(-1) && axis !== up.at(-1));

  // The servo with the name of the part, else one with a name that looks like it
  function guessServo(name) {
    const {servos} = ModelEditorState.current;
    const isLike = servo => name.includes(servo.name.toLowerCase()) || servo.name.toLowerCase().includes(name);
    return servos.find(servo => servo.name.toLowerCase() === name) || servos.find(isLike);
  }

  // {min, neutral, max} for its actuator: the limits of the servo (pprz units), else the range in the tested flights,
  // else 0 to 1. A rotor stands still at 0, also when its motor's lowest command is lower
  function limitsFor(part) {
    const {servos, ranges} = ModelEditorState.current;
    const servo = servos.find(({name}) => name === part.actuator);
    const hasLimits = servo && servo.min != null && servo.max != null;
    const limits = hasLimits ? servo : ranges[part.actuator] || {min: 0, max: 1};
    if (part.motion === 'spin') {
      const stopped = limits.max > 0 ? Math.max(limits.min, 0) : limits.min;
      return {min: stopped, neutral: null, max: limits.max};
    }
    return {min: limits.min, neutral: limits.neutral ?? (limits.min + limits.max) / 2, max: limits.max};
  }

  // Which of its limits were typed. Of a saved part this is not known: those that are not of its actuator
  function typedLimits(part) {
    const limits = limitsFor(part);
    const typed = part.typedLimits || Object.keys(limits).filter(key => part[key] !== limits[key]);
    return typed.filter(key => part[key] != null);
  }

  // The limits of its actuator, for those that were not typed
  function fillLimits(part) {
    for (const [key, value] of Object.entries(limitsFor(part))) {
      if (!part.typedLimits.includes(key)) part[key] = value;
    }
  }

  // source: {node} or the {key, upload, file_name, format} of a part file. A rotor spins around the up axis, any other
  // part tilts ±25° around the axis along the wing.
  function add(source) {
    const editor = ModelEditorState.current;
    const name = nameOf(source).toLowerCase().replace(/\.(glb|stl|obj)$/, '');
    const isRotor = /prop|rotor|blade/.test(name);
    const [nose, up] = editor.axes.split(',');
    const part = {
      ...source,
      actuator: guessServo(name)?.name || '',
      motion: isRotor ? 'spin' : 'tilt',
      axis: isRotor ? up : `+${thirdAxis(nose, up)}`,
      pivot: null,
      min: null,
      neutral: null,
      max: null,
      angle_min: -25,
      angle_max: 25,
      curve: null,
      on: null,
      typedLimits: [],
    };
    fillLimits(part);
    editor.parts.push(part);
    editor.focusedPart = editor.parts.length - 1;
    ModelEditorPanel.render();
    ModelEditorView.rebuild();
  }

  // The parts that isKept() accepts. "on" is a part number, so it changes with the parts before it
  function filter(parts, isKept) {
    const newNumbers = new Map();
    parts.forEach((part, index) => {
      if (isKept(part, index)) newNumbers.set(index, newNumbers.size);
    });
    return parts.filter((part, index) => newNumbers.has(index))
      .map(part => ({...part, on: newNumbers.get(part.on) ?? null}));
  }

  function remove(index) {
    const editor = ModelEditorState.current;
    ModelEditorView.stopPicking();  // the numbers of the parts change
    editor.parts = filter(editor.parts, (part, number) => number !== index);
    editor.testValues = {};
    editor.focusedPart = null;
    ModelEditorPanel.render();
    ModelEditorView.rebuild();
  }

  // Whether part `index` is `host`, or moves with it, also through other parts
  function movesWith(parts, index, host) {
    let current = index;
    for (let steps = 0; current != null && current !== host && steps < parts.length; steps++) {
      current = parts[current].on;
    }
    return current === host;
  }

  // The numbers of the parts that this part can move with: not itself, nor one that moves with it
  function hostsFor(index) {
    const {parts} = ModelEditorState.current;
    return [...parts.keys()].filter(other => !movesWith(parts, other, index));
  }

  return {add, fillLimits, filter, hostsFor, nameOf, remove, typedLimits};
})();
