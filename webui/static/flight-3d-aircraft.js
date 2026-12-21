// The aircraft in the 3D view: models, setpoint ghost, rotors and attitude.

// The ghost: the same model as a see-through orange outline over faint faces (as the PprzGCS attitude panel draws its setpoint).
// It mirrors the model's parts, so moving parts (rotors, tilting wings, flaps) move on the ghost as on the aircraft:
// only the attitude differs. sync() copies the parts' poses (before each frame while it is shown).
function ghostOf(model) {
  const g = new THREE.Group(), color = layerColor('setpoint'), pairs = [];
  const edge = new THREE.LineBasicMaterial({color, depthTest: false, transparent: true, opacity: .5});
  const face = new THREE.MeshBasicMaterial({color, transparent: true, opacity: .08, depthWrite: false});
  const copy = o => {
    const c = o.isMesh ? new THREE.Mesh(o.geometry, face) : new THREE.Group();
    if (o.isMesh) c.add(new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, model.userData.uploaded ? 30 : 1), edge));
    pairs.push([o, c]);
    for (const child of o.children) if (child.isMesh || child.isGroup || child.children.length) c.add(copy(child));
    return c;
  };
  const inner = copy(model);
  pairs.shift();  // the model itself: its place and attitude are the ghost's own
  g.add(inner);
  g.scale.setScalar(1.04);  // just outside the model when both agree
  g.userData.sync = () => {
    inner.scale.copy(model.scale);
    for (const [o, c] of pairs) { c.position.copy(o.position); c.quaternion.copy(o.quaternion); c.scale.copy(o.scale); c.visible = o.visible; }
  };
  g.userData.sync();
  return g;
}
function modelKind() {
  return $('model3d').value || aircraftKind(D);  // chosen here, else set on the aircraft (Edit aircraft)
}
// The model set on a flight's aircraft (its uploaded one: custom), else guessed.
function aircraftKind(d) {
  const kind = d?.aircraft_model_3d;
  return kind === 'custom' ? (d.aircraft_model_file ? kind : autoModel(d)) : kind || autoModel(d);
}
// A plane when the flight keeps an airspeed, else a quad.
function autoModel(d) {
  const as = (d?.path || []).filter(p => p.time_s >= d.takeoff_time_s && p.time_s <= (d.landing_time_s ?? Infinity))
    .map(p => p.airspeed?.eas_ms).filter(Number.isFinite).sort((a, b) => a - b);
  return as.length > 20 && as[as.length >> 1] > 8 ? 'plane' : 'quad';
}
// A small aircraft (nose along -z, right wing +x, up +y), size r, body in color; the nose and front arms are red.
// custom: the aircraft's uploaded model (file, loaded by build3d), in its own colours unless a colour is given;
// a quad when it could not be read.
function aircraftModel(kind, r, color, file) {
  const uploaded = kind === 'custom' && Model3d.loaded(file);
  if (uploaded) return Model3d.instance(uploaded, file, r, color, !color);
  if (kind === 'custom') kind = 'quad';
  color ||= '#ffd33d';
  const dark = '#' + new THREE.Color(color).multiplyScalar(.85).getHexString();
  const g = new THREE.Group(), mat = color => new THREE.MeshStandardMaterial({color, roughness: .55, metalness: 0});
  const box = (w, h, d, color, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color)); m.position.set(x, y, z); g.add(m); return m; };
  if (kind === 'plane') {
    box(r * .35, r * .3, r * 2.2, color);                       // fuselage
    box(r * 2.8, r * .06, r * .55, dark, 0, 0, -r * .15);       // wing
    box(r * 1.1, r * .05, r * .3, dark, 0, 0, r * .95);         // tailplane
    box(r * .05, r * .5, r * .35, dark, 0, r * .25, r * .95);   // fin
    box(r * .36, r * .31, r * .12, '#cf222e', 0, 0, -r * 1.1);      // nose
  } else {
    box(r * .5, r * .2, r * .5, color);
    for (const [x, z] of [[1, -1], [-1, -1], [1, 1], [-1, 1]]) {
      const arm = box(r * 1.5, r * .08, r * .12, z < 0 ? '#cf222e' : '#57606a', x * r * .5, 0, z * r * .5);
      arm.rotation.y = x * z > 0 ? -Math.PI / 4 : Math.PI / 4;
      const rotor = new THREE.Mesh(new THREE.CylinderGeometry(r * .45, r * .45, r * .03, 24),
        new THREE.MeshStandardMaterial({color: '#8c959f', roughness: .5, transparent: true, opacity: .55}));
      rotor.position.set(x * r * .9, r * .1, z * r * .9);
      g.add(rotor);
    }
  }
  return g;
}

