// Ground, buildings and the location's own model in the 3D view.

// The parts of the 3D view that View ▾ changes, each changed on its own (no rebuild of the rest, no flashing).
const ball3d = (color, r) => new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), new THREE.MeshBasicMaterial({color}));
function disposeTree(root) {
  root.traverse(o => {
    o.geometry?.dispose();
    for (const m of [o.material].flat()) { m?.map?.dispose(); m?.dispose(); }
  });
}
const groundSource = () => $('ground3d').value === 'aerial' && !$('ground3d').hidden ? 'aerial' : 'map';
// The ground: map or aerial photo, replaced as a whole.
function setGround3d() {
  const v = view3d;
  if (!v) return;
  if (v.groundGroup) { v.scene.remove(v.groundGroup); disposeTree(v.groundGroup); }
  v.groundGroup = new THREE.Group();
  v.scene.add(v.groundGroup);
  v.land = World3d.ground(v.groundGroup, v.groundBox, v.ref, v.at, v.render, groundSource());
  v.render();
}
// Buildings: loaded once when first shown, then only shown or hidden. Not around an indoor flight (OptiTrack): the
// flight is inside that building.
function setBuildings3d() {
  const v = view3d;
  if (!v) return;
  const on = $('buildings3d').checked;
  if (v.buildings) v.buildings.visible = on;
  else if (on) {
    v.buildings = new THREE.Group();
    v.scene.add(v.buildings);
    const within = D.path.filter((p, i) => i % Math.max(1, Math.floor(D.path.length / 50)) === 0).map(mapPos)
      .filter(geographicPosition).map(q => [q.lat, q.lon]);
    World3d.buildings(v.buildings, v.groundBox, v.ref, v.at, v.render, {scale: heightScale(), within, live: () => view3d === v});
  }
  setPlace3d(on);
  v.render();
}
// The location's own 3D model (an indoor flight arena), shown with the buildings: in metres around the location's
// centre, its up axis turned up, then turned clockwise by its heading (0: the model's +x to the east). v.place holds
// the position and heading, its child the scale (stretched with the heights), and that the model with its up axis.
function setPlace3d(on) {
  const v = view3d, m = D.place_model, template = Model3d.loaded(m);
  $('placeModelBtn').hidden = !(me?.is_admin && template);
  if (!v || !template) return;
  if (!v.place && on) {
    const model = template.clone(true), up = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]}[m.up[1]];
    const grey = new THREE.MeshStandardMaterial({color: '#b8bcc2', roughness: .8, metalness: 0, side: THREE.DoubleSide});
    model.traverse(o => { if (o.isMesh && !o.userData.ownMaterial) o.material = grey; });
    model.quaternion.setFromUnitVectors(new THREE.Vector3(...up).multiplyScalar(m.up[0] === '-' ? -1 : 1), new THREE.Vector3(0, 1, 0));
    const scaled = new THREE.Group();
    scaled.add(model);
    v.place = new THREE.Group();
    v.place.add(scaled);
    posePlace3d(v, m);
    v.scene.add(v.place);
  }
  if (v.place) v.place.visible = on;
}
function posePlace3d(v, m) {
  const hs = heightScale();
  v.place.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -m.heading_deg * Math.PI / 180);
  v.place.children[0].scale.set(m.scale, m.scale * hs, m.scale);
  v.place.position.copy(v.at(m.lat, m.lon, m.height_m * hs)).add(new THREE.Vector3(m.east_m, 0, -m.north_m));
}
