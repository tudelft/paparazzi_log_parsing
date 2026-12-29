// What the open 3D model dialog holds: the aircraft, its model file, axes and parts, and the test with a flight.
window.ModelEditorState = (() => {
  // A new state for this aircraft ({id, name, model} from /api/drones). Kept apart per opening: whoever waited for the
  // server or a file can see that the dialog was closed (current is null) or opened again (another current).
  const start = (aircraft, saved) => ({
    aircraft,
    saved,  // called with the model once it is saved, with null when it was removed
    file: null,  // a newly chosen model file; null keeps the saved one
    template: null,  // the loaded model (Model3d); null: no model
    name: aircraft.model?.name || '',
    axes: aircraft.model?.axes || '+z,+y',  // nose,up; the same axis twice until one of them is changed as well
    drawnAxes: aircraft.model?.axes || '+z,+y',  // the last ones that can be drawn
    isUnreadable: false,  // there is a saved model, but it could not be loaded
    isRemoved: false,
    // As saved by the server, a new part file also with {key, upload}. Only here: curveText and pivotText,
    // as typed while they are not complete, and typedLimits: which of min, neutral and max were typed
    parts: (aircraft.model?.parts || []).map(part => ({...part})),
    partTemplates: new Map(),  // the loaded new part files, by key
    lastKey: 0,

    servos: [],  // of the airframe: {name, min, neutral, max}, in pprz units
    flights: [],
    ranges: {},  // the lowest and highest value of each actuator in the tested flights: {name: {min, max}}
    testValues: {},  // of the Test sliders, by part number
    flightPath: null,  // the samples of the tested flight that have actuators
    flightSample: null,  // the one that is shown
    takeoffIndex: 0,  // where playing starts
    isPlaying: false,
    playStart: null,

    focusedPart: null,  // a part number, as pickingPart: the part that gets its pivot from a click on the model
    pickingPart: null,
    view: null,  // the three.js preview (model-editor-view.js)
    isSaving: false,
  });

  // What Save would send, as text. An empty value and none are the same
  function contentText({axes, parts}) {
    const content = (key, value) => key === 'typedLimits' ? undefined : value ?? undefined;
    return JSON.stringify({axes, parts}, content);
  }

  // Whether there is something to save
  function isChanged(editor) {
    const {model} = editor.aircraft;
    if (!editor.template) return editor.isRemoved && !!model;
    return !!editor.file || contentText(editor) !== editor.savedText;
  }

  return {
    current: null,
    isChanged,
    open(aircraft, saved) {
      const editor = start(aircraft, saved);
      this.current = Object.assign(editor, {savedText: contentText(editor)});
      return editor;
    },
    close() {
      this.current = null;
    },
  };
})();
