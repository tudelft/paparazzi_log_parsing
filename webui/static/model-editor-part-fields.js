// Typing, choosing and clicking in the cards of the moving parts (model-editor-part-card.js).
// From model-editor-*.js: ModelEditorDialog, ModelEditorPanel, ModelEditorParts, ModelEditorState, ModelEditorValues,
// ModelEditorView.
window.ModelEditorPartFields = (() => {
  const {CURVE_ADVICE, isGoodCurve, parseCurve, testText, toNumber} = ModelEditorValues;
  const LIMITS = ['min', 'neutral', 'max'];

  // ---- What each field (data-k) does with the part. Gives true when the card has to be drawn again; isDone: the value
  // is complete (a change event), not still being typed

  // Other messages stay
  function clearCurveError() {
    if (document.getElementById('meError').textContent.endsWith(CURVE_ADVICE)) ModelEditorDialog.showError('');
  }

  function setActuator(part, field, isDone) {
    const {servos, ranges} = ModelEditorState.current;
    part.typedLimits = ModelEditorParts.typedLimits(part);  // before the actuator changes
    part.actuator = field.value.trim();
    const isKnown = servos.some(servo => servo.name === part.actuator) || ranges[part.actuator];
    if (!isDone || !isKnown || part.curve) return false;
    ModelEditorParts.fillLimits(part);
    return true;
  }

  function setMotion(part, field) {
    part.typedLimits = ModelEditorParts.typedLimits(part).filter(key => key !== 'neutral');
    part.motion = field.value;
    part.neutral = field.value === 'spin' ? null : (part.min + part.max) / 2;
    part.curve = null;
    clearCurveError();
    return true;
  }

  // The curve that moves the part as its lowest, neutral and highest value did
  function curveFromLimits({min, neutral, max, angle_min: angleMin, angle_max: angleMax}) {
    const points = [[min ?? 0, angleMin ?? 0]];
    if (neutral != null && neutral !== min && neutral !== max) points.push([neutral, 0]);
    points.push([max ?? 1, angleMax ?? 0]);
    return points.sort((a, b) => a[0] - b[0]);
  }

  function setShape(part, field) {
    part.curve = field.value === 'curve' ? curveFromLimits(part) : null;
    delete part.curveText;
    clearCurveError();
    return true;
  }

  function setCurve(part, field, isDone) {
    const curve = parseCurve(field.value);
    part.curveText = field.value;
    if (!isGoodCurve(curve)) {
      if (isDone) ModelEditorDialog.showError(`${ModelEditorParts.nameOf(part)}: ${CURVE_ADVICE}`);
      return false;
    }
    if (isDone) clearCurveError();
    part.curve = curve;
    part.typedLimits = ['min', 'max'];
    part.min = curve[0][0];
    part.max = curve.at(-1)[0];
    if (isDone) delete part.curveText;
    return isDone;
  }

  function setHost(part, field) {
    part.on = field.value === '' ? null : +field.value;
    ModelEditorPanel.renderParts();  // the others may not be attached in a circle
    return false;
  }

  function setAxis(part, field) {
    part.axis = field.value;
    return false;
  }

  function setNumber(part, field, isDone) {
    const key = field.dataset.k;
    part[key] = toNumber(field.value);
    if (LIMITS.includes(key)) part.typedLimits = [...new Set([...ModelEditorParts.typedLimits(part), key])];
    return isDone;
  }

  const SETTERS = {
    actuator: setActuator,
    motion: setMotion,
    shape: setShape,
    curve: setCurve,
    on: setHost,
    axis: setAxis,
  };

  // ---- The events of the cards

  // Only a complete point counts; until then it stays as it was typed
  function setPivot(part, card) {
    const texts = [0, 1, 2].map(axis => card.querySelector(`[data-pivot="${axis}"]`).value.trim());
    const point = texts.map(toNumber);
    const isComplete = !point.includes(null);
    part.pivot = isComplete ? point : null;
    if (isComplete || !texts.some(Boolean)) delete part.pivotText;
    else part.pivotText = texts;
  }

  function setTestValue(index, slider) {
    ModelEditorState.current.testValues[index] = +slider.value;
    slider.nextElementSibling.textContent = testText(slider.value);
  }

  // For both input and change events
  function onInput(event) {
    const field = event.target;
    const card = field.closest('.me-part');
    if (!card) return;
    const editor = ModelEditorState.current;
    const index = +card.dataset.i;
    const part = editor.parts[index];
    if (field.dataset.test != null) {
      setTestValue(index, field);
      return;
    }
    const isDone = event.type === 'change';
    const isPivot = field.dataset.pivot != null;
    if (isPivot) {
      setPivot(part, card);
    } else if ((SETTERS[field.dataset.k] || setNumber)(part, field, isDone)) {
      delete editor.testValues[index];
      ModelEditorPanel.renderPart(index);
    }
    if (isDone || isPivot || field.tagName === 'SELECT') ModelEditorView.rebuild();
  }

  function onClick(event) {
    const card = event.target.closest('.me-part');
    if (!card) return;
    const index = +card.dataset.i;
    if (event.target.closest('[data-remove]')) ModelEditorParts.remove(index);
    else if (event.target.closest('[data-pick]')) ModelEditorView.togglePicking(index);
  }

  return {onClick, onInput};
})();
