// The values of the path point shown, under the play bar: the main ones, and the rest under "All values".
// From flight-*.js: rel(), alt(), gs(), fmtDist(), FlightWeather, MapMarkers.
window.Readout = (() => {
  const isEmpty = value => value == null || value === '';
  const STORAGE_KEY = 'logdbAllValues';  // whether this browser shows all values
  const WIDE = new Set(['Battery', 'Mode', 'Block', 'Position', 'Position source', 'Wind', 'Roll / pitch / yaw',
    'Accel N/E/D']);
  const seen = new Set();  // names shown before: these keep their place, so that the charts below do not jump

  function cellHtml([name, value]) {
    if (!isEmpty(value)) seen.add(name);
    if (!seen.has(name)) return '';
    const text = isEmpty(value) ? '–' : value;
    return `<div${WIDE.has(name) ? ' class="wide"' : ''}><b>${name}</b><span title="${text}">${text}</span></div>`;
  }

  const withUnit = (value, unit) => value == null ? null : `${value} ${unit}`;

  function source(point) {
    if (point.position?.source === 'navigation') return 'GPS-validated navigation';
    return point.from_other_log ? esc(point.from_other_log) : null;
  }

  function battery(point) {
    if (point.battery_voltage_v == null) return null;
    const current = point.battery_current_a != null ? ` · ${point.battery_current_a} A` : '';
    const perCell = point.battery ? ` · ${point.battery.cell.toFixed(2)} V/cell` : '';
    return `${point.battery_voltage_v} V${current}${perCell}`;
  }

  function mode(point) {
    const modes = point.flight_mode;
    return modes ? esc([modes.ap_mode, modes.h_mode, modes.v_mode].join(' / ')) : null;
  }

  function block(point) {
    if (!point.nav?.block) return null;
    return esc(point.nav.block) + (point.nav.stage ? ' · ' + esc(point.nav.stage) : '');
  }

  function attitude(point) {
    const angles = point.attitude?.euler_deg;
    return angles ? `${angles.roll}° / ${angles.pitch}° / ${angles.yaw}°` : null;
  }

  function acceleration(point) {
    const ned = point.ins?.acceleration_ned_ms2;
    return ned ? `${ned.north} / ${ned.east} / ${ned.down} m/s²` : null;
  }

  // Below: [name, value as HTML]; null for a value the point does not have
  const mainCells = point => [
    ['Height', withUnit(alt(point)?.toFixed(1), 'm')],
    ['Ground speed', withUnit(gs(point)?.toFixed(1), 'm/s')],
    ['Airspeed', withUnit(point.airspeed?.eas_ms, 'm/s')],
    ['Battery', battery(point)],
    ['Mode', mode(point)],
    ['Block', block(point)],
  ];

  function moreCells(point) {
    const estimate = MapMarkers.estimate();
    return [
      ['Time', `${rel(point.time_s)} · ${esc(Times.time(point.utc, {seconds: true}))}`],
      ['Position', estimate ? `Estimated: no data for ${estimate.seconds.toFixed(1)} s` : null],
      ['Position source', source(point)],
      ['Distance flown', fmtDist(point.distance_m)],
      ['From takeoff', fmtDist(point.from_takeoff_m)],
      ['GPS alt', withUnit(point.position?.gps_alt_m, 'm')],
      ['Baro alt', withUnit(point.position?.baro_alt_m, 'm')],
      ['Wind', point.wind ? esc(FlightWeather.windText(point.wind)) : null],
      ['Ping', withUnit(point.link?.ping_ms, 'ms')],
      ['Uplink silence', withUnit(point.link?.uplink_lost_s, 's')],
      ['Signal', withUnit(point.link?.rssi_dbm, 'dBm')],
      ['Roll / pitch / yaw', attitude(point)],
      ['Accel N/E/D', acceleration(point)],
    ];
  }

  function show(point) {
    $('readout').hidden = false;
    $('readoutMain').innerHTML = mainCells(point).map(cellHtml).join('');
    $('readoutMore').innerHTML = moreCells(point).map(cellHtml).join('');
  }

  function clear() {
    $('readout').hidden = true;
    seen.clear();
  }

  function setOpen(isOpen) {
    $('readoutMore').hidden = !isOpen;
    $('readoutBtn').setAttribute('aria-expanded', isOpen);
    $('readoutBtn').textContent = isOpen ? 'Fewer values ▴' : 'All values ▾';
  }

  try {
    setOpen(localStorage.getItem(STORAGE_KEY) === '1');
  } catch (error) {
    setOpen(false);
  }
  $('readoutBtn').onclick = () => {
    const isOpen = $('readoutMore').hidden;
    setOpen(isOpen);
    try {
      localStorage.setItem(STORAGE_KEY, isOpen ? '1' : '0');
    } catch (error) {}
  };

  return {clear, show};
})();
