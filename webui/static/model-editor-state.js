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
    axes: aircraft.model?.axes || '+z,+y',  // nose,up
    isRemoved: false,
    // As saved by the server, a new part file also with {key, upload}; curveText is the curve as it is being typed
    parts: (aircraft.model?.parts || []).map(part => ({...part})),
    partTemplates: new Map(),  // the loaded new part files, by key
    lastKey: 0,

    servos: [],  // of the airframe: {name, min, neutral, max}
    flights: [],
    ranges: {},  // the lowest and highest value of each actuator in the tested flights: {name: {min, max}}
    testValues: {},  // of the Test sliders, by part number
    flightPath: null,  // the samples of the tested flight that have actuators
    flightSample: null,  // the one that is shown
    isPlaying: false,
    playStart: null,

    focusedPart: null,  // a part number, as pickingPart: the part that gets its pivot from a click on the model
    pickingPart: null,
    view: null,  // the three.js preview (model-editor-view.js)
  });

  return {
    current: null,
    open(aircraft, saved) {
      this.current = start(aircraft, saved);
      return this.current;
    },
    close() {
      this.current = null;
    },
  };
})();
