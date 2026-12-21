// Builds the 3D view: tracks, waypoints and labels.

function dispose3d() {
  if (!view3d) return;
  placing?.stop();
  cancelAnimationFrame(view3d.spinFrame);
  view3d.resize.disconnect();
  view3d.light.dispose();
  view3d.renderer.dispose();
  view3d = null;
  $('map3d').replaceChildren();
}
// Local metres around ref: x east, y up, z south (three.js is right-handed with y up).
function localFrame(ref) {
  const k = 111320, cos = Math.cos(ref.lat * Math.PI / 180);
  return (lat, lon, h) => new THREE.Vector3((lon - ref.lon) * k * cos, h, -(lat - ref.lat) * k);
}
// Path pieces in local coordinates, with the sample times; a gap over 5 s starts a new piece.
function localTrack(path, position, at) {
  const first = path.find(p => geographicPosition(position(p)) && alt(p) != null), h0 = first ? alt(first) : 0;
  const pieces = [], samples = [];
  let piece = null, last = null;
  path.forEach((p, i) => {
    const q = position(p);
    if (!geographicPosition(q)) { piece = null; return; }
    const v = at(q.lat, q.lon, Math.max(0, (alt(p) ?? h0) - h0) * heightScale());
    if (!piece || p.time_s - last > 5) pieces.push(piece = []);
    piece.push(v); samples.push({t: p.time_s, v, p, i}); last = p.time_s;
  });
  return {pieces, samples};
}
function addTrack(scene, track, color, opacity = 1) {
  const c = new THREE.Color(color);
  for (const piece of track.pieces) {
    if (piece.length < 2) continue;
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(piece),
      new THREE.LineBasicMaterial({color: c, transparent: opacity < 1, opacity})));
    // Shadow on the ground and a thin curtain down to it, to read the height (both with Height lines).
    scene.add(heightLine(new THREE.Line(new THREE.BufferGeometry().setFromPoints(piece.map(v => new THREE.Vector3(v.x, 0.05, v.z))),
      new THREE.LineBasicMaterial({color: 0x000000, transparent: true, opacity: .25}))));
    const step = Math.max(1, Math.round(piece.length / 120)), drops = [];
    for (let i = 0; i < piece.length; i += step) drops.push(piece[i], new THREE.Vector3(piece[i].x, 0, piece[i].z));
    scene.add(heightLine(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(drops),
      new THREE.LineBasicMaterial({color: c, transparent: true, opacity: .18}))));
  }
}
// Height above the start of the path for each waypoint (null: not known). The path is drawn at the INS height when there
// is one, above the navigation origin (D.nav_origins, parser 1.24.0), so waypoints are measured from that origin too:
// its altitude can be metres off the GPS altitude at takeoff. Waypoints the plan gives as x/y are flown at their height
// above the plan's ground_alt, whatever the origin's altitude. Else against the first GPS altitude.
function waypointHeights() {
  const first = D.path.find(p => geographicPosition(mapPos(p)) && alt(p) != null);
  const origins = D.nav_origins || [];
  const origin = first?.ins?.position_ned_m && (origins.filter(o => o.time_s <= first.time_s).pop() || origins[0]);
  const start = origin ? origin.alt_m + alt(first)
    : D.path.find(p => p.position?.gps_alt_m != null && geographicPosition(mapPos(p)))?.position.gps_alt_m;
  return w => start == null || w.alt_m == null ? null
    : w.alt_m - start + (origin && w.x != null ? origin.alt_m - (D.flight_plan?.ground_alt_m ?? 0) : 0);
}
// Flight-plan waypoints (not the hidden ones, named _...) at their height (waypointHeights; on the ground when not known),
// with a line down and the name.
// Waypoints moved during the log get their own objects, returned for moveWaypoints3d to move with the time.
function addWaypoints(scene, at, size) {
  const height = waypointHeights(), place = w => at(w.lat, w.lon, Math.max(0, height(w) ?? 0) * heightScale());
  const color = layerColor('waypoints'), lines = [], movers = [], dots = scene.userData.dots = [];
  const dashed = (points, opacity) => new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineDashedMaterial({color, dashSize: size * .01, gapSize: size * .008, transparent: true, opacity})).computeLineDistances();
  const plan = (D.flight_plan?.waypoints || []).filter(geographicPosition);
  const items = [...plan.map(w => ({w, moved: movedOf(w)})),
    ...[...movedWaypoints.values()].filter(m => !m.plan).map(m => ({w: {name: m.name}, moved: m}))];
  for (const {w, moved} of items) {
    if (typeof w.name === 'string' && w.name.startsWith('_')) continue;
    const v = geographicPosition(w) ? place(w) : new THREE.Vector3();
    const dot = waypointDot(color, size * .007); dot.position.copy(v); scene.add(dot); dots.push(dot);
    if (!moved && v.y > 0) lines.push(v, new THREE.Vector3(v.x, 0, v.z));
    const canvas = document.createElement('canvas'), g = canvas.getContext('2d'), text = String(w.name ?? '');
    g.font = '600 36px system-ui';
    canvas.width = Math.ceil(g.measureText(text).width) + 16; canvas.height = 48;
    g.font = '600 36px system-ui'; g.lineWidth = 6; g.strokeStyle = '#fff'; g.fillStyle = color; g.textBaseline = 'middle';
    g.strokeText(text, 8, 24); g.fillText(text, 8, 24);
    // A fixed size on screen (as on the map), whatever the zoom: scaled to pixels by scaleLabels; just above the dot.
    const map = new THREE.CanvasTexture(canvas);
    map.encoding = THREE.sRGBEncoding;
    const label = new THREE.Sprite(new THREE.SpriteMaterial({map, depthTest: false, sizeAttenuation: false}));
    label.userData.px = [canvas.width * 13 / 36, canvas.height * 13 / 36];  // 13 px text
    label.center.set(.5, -.15);
    label.position.copy(v);
    scene.add(label);
    if (!moved) continue;
    // Moved: its own line down, and its flight-plan position faint with a dashed line to where it is now.
    const drop = heightLine(dashed([v, v], .6)), link = dashed([v, v], .5);
    const ghost = moved.plan ? waypointDot(color, size * .007, .4) : null;
    if (ghost) {
      dots.push(ghost);
      ghost.position.copy(v); ghost.visible = link.visible = false; scene.add(ghost);
    }
    scene.add(drop, link);
    movers.push({moved, dot, label, drop, link, ghost, place, shown: undefined});
  }
  if (lines.length) scene.add(heightLine(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines),
    new THREE.LineDashedMaterial({color, dashSize: size * .01, gapSize: size * .008, transparent: true, opacity: .6}))
    .computeLineDistances()));
  return movers;
}
// The moved waypoints in 3D at time t: only the ones whose position changed since the last call are touched.
function moveWaypoints3d(t) {
  for (const m of view3d?.waypoints || []) {
    const pos = t == null ? m.moved.plan : waypointAt(m.moved, t);
    if (pos === m.shown) continue;
    m.shown = pos;
    m.dot.visible = m.label.visible = !!pos;
    if (!pos) { m.link.visible = false; if (m.ghost) m.ghost.visible = false; continue; }
    const v = m.place(pos), off = !!m.moved.plan && !sameSpot(pos, m.moved.plan);
    m.dot.position.copy(v); m.label.position.copy(v);
    m.drop.geometry.setFromPoints([v, new THREE.Vector3(v.x, 0, v.z)]); m.drop.computeLineDistances();
    if (m.ghost) m.ghost.visible = off;
    m.link.visible = off;
    if (off) { m.link.geometry.setFromPoints([m.ghost.position, v]); m.link.computeLineDistances(); }
  }
}
// A waypoint: a see-through glassy ball with a small solid core (fainter for a moved waypoint's plan position),
// sized on screen by scaleDots.
function waypointDot(color, r, fade = 1) {
  const dot = new THREE.Group();
  dot.add(new THREE.Mesh(new THREE.SphereGeometry(r, 32, 20), new THREE.MeshStandardMaterial({color, emissive: color,
    emissiveIntensity: .25, roughness: .25, metalness: 0, transparent: true, opacity: .32 * fade, depthWrite: false})));
  dot.add(new THREE.Mesh(new THREE.SphereGeometry(r * .28, 16, 10),
    new THREE.MeshBasicMaterial({color, transparent: fade < 1, opacity: .9 * fade})));
  dot.userData.r = r;
  return dot;
}
// Waypoint balls (and the setpoint's position target) grow a little when zooming in and shrink when zooming out, but stay 6–16 px across their radius on
// screen: never a big disc in front of the aircraft, never lost from far away.
function scaleDots(dots, camera, height) {
  const k = height * camera.projectionMatrix.elements[5] / 2;
  for (const d of dots) {
    const px = d.userData.r * k / Math.max(camera.position.distanceTo(d.position), 1e-3);
    d.scale.setScalar(Math.min(16, Math.max(6, px)) / px);
  }
}
// Screen-size labels: a sprite without size attenuation of scale 1 is 1 / tan(fov / 2) half viewport heights high.
function scaleLabels(scene, camera, height) {
  const k = 2 / (height * camera.projectionMatrix.elements[5]);
  scene.traverse(o => { if (o.userData.px) o.scale.set(o.userData.px[0] * k, o.userData.px[1] * k, 1); });
}
// Show the map when 3D cannot be drawn (no positions, three.js or WebGL unavailable), keeping the URL.
function fallbackToMap() {
  if (no3d) return;
  no3d = true;
  dispose3d();
  const url = location.href;
  setView3d(false);
  history.replaceState(history.state, '', url);
  $('view3d').disabled = true;
  $('view3d').title = 'No 3D view for this flight (no positions, or the 3D viewer could not start)';
}
async function build3d() {
  const run = ++build3dRun;
  try { await loadThree(); await Model3d.prepare(); } catch { fallbackToMap(); return; }
  const items = await Promise.all([...overlapShown()].map(loadOverlap));
  await Promise.all([...(modelKind() === 'custom' ? [D.aircraft_model_file] : []), D.place_model,
    ...items.filter(item => item.model === 'custom').map(item => item.file)].map(Model3d.load));
  if (run !== build3dRun || !is3d()) return;
  const saved = view3d && {position: view3d.camera.position.clone(), target: view3d.controls.target.clone()};
  dispose3d();
  const el = $('map3d'), first = D.path.find(p => geographicPosition(mapPos(p)));
  if (!first) { fallbackToMap(); return; }  // the map says why there is no path
  const ref = mapPos(first), at = localFrame(ref);
  const scene = new THREE.Scene();
  let renderer;
  try { renderer = new THREE.WebGLRenderer({antialias: true}); } catch { fallbackToMap(); return; }  // no WebGL
  renderer.setPixelRatio(devicePixelRatio || 1);
  renderer.setSize(el.clientWidth, el.clientHeight);
  el.replaceChildren(renderer.domElement);
  el.insertAdjacentHTML('beforeend', `<span class="hint">${TOUCH ? 'Drag to rotate · two fingers to pan and zoom'
    : 'Drag to rotate · right-drag to pan · scroll to zoom'} · height above the first recorded position</span>`);
  const camera = new THREE.PerspectiveCamera(45, el.clientWidth / el.clientHeight, 0.1, 1e6);
  const controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.maxPolarAngle = Math.PI / 2 - 0.02;  // stay above the ground
  const render = () => {
    if (view3d?.renderer !== renderer) return;
    if (view3d.ghost?.visible) view3d.ghost.userData.sync();  // its moving parts as the aircraft's
    view3d.land?.near(controls.target, camera.position.distanceTo(controls.target));  // sharp ground where looked at
    scaleDots([...(view3d.plan?.visible && view3d.plan.userData.dots || []), view3d.carrot], camera, el.clientHeight);
    aimCarrotArrow(camera, el.clientHeight);
    renderer.render(scene, camera);
  };
  controls.addEventListener('change', render);
  const main = localTrack(D.path, mapPos, at);
  addTrack(scene, main, layerColor('path'));
  const others = items.filter(item => item.samples.length).map(item => {
    const track = localTrack(item.samples, p => geographicPosition(p.ins) ? p.ins : p.position, at);
    addTrack(scene, track, item.color, .9);
    return {track, color: item.color, model: item.model, file: item.file};
  });
  const box = new THREE.Box3().setFromPoints([...main.samples, ...others.flatMap(o => o.track.samples)].map(s => s.v));
  const size = Math.max(box.max.x - box.min.x, box.max.z - box.min.z, box.max.y, 40);
  // The ground covers the paths and the waypoints, with a wide margin around them (at least 300 m).
  const ground = box.clone();
  for (const w of [...(D.flight_plan?.waypoints || []), ...(D.waypoint_moves || [])].filter(geographicPosition)) {
    if (!(typeof w.name === 'string' && w.name.startsWith('_'))) ground.expandByPoint(at(w.lat, w.lon, 0));
  }
  const bridges = main.pieces.slice(1).flatMap((piece, k) => [main.pieces[k][main.pieces[k].length - 1], piece[0]]);
  if (bridges.length) {  // the estimate across each break of this flight's path, dashed
    scene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(bridges),
      new THREE.LineDashedMaterial({color: layerColor('path'), dashSize: size * .008, gapSize: size * .01, transparent: true, opacity: .7}))
      .computeLineDistances());
  }
  main.byIndex = new Map(main.samples.map(s => [s.i, s]));
  const margin = Math.max(size * 1.5, 300);  // the detailed ground reaches past the camera
  ground.expandByVector(new THREE.Vector3(margin, 0, margin));
  const sky = World3d.sky(scene, size);
  // Aircraft a bit larger than life, so they show from further away (about 8 m on a 1 km flight, at least 1 m).
  const r = Math.max(size * .008, 1);
  for (const [s, color] of [[main.samples[0], '#1a7f37'], [main.samples[main.samples.length - 1], '#c62828']]) {
    if (!s) continue;  // takeoff and landing: small dots on the ground
    const m = ball3d(color, Math.max(r * .2, .2)); m.position.set(s.v.x, 0, s.v.z); scene.add(m);
  }
  const carrot = waypointDot(layerColor('setpoint'), Math.max(size * .003, .2));  // the position target
  carrot.visible = false;
  scene.add(carrot);
  const carrotArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1, layerColor('arrow'));
  for (const part of [carrotArrow.line, carrotArrow.cone]) {  // seen through the aircraft, as the ghost
    Object.assign(part.material, {depthTest: false, transparent: true, opacity: .9});
    part.renderOrder = 2;
  }
  carrotArrow.visible = false;
  scene.add(carrotArrow);
  const carrotLabel = new THREE.Sprite(new THREE.SpriteMaterial({depthTest: false, sizeAttenuation: false}));
  carrotLabel.center.set(.5, -.4);  // just above the arrow's middle
  carrotLabel.renderOrder = 3;
  carrotLabel.visible = false;
  scene.add(carrotLabel);
  const light = Model3d.lights(renderer, scene), utc = D.path.find(p => p.utc)?.utc;
  const sunDir = utc ? Model3d.sunDirection(Date.parse(utc), ref.lat, ref.lon) : null;
  light.set(lightMode(), sunDir);
  sky.set(lightMode(), sunDir);
  const center = box.getCenter(new THREE.Vector3());
  const cam = (shared.cam || '').split(',').map(Number);
  delete shared.cam;
  if (saved) { camera.position.copy(saved.position); controls.target.copy(saved.target); }
  else if (cam.length === 6 && cam.every(Number.isFinite)) {  // from Copy link
    camera.position.set(cam[0], cam[1], cam[2]);
    controls.target.set(cam[3], cam[4], cam[5]);
  } else if ($('follow').checked && main.samples.length) {  // Follow: close behind and above the aircraft
    const at = main.byIndex.get(shownAt) || main.samples[0];
    controls.target.copy(at.v);
    camera.position.copy(at.v).add(new THREE.Vector3(.5, .45, .74).normalize().multiplyScalar(r * 14));
  } else {
    controls.target.set(center.x, box.max.y / 3, center.z);
    camera.position.set(center.x + size * .9, Math.max(box.max.y, size * .2) + size * .7, center.z + size * 1.1);
  }
  controls.update();
  scaleLabels(scene, camera, el.clientHeight);
  const resize = new ResizeObserver(() => {
    if (!el.clientWidth) return;
    renderer.setSize(el.clientWidth, el.clientHeight);
    camera.aspect = el.clientWidth / el.clientHeight; camera.updateProjectionMatrix();
    scaleLabels(scene, camera, el.clientHeight); render();
  });
  resize.observe(el);
  view3d = {renderer, scene, camera, controls, render, main, others, carrot, carrotArrow, carrotLabel, resize, light, sky, sunDir, ref, at, size, r,
    groundBox: ground, reach: r * 2.5};
  setGround3d();
  setBuildings3d();
  setPlan3d();
  setModels3d();
  MediaSync.scene3d();  // photo markers
}

// Flight-plan waypoints: made once when first shown, then only shown or hidden.
function setPlan3d() {
  const v = view3d;
  if (!v) return;
  const on = $('showPlan').checked;
  if (v.plan) v.plan.visible = on;
  else if (on) {
    v.plan = new THREE.Group();
    v.waypoints = addWaypoints(v.plan, v.at, v.size);  // the moved ones follow the time (moveWaypoints3d)
    v.scene.add(v.plan);
    scaleLabels(v.scene, v.camera, $('map3d').clientHeight);
    if (v.marker) update3d(shownAt);
  }
  v.render();
}
