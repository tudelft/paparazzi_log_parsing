// The values a chart can show (of a path point), their groups in "+ Add" and the charts in "+ Add chart".
// From flight-*.js: D, alt(), gs(), MessageSeries, SeriesFilter.
window.Series = (() => {
  const euler = (point, angle) => point.attitude?.euler_deg?.[angle] ?? null;
  const acceleration = (point, axis) => point.ins?.acceleration_ned_ms2?.[axis] ?? null;
  const link = (point, key) => point.link?.[key] ?? null;
  const inPercent = fraction => fraction != null ? fraction * 100 : null;
  const inSeconds = ms => ms != null ? ms / 1000 : null;

  // By key (in links to a view: do not rename). noZero: the axis does not have to start at 0. The series of
  // flight-message-series.js have lines() of their own instead of a value of a path point.
  const all = {
    height: {label: 'Height', unit: 'm', color: '#1f6feb', val: alt},
    baro: {label: 'Baro altitude', unit: 'm', color: '#0550ae', val: p => p.position?.baro_alt_m ?? null},
    volt: {label: 'Battery', unit: 'V', color: '#bf8700', val: p => p.battery_voltage_v ?? null},
    // battery.js: per cell with the cells of the airframe; at rest = under load + I·R, R fitted over the whole log
    cell: {label: 'Cell voltage', unit: 'V/cell', color: '#bf8700', noZero: true, val: p => p.battery?.cell ?? null},
    cellRest: {
      label: 'Cell at rest',
      unit: 'V/cell',
      color: '#8a8f98',
      noZero: true,
      val: p => p.battery?.rest ?? null,
    },
    current: {label: 'Current', unit: 'A', color: '#cf222e', val: p => p.battery_current_a ?? null},
    power: {label: 'Power', unit: 'W', color: '#8250df', val: p => p.battery?.power ?? null},
    energyUsed: {label: 'Energy used', unit: 'Wh', color: '#0a7d6f', val: p => p.battery?.wh ?? null},
    energyLeft: {label: 'Energy left', unit: '%', color: '#1a7f37', val: p => inPercent(p.battery?.left)},
    ping: {label: 'Ping', unit: 'ms', color: '#0a7d6f', val: p => link(p, 'ping_ms')},
    linkGap: {label: 'Longest link gap', unit: 's', color: '#cf222e', val: p => inSeconds(p.link?.max_gap_ms)},
    uplinkLost: {label: 'Uplink silence (aircraft)', unit: 's', color: '#bc4c00', val: p => link(p, 'uplink_lost_s')},
    rssi: {label: 'Signal (ground side)', unit: 'dBm', color: '#8250df', val: p => link(p, 'rssi_dbm')},
    rssiAc: {label: 'Signal (aircraft side)', unit: 'dBm', color: '#e36209', val: p => link(p, 'rssi_ac_dbm')},
    gs: {label: 'Ground speed', unit: 'm/s', color: '#e36209', val: gs},
    as: {label: 'Airspeed', unit: 'm/s', color: '#0a7d6f', val: p => p.airspeed?.eas_ms ?? null},
    wind: {label: 'Wind speed', unit: 'm/s', color: '#9a6700', val: p => p.wind?.speed_ms ?? null},
    windDir: {label: 'Wind from', unit: '° from', color: '#6639ba', val: p => p.wind?.from_deg ?? null},
    roll: {label: 'Roll', unit: '°', color: '#cf222e', val: p => euler(p, 'roll')},
    pitch: {label: 'Pitch', unit: '°', color: '#1a7f37', val: p => euler(p, 'pitch')},
    yaw: {label: 'Yaw', unit: '°', color: '#8250df', val: p => euler(p, 'yaw')},
    accN: {label: 'Accel north', unit: 'm/s²', color: '#0891b2', val: p => acceleration(p, 'north')},
    accE: {label: 'Accel east', unit: 'm/s²', color: '#d63384', val: p => acceleration(p, 'east')},
    accD: {label: 'Accel down', unit: 'm/s²', color: '#57606a', val: p => acceleration(p, 'down')},
  };

  // [name, keys]
  const groups = [
    ['Height', ['height', 'baro']],
    ['Battery', ['volt', 'cell', 'cellRest', 'current', 'power', 'energyUsed', 'energyLeft']],
    ['Speed', ['gs', 'as']],
    ['Wind', ['wind', 'windDir']],
    ['Datalink', ['ping', 'linkGap', 'uplinkLost', 'rssi', 'rssiAc']],
    ['Attitude', ['roll', 'pitch', 'yaw']],
    ['Acceleration', ['accN', 'accE', 'accD']],
  ];

  // Charts of another kind than over time. In links and saved plots the kind comes before the keys: do not rename.
  const DISCHARGE = 'discharge';  // cell voltage against energy used, with the battery's figures beside it
  const XY = 'xy';  // the second key against the first
  const SPECTRUM = 'spectrum';  // amplitude by frequency
  const KINDS = [DISCHARGE, XY, SPECTRUM];

  // {kind, keys, names} of a chart in a link or saved plot: its kind, if any, then a key or key=name per series
  function split(spec) {
    const kind = KINDS.includes(spec[0]) ? spec[0] : undefined;
    const names = {};
    const keys = (kind ? spec.slice(1) : spec).map(entry => {
      const [key, ...name] = entry.split('=');
      if (name.length) names[key] = name.join('=');
      return key;
    });
    return {kind, keys, names};
  }

  const EMPTY_PRESET = ['Empty chart', []];
  const presets = [
    ['Height and speed', ['height', 'gs', 'as', 'wind']],
    ['Attitude', ['roll', 'pitch', 'yaw']],
    ['Acceleration', ['accN', 'accE', 'accD']],
    ['Wind', ['wind', 'windDir']],
    ['Battery', ['cell', 'cellRest', 'current']],
    ['Battery discharge curve', DISCHARGE],
    ['Datalink', ['ping', 'linkGap', 'uplinkLost']],
    ['Signal strength', ['rssi', 'rssiAc']],
    EMPTY_PRESET,
    ['X/Y chart', XY],
    ['Spectrum', SPECTRUM],
  ];
  const DEFAULTS = [presets[0][1], presets[1][1]];  // the two charts of every flight

  const BATTERY_KEYS = ['cell', 'cellRest', 'energyLeft'];
  const usesBatterySettings = keys => keys.some(key => BATTERY_KEYS.includes(key));

  // Series with at least one value in this flight; before the data arrives every series counts.
  let availableKeys = new Set(Object.keys(all));
  const isAvailable = key => availableKeys.has(key) || all[key]?.lines != null;

  // The series of a key in a link; undefined when there is none
  const find = key => all[key] || MessageSeries.ofKey(key);

  // ---- Names the user gives, in place of a label such as IMU_GYRO_SCALED.gp: one per series, in all charts

  const MAX_NAME = 40;
  const NOT_IN_NAME = /[;,"'<>&\x00-\x1f]/g;  // as in logbook/flight_plots.py: these separate the series in a link
  const {baseOf} = SeriesFilter;  // a series keeps its name with another filter
  const ownNames = {};

  // The label of the log or of this page, which shows when the user gave no name; also with each filter
  function setLabel(key, label) {
    const base = baseOf(key);
    for (const other of Object.keys(all).filter(one => baseOf(one) === base)) {
      all[other].fullLabel = label;
      all[other].label = ownNames[base] || label;
    }
  }

  const fullLabel = key => all[key].fullLabel ?? all[key].label;

  // An empty name brings the label back
  function rename(key, name) {
    if (!find(key)) return;
    const label = fullLabel(key);
    const cleaned = name.replace(NOT_IN_NAME, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
    if (cleaned && cleaned !== label) ownNames[baseOf(key)] = cleaned;
    else delete ownNames[baseOf(key)];
    setLabel(key, label);
  }

  const renameAll = (names = {}) => Object.entries(names).forEach(([key, name]) => rename(key, name));
  const forgetNames = () => Object.keys(ownNames).forEach(key => rename(key, ''));

  // For split()
  function toEntry(key) {
    const name = ownNames[baseOf(key)];
    return name ? `${key}=${name}` : key;
  }

  // Adds a series to "+ Add"; replaced: the key it comes in place of, which links can still have
  function addToGroup(name, key, replaced) {
    let group = groups.find(([other]) => other === name);
    if (!group) groups.push(group = [name, []]);
    if (group[1].includes(key)) return;
    group[1] = [...group[1].filter(other => other !== replaced), key];
  }

  // Adds a chart to "+ Add chart", in place of the one with that name
  function addPreset(name, keys) {
    const at = presets.findIndex(([other]) => other === name);
    if (at < 0) presets.splice(presets.indexOf(EMPTY_PRESET), 0, [name, keys]);
    else presets[at] = [name, keys];
  }

  // By name, with those to fill in yourself at the end
  function sortedPresets() {
    const end = presets.indexOf(EMPTY_PRESET);
    const byName = ([a], [b]) => a.localeCompare(b, undefined, {sensitivity: 'base'});
    return [...presets.slice(0, end).sort(byName), ...presets.slice(end)];
  }

  // Actuator commands (ACTUATORS, named after the airframe's servos, else ACT_<n>) become one series each: raw values,
  // no unit.
  const ACTUATOR_COLORS = ['#1f6feb', '#cf222e', '#1a7f37', '#8250df', '#e36209', '#0891b2', '#d63384', '#9a6700',
    '#57606a', '#0a7d6f', '#6639ba', '#bc4c00'];

  function addActuators(path) {
    if (groups.some(([group]) => group === 'Actuators')) return;
    const names = [...new Set(path.flatMap(point => Object.keys(point.actuators || {})))];
    if (!names.length) return;
    names.sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));  // ACT_2 before ACT_10
    const keys = names.map(addActuator);
    groups.push(['Actuators', keys]);
    addPreset('Actuators', keys);
  }

  function addActuator(name, i) {
    const key = 'act:' + name;
    const color = ACTUATOR_COLORS[i % ACTUATOR_COLORS.length];
    all[key] = {label: name, unit: '', color, val: point => point.actuators?.[name] ?? null};
    return key;
  }

  // Once the flight is loaded: leaves out the series this log does not have
  function setup() {
    const path = D.path || [];
    addActuators(path);
    const hasValue = key => path.some(point => all[key].val(point) != null);
    availableKeys = new Set(Object.keys(all).filter(hasValue));
  }

  return {
    DEFAULTS, DISCHARGE, KINDS, MAX_NAME, SPECTRUM, XY,
    addPreset, addToGroup, all, find, forgetNames, fullLabel, groups, isAvailable, rename, renameAll, setLabel, setup,
    sortedPresets, split, toEntry, usesBatterySettings,
  };
})();
