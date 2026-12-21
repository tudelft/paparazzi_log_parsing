// Moves the 3D view to the time shown: aircraft, light, arrow and ghost.

// Move the 3D markers to the time of this flight's path point i (overlapping flights by the same clock).
// Between two path points less than this apart (seconds), a time in between is drawn in between (smooth play).
const SMOOTH_GAP = 3;
// t: the time to show, between path points while playing (default: point i's own time).
function update3d(i, t = D.path[i]?.time_s) {
  if (!view3d?.marker) return;  // none yet (the models are being made)
  const around = samples => {  // the samples at both sides of t: {s: the nearest, a, b, f: t's fraction from a to b}
    if (t == null || !samples.length) return null;
    let lo = 0, hi = samples.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; samples[mid].t < t ? lo = mid : hi = mid; }
    const s = Math.abs(samples[hi].t - t) < Math.abs(samples[lo].t - t) ? samples[hi] : samples[lo];
    if (Math.abs(s.t - t) > 5) return null;
    const a = samples[lo], b = samples[hi], span = b.t - a.t;
    return span > 0 && span <= SMOOTH_GAP && t > a.t && t < b.t ? {s, a, b, f: (t - a.t) / span} : {s};
  };
  const nearest = samples => around(samples)?.s || null;
  for (const [marker, samples] of [[view3d.marker, view3d.main.samples], ...view3d.others.map(o => [o.marker, o.track.samples])]) {
    const at = around(samples), s = at?.s, {a, b, f} = at || {};
    marker.visible = !!s;
    if (a) marker.position.lerpVectors(a.v, b.v, f);
    else if (s) marker.position.copy(s.v);
    let q = marker.userData.attitude && attitudeQuaternion((a || s)?.p.attitude);
    const qb = q && a && attitudeQuaternion(b.p.attitude);
    if (qb) q.slerp(qb, f);
    if (q) marker.quaternion.copy(q);
    if (s && marker.userData.moving?.length) {  // its moving parts; rotors turn in real time (spinRotors)
      const act = a ? blendActuators(a.p.actuators, b.p.actuators, f) : s.p.actuators;
      marker.userData.actuators = act;
      Model3d.pose(marker, act, performance.now() / 1000);
    }
  }
  const estimate = MapMarkers.estimate();
  const a = estimate && view3d.main.byIndex.get(estimate.a), b = estimate && view3d.main.byIndex.get(estimate.b);
  if (a && b) {  // in a break: on the dashed estimate, faded, keeping the last known attitude
    view3d.marker.position.lerpVectors(a.v, b.v, estimate.f);
    view3d.marker.visible = true;
  }
  fade(view3d.marker, !!(a && b));
  // The setpoint between the samples that carry one (often logged less often than the position), as smooth as the aircraft.
  view3d.main.setpoints ||= view3d.main.samples.filter(s => s.p.setpoint);
  placeGhost(a && b ? null : around(view3d.main.setpoints));
  moveWaypoints3d(t);
  aimSun();
  if ($('follow').checked && view3d.marker.visible) {  // keep the camera's offset to the aircraft
    const move = view3d.marker.position.clone().sub(view3d.controls.target);
    view3d.controls.target.add(move);
    view3d.camera.position.add(move);
    view3d.controls.update();
  }
  view3d.render();
}

// The sun follows the aircraft, so its parts shade each other (no shadow on the ground).
function aimSun() {
  const {marker, light, reach} = view3d;
  if (marker.visible) light.aim(marker.position, reach);
}
// Light in 3D (?light=bright): the sun at the flight's time and place (shadow on the ground), or bright even light.
const lightMode = () => new URLSearchParams(location.search).get('light') === 'bright' ? 'bright' : 'sun';
$('light3d').onchange = () => {
  const url = new URL(location.href);
  $('light3d').value === 'bright' ? url.searchParams.set('light', 'bright') : url.searchParams.delete('light');
  history.replaceState(history.state, '', url);
  if (!view3d) return;
  view3d.light.set(lightMode(), view3d.sunDir);
  view3d.sky.set(lightMode(), view3d.sunDir);
  update3d(shownAt);
};

