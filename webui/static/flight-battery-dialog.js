// The Battery dialog: other battery settings than the airframe's, for this page only.
// From flight-*.js: D, FlightBattery. From battery.js: Battery.
window.BatteryDialog = (() => {
  // [setting, label, step, unit, name in the airframe file]
  const CAPACITY = ['capacity_mah', 'Capacity (mAh)', 100, 'mAh', 'BAT_CAPACITY'];
  const CELLS = ['cells', 'Cells', 1, 'cells', 'BAT_NB_CELLS'];
  const LEVELS = [
    ['low_v', 'Low level (V)', .1, 'V', 'LOW_BAT_LEVEL'],
    ['critic_v', 'Critical level (V)', .1, 'V', 'CRITIC_BAT_LEVEL'],
    ['catastrophic_v', 'Catastrophic level (V)', .1, 'V', 'CATASTROPHIC_BAT_LEVEL'],
  ];

  // How a setting that is not in the airframe was guessed
  function guessText(key) {
    if (key === 'cells') return ': from the voltage';
    if (key in Battery.CELL_LEVELS) return `: ${Battery.CELL_LEVELS[key]} V per cell`;
    return '';
  }

  function sourceText(key, unit, value) {
    const ofAirframe = D.battery?.[key];
    if (ofAirframe != null) return `Airframe: ${esc(ofAirframe)} ${unit}`;
    return 'Not in the airframe' + (value != null ? guessText(key) : '');
  }

  function numberFieldHtml([key, label, step, unit, define], settings) {
    const value = settings[key];
    return `<label class="field" title="${define}">${label}
      <input type="number" min="0" step="${step}" data-bat="${key}" value="${value ?? ''}"
        placeholder="${D.battery?.[key] ?? ''}">
      <span class="mute">${sourceText(key, unit, value)}</span></label>`;
  }

  function chemistryFieldHtml(settings) {
    const ofAirframe = D.battery?.chemistry;
    const options = Object.entries(Battery.NAMES).map(([key, name]) =>
      `<option value="${key}"${key === settings.chemistry ? ' selected' : ''}>${name}</option>`);
    return `<label class="field" title="BAT_TYPE">Chemistry
      <select data-bat="chemistry">${options.join('')}</select>
      <span class="mute">${ofAirframe ? 'Airframe: ' + Battery.NAMES[ofAirframe] : 'Not in the airframe: LiPo'}</span>
      </label>`;
  }

  function open() {
    const settings = FlightBattery.analysis()?.settings;
    if (!settings) return;
    $('batteryFields').innerHTML = `<div class="bat-grid">
      ${numberFieldHtml(CELLS, settings)}
      ${chemistryFieldHtml(settings)}
      ${[CAPACITY, ...LEVELS].map(field => numberFieldHtml(field, settings)).join('')}
    </div>`;
    $('batteryReset').disabled = !settings.changed;
    $('batteryDialog').showModal();
  }

  // The value of a field; null when it is empty or not above 0
  function fieldValue(field) {
    if (field.tagName === 'SELECT') return field.value;
    const value = Number(field.value);
    if (!(value > 0)) return null;
    return field.dataset.bat === 'cells' ? Math.round(value) : value;
  }

  // A change is a value other than the airframe's; where the airframe sets none, other than the guess (so levels left
  // at their guess keep following the cells)
  function isChange(key, value) {
    const ofAirframe = D.battery?.[key];
    if (ofAirframe != null) return value !== ofAirframe;
    return FlightBattery.isChanged(key) || value !== FlightBattery.analysis().settings[key];
  }

  function readChanges() {
    const changes = {};
    for (const field of $('batteryFields').querySelectorAll('[data-bat]')) {
      const key = field.dataset.bat;
      const value = fieldValue(field);
      if (value != null && isChange(key, value)) changes[key] = value;
    }
    return changes;
  }

  function apply(changes) {
    $('batteryDialog').close();
    FlightBattery.change(changes);
  }

  $('batteryForm').onsubmit = event => {
    event.preventDefault();
    apply(readChanges());
  };
  $('batteryReset').onclick = () => apply({});

  return {open};
})();