// The aircraft (this flight's and the overlapping ones') in the chosen model, and the setpoint ghost: replaced.
async function setModels3d() {
  const v = view3d;
  if (!v) return;
  const kind = modelKind();
  if (kind === 'custom') await Model3d.load(D.aircraft_model_file);
  if (view3d !== v) return;
  for (const o of [v.marker, v.ghost, ...v.others.map(o => o.marker)]) if (o) { v.scene.remove(o); disposeTree(o); }
  cancelAnimationFrame(v.spinFrame);
  const tint = chosenColors().aircraft || null;  // an uploaded model keeps its own colours unless one is chosen
  v.marker = kind === 'dot' ? ball3d(layerColor('aircraft'), v.r * .9) : aircraftModel(kind, v.r, tint, D.aircraft_model_file);
  v.marker.userData.attitude = kind !== 'dot';
  v.scene.add(v.marker);
  v.ghost = ghostOf(v.marker);
  v.ghost.visible = false;
  v.scene.add(v.ghost);
  for (const o of v.others) {  // each in its own aircraft's model, body in its colour (all dots when dot is chosen)
    o.marker = kind === 'dot' ? ball3d(o.color, v.r * .75) : aircraftModel(o.model, v.r, o.color, o.file);
    o.marker.userData.attitude = kind !== 'dot';
    v.scene.add(o.marker);
  }
  for (const m of [v.marker, ...v.others.map(o => o.marker)]) m.traverse(o => { o.castShadow = o.isMesh; });
  v.light.set(lightMode(), v.sunDir);  // the light's reflections on the new materials
  spinRotors();
  update3d(shownAt);
}
// Rotors of uploaded models (moving parts that spin) turn smoothly in real time at the speed of the current logged
// command, also while paused: a frame loop, only while the 3D view shows such an aircraft.
function spinRotors() {
  const {renderer, render} = view3d;
  const spinning = [view3d.marker, ...view3d.others.map(o => o.marker)]
    .filter(m => m.userData.moving?.some(x => x.part.motion === 'spin'));
  if (!spinning.length) return;
  const frame = () => {
    if (view3d?.renderer !== renderer) return;  // rebuilt or closed
    view3d.spinFrame = requestAnimationFrame(frame);
    if (activeTab !== 'path' || $('map3d').hidden || !spinning.some(m => m.visible)) return;
    const now = performance.now() / 1000;
    for (const m of spinning) if (m.visible) Model3d.pose(m, m.userData.actuators, now);
    render();
  };
  view3d.spinFrame = requestAnimationFrame(frame);
}

function blendActuators(a, b, f) {
  if (!a || !b) return a || b;
  const out = {...a};
  for (const k in b) if (Number.isFinite(a[k]) && Number.isFinite(b[k])) out[k] = a[k] + (b[k] - a[k]) * f;
  return out;
}
// Attitude in the 3D frame (x east, y up, z south; the model's nose along -z, right wing +x, up +y). The logged
// NED-to-body quaternion [qi qx qy qz] when there is one (exact, no gimbal lock near ±90° pitch, e.g. tailsitters),
// else the ZYX Euler angles: yaw from north clockwise, pitch nose up, roll right wing down. Both map body/NED axes
// x→-z, y→+x, z→-y, so the quaternion's vector part becomes (qy, -qz, -qx).
function attitudeQuaternion(att) {
  const q = att?.quaternion;
  if (q && [q.qi, q.qx, q.qy, q.qz].every(Number.isFinite)) {
    const n = Math.hypot(q.qi, q.qx, q.qy, q.qz);
    if (n > .5 && n < 1.5) return new THREE.Quaternion(q.qy / n, -q.qz / n, -q.qx / n, q.qi / n);
  }
  return att?.euler_deg ? eulerQuaternion(att.euler_deg) : null;
}
function eulerQuaternion(e) {
  const rad = Math.PI / 180;
  return new THREE.Quaternion().setFromEuler(new THREE.Euler((e.pitch || 0) * rad, -(e.yaw || 0) * rad, -(e.roll || 0) * rad, 'YXZ'));
}
// The marker see-through (on an estimated part of the path) or back to normal.
function fade(model, on) {
  if (!!model.userData.faded === on) return;
  model.userData.faded = on;
  model.traverse(o => {
    const m = o.material;
    if (!m) return;
    m.userData.solid ??= {opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite};
    const solid = m.userData.solid;
    Object.assign(m, on ? {opacity: solid.opacity * .3, transparent: true, depthWrite: false} : solid);
    m.needsUpdate = true;
  });
}
