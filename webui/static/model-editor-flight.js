// Test with a flight, in the 3D model dialog: the actuators of a flight move the parts, in real time with ▶.
// From theme-times.js: Times. From model-editor-*.js: ModelEditorPanel, ModelEditorState, ModelEditorValues.
window.ModelEditorFlight = (() => {
  const $ = id => document.getElementById(id);

  function flightLabel({id, takeoff_utc: takeoff}) {
    if (!takeoff) return `Flight ${id}`;
    return window.Times ? Times.dateTime(takeoff) : takeoff;
  }

  function showFlights(flights) {
    const options = flights.map(flight => `<option value="${flight.id}">${esc(flightLabel(flight))}</option>`);
    $('meFlight').innerHTML = `<option value="">a flight…</option>${options.join('')}`;
  }

  function setPlaying(isPlaying) {
    const editor = ModelEditorState.current;
    editor.isPlaying = isPlaying;
    editor.playStart = null;
    $('mePlay').textContent = isPlaying ? '❚❚' : '▶';
  }

  function setEnabled(isEnabled) {
    $('mePlay').disabled = $('meScrub').disabled = !isEnabled;
  }

  // The lowest and highest value of each actuator, for the limits of new parts
  function addRanges(path) {
    const {ranges} = ModelEditorState.current;
    const values = path.flatMap(({actuators}) => Object.entries(actuators));
    for (const [name, value] of values) {
      if (!Number.isFinite(value)) continue;
      const range = ranges[name] ||= {min: value, max: value};
      range.min = Math.min(range.min, value);
      range.max = Math.max(range.max, value);
    }
  }

  // The samples with actuators, and the number of the one at takeoff
  async function fetchFlight(id) {
    const detail = await fetch(`/api/flights/${id}/detail`)
      .then(response => response.ok ? response.json() : null)
      .catch(() => null);
    const path = (detail?.path || []).filter(({actuators, time_s: time}) => actuators && Number.isFinite(time));
    const takeoff = detail?.takeoff_time_s ?? -Infinity;
    return {path, takeoffIndex: Math.max(0, path.findIndex(({time_s: time}) => time >= takeoff))};
  }

  // The flight that is chosen in Test with
  async function load() {
    Object.assign(ModelEditorState.current, {flightPath: null, flightSample: null});
    setPlaying(false);
    setEnabled(false);
    const id = $('meFlight').value;
    $('meTime').textContent = id ? 'Loading…' : '';
    if (!id) return;
    const {path, takeoffIndex} = await fetchFlight(id);
    const editor = ModelEditorState.current;
    if (!editor || $('meFlight').value !== id) return;
    if (!path.length) {
      $('meTime').textContent = 'No actuators logged';
      return;
    }
    addRanges(path);
    editor.flightPath = path;
    editor.testValues = {};
    $('meScrub').max = path.length - 1;
    $('meScrub').value = takeoffIndex;
    setEnabled(true);
    ModelEditorPanel.render();
    showTime();
  }

  function timeText(seconds) {
    const wholeSeconds = String(Math.floor(seconds % 60)).padStart(2, '0');
    return `${Math.floor(seconds / 60)}:${wholeSeconds}`;
  }

  // Shows the sample at the time slider; the Test sliders of the parts show its values
  function showTime() {
    const editor = ModelEditorState.current;
    const sample = editor.flightPath?.[+$('meScrub').value];
    editor.flightSample = sample || null;
    for (const card of $('meParts').querySelectorAll('.me-part')) {
      const value = sample?.actuators?.[editor.parts[+card.dataset.i]?.actuator];
      if (!Number.isFinite(value)) continue;
      const slider = card.querySelector('[data-test]');
      slider.value = value;
      slider.nextElementSibling.textContent = ModelEditorValues.testText(value);
    }
    $('meTime').textContent = sample ? timeText(sample.time_s) : '';
  }

  function scrub() {
    setPlaying(false);
    ModelEditorState.current.testValues = {};
    showTime();
  }

  const togglePlay = () => setPlaying(!ModelEditorState.current.isPlaying);

  // For each frame of the preview: goes on to the sample of this moment. now: the time of the frame in ms
  function play(now) {
    const editor = ModelEditorState.current;
    const path = editor.flightPath;
    if (!editor.isPlaying || !path) return;
    const shown = +$('meScrub').value;
    editor.playStart ??= {now, flightTime: path[shown].time_s};
    const flightTime = editor.playStart.flightTime + (now - editor.playStart.now) / 1000;
    let index = shown;
    while (index < path.length - 1 && path[index + 1].time_s <= flightTime) index++;
    if (index === path.length - 1) setPlaying(false);
    if (index === shown) return;
    $('meScrub').value = index;
    editor.testValues = {};
    showTime();
  }

  return {load, play, scrub, showFlights, togglePlay};
})();