// The arrow from the aircraft to the position target, ending at the dot's edge; its head a fixed size on screen.
function aimCarrotArrow(camera, height) {
  const {carrotArrow: arrow, carrotLabel: label, carrot, marker} = view3d;
  arrow.visible = label.visible = false;
  if (!carrot.visible || !marker.visible || carrotMode() === 'off') return;
  const to = carrot.position.clone().sub(marker.position);
  if (carrotMode() === 'dist') {  // the distance in metres (true height, also with the heights stretched)
    const up = to.y / heightScale(), d = to.clone().setY(up).length();
    setCarrotLabel(label, carrotLabelText(d, up), height * camera.projectionMatrix.elements[5]);
    label.position.lerpVectors(marker.position, carrot.position, .5);
    label.visible = true;
  }
  const m = camera.position.distanceTo(carrot.position) * 2 / (height * camera.projectionMatrix.elements[5]);  // metres a pixel
  const length = to.length() - carrot.userData.r * carrot.scale.x, head = 14 * m;
  if (length < head * 1.5) return;  // the target on the aircraft: the dot alone
  arrow.position.copy(marker.position);
  arrow.setDirection(to.normalize());
  arrow.setLength(length, head, 9 * m);
  arrow.visible = true;
}
// The label's text drawn again only when it changes; 12 px text, a fixed size on screen.
function setCarrotLabel(label, text, k) {
  if (label.userData.text !== text) {
    label.userData.text = text;
    const canvas = document.createElement('canvas'), g = canvas.getContext('2d');
    g.font = '600 36px system-ui';
    canvas.width = Math.ceil(g.measureText(text).width) + 16; canvas.height = 48;
    g.font = '600 36px system-ui'; g.lineWidth = 8; g.strokeStyle = '#fff'; g.fillStyle = darker(layerColor('arrow')); g.textBaseline = 'middle';
    g.strokeText(text, 8, 24); g.fillText(text, 8, 24);
    label.material.map?.dispose();
    label.material.map = new THREE.CanvasTexture(canvas);
    label.material.map.encoding = THREE.sRGBEncoding;
    label.material.needsUpdate = true;
    label.userData.size = [canvas.width * 12 / 36, canvas.height * 12 / 36];
  }
  label.scale.set(label.userData.size[0] * 2 / k, label.userData.size[1] * 2 / k, 1);
}
// The ghost on the aircraft at the requested attitude (missing yaw: the measured one); the position target a small dot.
function placeGhost(at) {
  const {ghost, carrot, marker} = view3d, s = at?.s;
  ghost.visible = carrot.visible = false;
  if (!$('ghost').checked || !s || !marker.visible) return;
  const offset = p => {
    const o = p.setpoint.offset_m;
    return o && Number.isFinite(o.east) && Number.isFinite(o.north) ? new THREE.Vector3(o.east, (o.up ?? 0) * heightScale(), -o.north) : null;
  };
  const turn = p => {  // logged as a quaternion (parser 1.20.0), else Euler
    const sp = p.setpoint, e = sp.euler_deg;
    return attitudeQuaternion({quaternion: sp.quaternion}) || e && eulerQuaternion({...e, yaw: e.yaw ?? p.attitude?.euler_deg?.yaw});
  };
  const {a, b, f} = at;
  let o = offset((a || s).p);
  const ob = o && a && offset(b.p);
  if (ob) o.lerp(ob, f);
  if (o) {  // the position target: a small dot
    carrot.position.copy(marker.position).add(o);
    carrot.visible = true;
  }
  let q = marker.userData.attitude && turn((a || s).p);
  const qb = q && a && turn(b.p);
  if (qb) q.slerp(qb, f);
  if (!q) return;
  ghost.position.copy(marker.position);  // the requested attitude, on the aircraft
  ghost.quaternion.copy(q);
  ghost.visible = true;
}
