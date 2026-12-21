// Playing, the keys, and showing one moment on every part of the page.

// Play: moves the time slider in real time × the chosen speed; dragging the slider stops it.
function stopPlay() {
  if (!playing) return;
  cancelAnimationFrame(playing.frame);
  playing = null;
  Speech.pause();
  MediaSync.at();  // the videos pause where the flight stopped
  $('play').textContent = '▶';
  $('play').setAttribute('aria-label', 'Play');
}
// The events and the speech at time t, in the view
function showCaptions(t) {
  FlightEvents.showAt(t);
  Speech.showAt(t);
}
function startPlay() {
  if (!D?.path?.length) return;
  let i = shownAt;
  if (i >= D.path.length - 1) i = 0;  // from the start again
  playing = {t: D.path[i].time_s, last: performance.now()};
  $('play').textContent = '⏸';
  $('play').setAttribute('aria-label', 'Pause');
  const end = D.path[D.path.length - 1].time_s;
  const step = now => {
    if (!playing) return;
    playing.t += Math.min((now - playing.last) / 1000, .25) * +$('playSpeed').value;  // no jump after a hidden tab
    playing.last = now;
    const t = Math.min(playing.t, end), j = nearestIndex(t);
    if (j !== shownAt) show(j, t);
    else { $('scrub').value = t; Overlap.moveMarkers(j, t); placeMarkers(j, t); showCaptions(t); }  // between path points (smooth), or along an estimated part
    Speech.sync(t);
    MediaSync.at(t);
    if (playing.t >= end) { stopPlay(); return; }
    playing.frame = requestAnimationFrame(step);
  };
  playing.frame = requestAnimationFrame(step);
}
const togglePlay = () => playing ? stopPlay() : startPlay();
$('play').onclick = togglePlay;
$('follow').onchange = () => { if (D?.path?.length) show(shownAt); };

function show(i, t) {
  const p = pt(i);
  if (!p) { $('readout').innerHTML = ''; return; }
  Overlap.moveMarkers(i, t);
  placeMarkers(i, t);
  shownAt = i;
  $('scrub').value = t ?? p.time_s;
  $('playNow').textContent = rel(t ?? p.time_s).replace(/\.\d$/, '');
  $('scrub').setAttribute('aria-valuetext', $('playNow').textContent);
  showCaptions(t ?? p.time_s);
  MediaSync.at(t ?? p.time_s);
  const a = alt(p), g = gs(p), m = p.flight_mode, n = p.nav, at = p.attitude?.euler_deg;
  const cell = (k, v) => v == null || v === '' ? '' : `<div><b>${k}</b>${v}</div>`;
  $('readout').innerHTML = cell('Time', rel(p.time_s) + ' · ' + esc(Times.time(p.utc, {seconds: true})))
    + cell('Position', estimate ? `Estimated: no data for ${estimate.seconds.toFixed(1)} s` : null)
    + cell('Position source', p.position?.source === 'navigation' ? 'GPS-validated navigation'
      : p.from_other_log ? esc(p.from_other_log) : null)
    + cell('Distance flown', p.distance_m != null ? fmtDist(p.distance_m) : null)
    + cell('From takeoff', p.from_takeoff_m != null ? fmtDist(p.from_takeoff_m) : null)
    + cell('Height', a != null ? a.toFixed(1) + ' m' : null) + cell('GPS alt', p.position?.gps_alt_m != null ? p.position.gps_alt_m + ' m' : null)
    + cell('Baro alt', p.position?.baro_alt_m != null ? p.position.baro_alt_m + ' m' : null)
    + cell('Ground speed', g != null ? g.toFixed(1) + ' m/s' : null) + cell('Airspeed', p.airspeed?.eas_ms != null ? p.airspeed.eas_ms + ' m/s' : null)
    + cell('Wind', p.wind ? esc(windTxt(p.wind)) : null)
    + cell('Battery', p.battery_voltage_v != null ? p.battery_voltage_v + ' V' + (p.battery_current_a != null ? ' · ' + p.battery_current_a + ' A' : '')
      + (p.battery ? ` · ${p.battery.cell.toFixed(2)} V/cell` : '') : null)
    + cell('Ping', p.link?.ping_ms != null ? p.link.ping_ms + ' ms' : null)
    + cell('Uplink silence', p.link?.uplink_lost_s != null ? p.link.uplink_lost_s + ' s' : null)
    + cell('Signal', p.link?.rssi_dbm != null ? p.link.rssi_dbm + ' dBm' : null)
    + cell('Mode', m ? esc([m.ap_mode, m.h_mode, m.v_mode].join(' / ')) : null) + cell('Block', n?.block ? esc(n.block) + (n.stage ? ' · ' + esc(n.stage) : '') : null)
    + cell('Roll / pitch / yaw', at ? `${at.roll}° / ${at.pitch}° / ${at.yaw}°` : null)
    + cell('Accel N/E/D', p.ins?.acceleration_ned_ms2 ? `${p.ins.acceleration_ned_ms2.north} / ${p.ins.acceleration_ned_ms2.east} / ${p.ins.acceleration_ned_ms2.down} m/s²` : null);
  drawChart(i);
}
