// The instruments over the map or 3D view: an artificial horizon and the values chosen in Instruments ▾, at the time
// shown. Off until chosen; the choice and the place of the panel are kept in this browser. A copied link carries the
// instruments shown (?instruments=horizon,as,height), without changing that browser's own choice.
// From flight-*.js: D, shownAt, pt(), SMOOTH_GAP, Series, ViewPrefs, Horizon.
window.Instruments = (() => {
  const HORIZON = 'horizon';
  // The others are under More values
  const MAIN_KEYS = [HORIZON, 'as', 'gs', 'height', 'climb', 'heading', 'volt'];
  const IN_HORIZON = ['roll', 'pitch', 'yaw'];  // shown by the horizon and the heading
  const DEFAULTS = {shown: false, keys: [HORIZON, 'as', 'gs', 'height', 'heading'], left: 52, top: 10};  // [px]
  const MAX_BLEND_DEG = 90;  // a larger step between two samples is a flip of the angles (pitch near ±90°), not a turn
  const DIGITS = {'V/cell': 2, '%': 0, ms: 0, W: 0, dBm: 0, '°': 0, '° from': 0};
  const NO_VALUE = '–';

  // Values that no chart has
  const OWN = {
    [HORIZON]: {label: 'Attitude', val: point => point.attitude?.euler_deg ?? null},
    climb: {label: 'Climb', unit: 'm/s', val: climbRate},
    heading: {label: 'Heading', unit: '°', val: heading},
  };

  const instrument = key => OWN[key] || Series.all[key];

  const saved = ViewPrefs.get('instruments');
  const choice = {...DEFAULTS, ...(saved && typeof saved === 'object' ? saved : {}), ...fromLink()};
  if (!Array.isArray(choice.keys)) choice.keys = DEFAULTS.keys;
  let availableKeys = [];  // the ones this flight has values for, in the order shown
  let cells = [];  // [{key, element}] of the numbers in the panel

  function climbRate(point) {
    const down = point.ins?.velocity_ned_ms?.down;
    return down == null ? null : -down;
  }

  function heading(point) {
    const yaw = point.attitude?.euler_deg?.yaw;
    return yaw == null ? null : (Math.round(yaw) % 360 + 360) % 360;
  }

  // ---- The choice

  // The instruments of the link that opened the page, taken out of the address; {} without
  function fromLink() {
    const text = getParam('instruments');
    if (!text) return {};
    setParam('instruments', null);
    return {shown: true, keys: text.split(',')};
  }

  const shownKeys = () => choice.shown ? availableKeys.filter(key => choice.keys.includes(key)) : [];
  const toLink = () => shownKeys().join(',');

  function change(changes) {
    Object.assign(choice, changes);
    ViewPrefs.set({instruments: choice});
    render();
  }

  function toggleKey(key, isChosen) {
    const others = choice.keys.filter(other => other !== key);
    change({shown: true, keys: isChosen ? [...others, key] : others});
  }

  // Whether the choice or the place of the panel differs from the default; the order of the keys does not matter
  function isChanged() {
    const {shown, keys, left, top} = DEFAULTS;
    const hasSameKeys = choice.keys.length === keys.length && keys.every(key => choice.keys.includes(key));
    return choice.shown !== shown || !hasSameKeys || choice.left !== left || choice.top !== top;
  }

  function reset() {
    Object.assign(choice, DEFAULTS);
    renderMenu();
    change({});
  }

  // ---- The menu

  function boxHtml(key) {
    const isChecked = choice.keys.includes(key) ? 'checked' : '';
    return `
      <label>
        <input type="checkbox" data-instrument="${esc(key)}" ${isChecked}> ${esc(instrument(key).label)}
      </label>`;
  }

  function renderMenu() {
    const others = availableKeys.filter(key => !MAIN_KEYS.includes(key));
    const more = `
      <details>
        <summary>More values</summary>
        <div class="group">${others.map(boxHtml).join('')}</div>
      </details>`;
    $('instrumentsMenu').innerHTML = `
      <label><input type="checkbox" id="showInstruments"> <b>Show instruments</b></label>
      <div class="group">${availableKeys.filter(key => MAIN_KEYS.includes(key)).map(boxHtml).join('')}</div>
      ${others.length ? more : ''}`;
  }

  $('instrumentsMenu').onchange = event => {
    const {id, checked, dataset} = event.target;
    if (id === 'showInstruments') change({shown: checked});
    else if (dataset.instrument) toggleKey(dataset.instrument, checked);
  };

  // ---- The panel

  function cellHtml(key) {
    const {label, unit} = instrument(key);
    return `
      <div title="${esc(label)}">
        <span class="in-label">${esc(label)}</span>
        <b data-value="${esc(key)}"></b> <small>${esc(unit)}</small>
      </div>`;
  }

  function render() {
    const keys = shownKeys();
    const numbers = keys.filter(key => key !== HORIZON);
    $('showInstruments').checked = choice.shown;
    $('instruments').hidden = !keys.length;
    $('instrumentHorizon').hidden = !keys.includes(HORIZON);
    $('instrumentValues').innerHTML = numbers.map(cellHtml).join('');
    cells = [...$('instrumentValues').querySelectorAll('[data-value]')]
      .map(element => ({key: element.dataset.value, element}));
    place();
    if (D.path?.length) show(shownAt);
  }

  // Where it was dragged to, within the view as large as it is now
  function place() {
    const view = $('mapwrap');
    const panel = $('instruments');
    if (panel.hidden || !view.clientWidth) return;
    const inside = (value, room) => Math.max(0, Math.min(Number(value) || 0, room));
    panel.style.left = `${inside(choice.left, view.clientWidth - panel.offsetWidth)}px`;
    panel.style.top = `${inside(choice.top, view.clientHeight - panel.offsetHeight)}px`;
  }

  $('instrumentsHead').onpointerdown = down => {
    if (down.button || down.target.closest('button')) return;
    const head = $('instrumentsHead');
    const panel = $('instruments');
    const grabX = down.clientX - panel.offsetLeft;
    const grabY = down.clientY - panel.offsetTop;
    head.setPointerCapture(down.pointerId);
    head.onpointermove = move => {
      Object.assign(choice, {left: move.clientX - grabX, top: move.clientY - grabY});
      place();
    };
    head.onpointerup = head.onpointercancel = () => {
      head.onpointermove = head.onpointerup = head.onpointercancel = null;
      change({left: panel.offsetLeft, top: panel.offsetTop});
    };
  };
  $('instrumentsClose').onclick = () => change({shown: false});
  new ResizeObserver(place).observe($('mapwrap'));

  // ---- The values

  function text(value, unit) {
    if (value == null) return NO_VALUE;
    if (!unit) return String(+value.toFixed(2));  // actuators: raw values
    return value.toFixed(DIGITS[unit] ?? 1).replace(/^-(?=[0.]+$)/, '');  // no -0.0
  }

  // The attitude at time t: between path point i and its neighbour while playing, as smooth as the aircraft
  function attitudeAt(i, t) {
    const point = pt(i);
    const here = OWN[HORIZON].val(point);
    const neighbour = pt(t > point.time_s ? i + 1 : i - 1);
    const there = neighbour && OWN[HORIZON].val(neighbour);
    if (!here || !there || t === point.time_s || Math.abs(neighbour.time_s - point.time_s) > SMOOTH_GAP) return here;
    const fraction = (t - point.time_s) / (neighbour.time_s - point.time_s);
    const blend = angle => {
      const step = (there[angle] - here[angle] + 540) % 360 - 180;  // the short way round
      return Math.abs(step) > MAX_BLEND_DEG ? here[angle] : here[angle] + step * fraction;
    };
    return {roll: blend('roll'), pitch: blend('pitch')};
  }

  // At path point i, or at time t near it (playback); no values in a break of the path
  function show(i, t = pt(i)?.time_s) {
    if ($('instruments').hidden) return;
    const point = pt(i);
    const isKnown = point && Math.abs(point.time_s - t) <= SMOOTH_GAP;
    for (const {key, element} of cells) {
      const {unit, val} = instrument(key);
      const value = text(isKnown ? val(point) : null, unit);
      if (element.textContent !== value) element.textContent = value;
    }
    if (!$('instrumentHorizon').hidden) Horizon.draw($('instrumentHorizon'), isKnown ? attitudeAt(i, t) : null);
  }

  // Once the flight and its series are there
  function setup() {
    const others = Series.groups.flatMap(([, keys]) => keys)
      .filter(key => !MAIN_KEYS.includes(key) && !IN_HORIZON.includes(key));
    const path = D.path || [];
    const hasValue = key => path.some(point => instrument(key).val(point) != null);
    availableKeys = [...MAIN_KEYS, ...others].filter(hasValue);
    $('instrumentsWrap').hidden = !availableKeys.length;
    $('instrumentHorizon').innerHTML = Horizon.html();
    renderMenu();
    render();
  }

  return {isChanged, reset, setup, show, toLink};
})();
