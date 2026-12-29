// The card of one moving part in the 3D model dialog (HTML only). data-k is the field of the part that an input sets,
// see model-editor-part-fields.js.
// From model-editor-parts.js, model-editor-state.js, model-editor-values.js: ModelEditorParts, ModelEditorState,
// ModelEditorValues.
window.ModelEditorPartCard = (() => {
  const {AXES, axisLabel, curveText, numberText, testText} = ModelEditorValues;

  const HOST_HELP = 'The part it is attached to: it moves along with it (an aileron on a tilting wing)';
  const SHAPE_HELP = 'Linear: through the lowest, neutral and highest value; Curve: straight between points of value '
    + 'and angle';
  const AXIS_HELP = "The axis it turns around: of the file, or the part's own (as set in the file)";
  const CURVE_HELP = 'Points of actuator value and angle (degrees), e.g. -9600:-30, 0:0, 9600:45; straight between '
    + 'them, the end angles beyond';
  const UNITS_HELP = ', as in the log: Paparazzi has -9600 to 9600, not the servo values of the airframe';
  const ANGLE_MIN_HELP = 'Angle at the lowest value (degrees; the sign sets the direction)';

  const isSpin = part => part.motion === 'spin';
  const hasCurve = part => !isSpin(part) && part.curve != null;

  function optionHtml(value, label, isSelected) {
    return `<option value="${value}"${isSelected ? ' selected' : ''}>${label}</option>`;
  }

  function numberHtml(key, value, label, help) {
    return `<input class="n" data-k="${key}" value="${numberText(value)}" aria-label="${label}" title="${help}">`;
  }

  function titleHtml(part) {
    const name = esc(ModelEditorParts.nameOf(part));
    return `<div class="me-title">
        <b title="${name}">${name}</b>
        <span>${part.node ? 'object' : 'file'}</span>
        <button type="button" class="sec" data-remove title="Remove this part" aria-label="Remove ${name}">×</button>
      </div>`;
  }

  function shapeHtml(part) {
    if (isSpin(part)) return '';
    return `<select data-k="shape" aria-label="Angle by value" title="${SHAPE_HELP}">
          ${optionHtml('linear', 'Linear', false)}
          ${optionHtml('curve', 'Curve', hasCurve(part))}
        </select>`;
  }

  function actuatorHtml(part) {
    return `<div class="me-line">Actuator
        <input class="act" data-k="actuator" list="meActuators" value="${esc(part.actuator)}"
          placeholder="name in the log" title="The actuator (servo name in the log) that moves it">
        <select data-k="motion" aria-label="Motion">
          ${optionHtml('tilt', 'Tilt', !isSpin(part))}
          ${optionHtml('spin', 'Spin', isSpin(part))}
        </select>
        ${shapeHtml(part)}
      </div>`;
  }

  // The name, with the part's number when more parts have that name
  function hostLabel(index) {
    const {parts} = ModelEditorState.current;
    const name = ModelEditorParts.nameOf(parts[index]);
    const sameName = parts.filter(part => ModelEditorParts.nameOf(part) === name);
    return sameName.length > 1 ? `${esc(name)} (${index + 1})` : esc(name);
  }

  function hostHtml(part, index) {
    if (ModelEditorState.current.parts.length < 2) return '';
    const options = ModelEditorParts.hostsFor(index).map(host => optionHtml(host, hostLabel(host), part.on === host));
    return `<div class="me-line">Moves with
        <select class="on" data-k="on" title="${HOST_HELP}">
          <option value="">— the aircraft —</option>
          ${options.join('')}
        </select>
      </div>`;
  }

  function pivotHtml(part) {
    const whenEmpty = part.node ? "the object's origin" : 'the middle of the part';
    const help = `The point it turns around, in the file's coordinates; empty: ${whenEmpty}`;
    const text = index => part.pivotText?.[index] ?? numberText(part.pivot?.[index]);
    return ['x', 'y', 'z'].map((axis, index) => `<input class="n" data-pivot="${index}"
          value="${esc(text(index))}" placeholder="${axis}" aria-label="Pivot ${axis}"
          title="${help}">`).join('');
  }

  function axisHtml(part) {
    const axes = part.node ? [...AXES, ...AXES.map(axis => `local${axis}`)] : AXES;
    const options = axes.map(axis => optionHtml(axis, axisLabel(axis), axis === part.axis));
    return `<div class="me-line">Axis
        <select data-k="axis" title="${AXIS_HELP}">${options.join('')}</select>
        Pivot ${pivotHtml(part)}
        <button type="button" class="sec" data-pick title="Click on the model to set the pivot"
          aria-label="Pick the pivot on the model">⌖</button>
      </div>`;
  }

  function curveHtml(part) {
    return `<div class="me-line">Curve
        <input class="curve" data-k="curve" value="${esc(part.curveText ?? curveText(part.curve))}"
          placeholder="value:angle, value:angle, …" aria-label="Curve: value and angle points" title="${CURVE_HELP}">
      </div>`;
  }

  function spinValuesHtml(part) {
    return `<div class="me-line">Value
        ${numberHtml('min', part.min, 'Lowest value', `Actuator value when stopped${UNITS_HELP}`)}
        ${numberHtml('max', part.max, 'Highest value', `Actuator value at full speed${UNITS_HELP}`)}
        <span>stopped … full speed</span>
      </div>`;
  }

  function tiltValuesHtml(part) {
    return `<div class="me-line">Value
        ${numberHtml('min', part.min, 'Lowest value', `Lowest actuator value${UNITS_HELP}`)}
        ${numberHtml('neutral', part.neutral, 'Neutral value', 'Value at rest (0°)')}
        ${numberHtml('max', part.max, 'Highest value', `Highest actuator value${UNITS_HELP}`)}
        <span>lowest · neutral · highest</span>
      </div>
      <div class="me-line">Angle
        ${numberHtml('angle_min', part.angle_min, 'Angle at the lowest value', ANGLE_MIN_HELP)}
        ° at lowest · 0° at neutral ·
        ${numberHtml('angle_max', part.angle_max, 'Angle at the highest value', 'Angle at the highest value (degrees)')}
        ° at highest
      </div>`;
  }

  function movementHtml(part) {
    if (isSpin(part)) return spinValuesHtml(part);
    return hasCurve(part) ? curveHtml(part) : tiltValuesHtml(part);
  }

  function valueRange(part) {
    if (hasCurve(part) && part.curve.length) return [part.curve[0][0], part.curve.at(-1)[0]];
    const min = part.min ?? 0;
    const max = part.max ?? 1;
    return [Math.min(min, max), Math.max(min, max)];
  }

  function testHtml(part, index) {
    const [lowest, highest] = valueRange(part);
    const atRest = isSpin(part) ? lowest : part.neutral ?? (lowest + highest) / 2;
    const value = ModelEditorState.current.testValues[index] ?? atRest;
    return `<div class="me-line">Test
        <input type="range" data-test min="${lowest}" max="${highest}" step="${(highest - lowest) / 200 || .01}"
          value="${value}" aria-label="Test value">
        <span class="mono">${testText(value)}</span>
      </div>`;
  }

  function html(part, index) {
    const isFocused = ModelEditorState.current.focusedPart === index;
    return `<div class="me-part${isFocused ? ' on' : ''}" data-i="${index}">
      ${titleHtml(part)}
      ${actuatorHtml(part)}
      ${hostHtml(part, index)}
      ${axisHtml(part)}
      ${movementHtml(part)}
      ${testHtml(part, index)}
    </div>`;
  }

  return {html};
})();
