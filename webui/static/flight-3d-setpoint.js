// The setpoint in the 3D view: the requested attitude as a see-through outline on the aircraft (the ghost), and the
// position target as a small dot with an arrow to it and the distance.
// From flight-*.js: view3d, Attitude3d, LayerColors, Marks3d, TargetArrow, ViewOptions.
window.Setpoint3d = (() => {
  const GHOST_SCALE = 1.04;  // just outside the model when both agree
  const EDGE_ANGLE_DEG = 1;  // sharper edges are outlined
  const EDGE_ANGLE_UPLOADED_DEG = 30;  // fewer lines on a detailed model
  const TARGET_SIZE = .003;  // radius of the dot, of the size of the flight
  const MIN_TARGET_M = .2;
  const HEAD_PX = 14;  // length and width of the arrow head
  const HEAD_WIDTH_PX = 9;
  const MIN_ARROW_HEADS = 1.5;  // a shorter arrow is not drawn
  const TEXT_PX = 12;
  const TEXT_OUTLINE_PX = 8;

  // ---- The ghost

  // It mirrors the model's parts, so moving parts (rotors, tilting wings, flaps) move on the ghost as on the aircraft:
  // only the attitude differs. userData.sync() copies the poses of the parts (before each frame while it is shown).
  function createGhost(model) {
    const color = LayerColors.of('setpoint');
    const edge = new THREE.LineBasicMaterial({color, depthTest: false, transparent: true, opacity: .5});
    const face = new THREE.MeshBasicMaterial({color, transparent: true, opacity: .08, depthWrite: false});
    const edgeAngle = model.userData.uploaded ? EDGE_ANGLE_UPLOADED_DEG : EDGE_ANGLE_DEG;
    const pairs = [];  // [part of the model, part of the ghost]; not the model itself: its attitude is the aircraft's
    const copyOf = part => {
      const copy = part.isMesh ? new THREE.Mesh(part.geometry, face) : new THREE.Group();
      if (part.isMesh) copy.add(new THREE.LineSegments(new THREE.EdgesGeometry(part.geometry, edgeAngle), edge));
      if (part !== model) pairs.push([part, copy]);
      for (const child of part.children) {
        if (child.isMesh || child.isGroup || child.children.length) copy.add(copyOf(child));
      }
      return copy;
    };
    const inner = copyOf(model);
    const ghost = new THREE.Group();
    ghost.add(inner);
    ghost.scale.setScalar(GHOST_SCALE);
    ghost.userData.sync = () => {
      inner.scale.copy(model.scale);
      for (const [part, copy] of pairs) copyPose(part, copy);
    };
    ghost.userData.sync();
    return ghost;
  }

  function copyPose(from, to) {
    to.position.copy(from.position);
    to.quaternion.copy(from.quaternion);
    to.scale.copy(from.scale);
    to.visible = from.visible;
  }

  // ---- The position target

  // Its dot, arrow and distance, hidden until place()
  function createTarget(scene, size) {
    const dot = Marks3d.dot(LayerColors.of('setpoint'), Math.max(size * TARGET_SIZE, MIN_TARGET_M));
    const arrow = createArrow();
    const label = new THREE.Sprite(new THREE.SpriteMaterial({depthTest: false, sizeAttenuation: false}));
    label.center.set(.5, -.4);  // just above the arrow's middle
    label.renderOrder = 3;
    dot.visible = arrow.visible = label.visible = false;
    scene.add(dot, arrow, label);
    return {dot, arrow, label};
  }

  function createArrow() {
    const arrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1, LayerColors.of('arrow'));
    for (const part of [arrow.line, arrow.cone]) {  // seen through the aircraft, as the ghost
      Object.assign(part.material, {depthTest: false, transparent: true, opacity: .9});
      part.renderOrder = 2;
    }
    return arrow;
  }

  // The arrow from the aircraft to the edge of the dot; its head a fixed size on screen (so before each frame)
  function aimArrow(camera, height) {
    const {target: {dot, arrow, label}, marker} = view3d;
    arrow.visible = label.visible = false;
    if (!dot.visible || !marker.visible || !TargetArrow.isShown()) return;
    const offset = dot.position.clone().sub(marker.position);
    if (TargetArrow.hasDistance()) {
      const lift = marker.userData.lift || 0;  // drawn above its path point, near the ground (Standing3d)
      setDistance(label, offset.clone().setY(offset.y + lift));
      Marks3d.scaleLabel(label, camera, height);
      label.position.lerpVectors(marker.position, dot.position, .5);
      label.visible = true;
    }
    const pixel = 1 / Marks3d.pixelsPerMetre(camera, height, dot.position);  // in metres
    const length = offset.length() - dot.userData.radius * dot.scale.x;
    if (length < HEAD_PX * pixel * MIN_ARROW_HEADS) return;  // the target on the aircraft: the dot alone
    arrow.position.copy(marker.position);
    arrow.setDirection(offset.normalize());
    arrow.setLength(length, HEAD_PX * pixel, HEAD_WIDTH_PX * pixel);
    arrow.visible = true;
  }

  // In metres, at the true height, also with the heights stretched; drawn again only when the text changes
  function setDistance(label, offset) {
    const up = offset.y / ViewOptions.heightScale();
    const text = TargetArrow.labelText(offset.clone().setY(up).length(), up);
    if (label.userData.text === text) return;
    label.userData.text = text;
    label.material.map?.dispose();
    const color = LayerColors.darker(LayerColors.of('arrow'));
    Marks3d.setText(label, Marks3d.textTexture(text, color, TEXT_OUTLINE_PX), TEXT_PX);
    label.material.needsUpdate = true;
  }

  // ---- At the time shown

  // around: the samples with a setpoint at that time (Update3d), null: none
  function place(around) {
    const {ghost, target: {dot}, marker} = view3d;
    ghost.visible = dot.visible = false;
    if (!$('ghost').checked || !around || !marker.visible) return;
    const offset = offsetAt(around);
    if (offset) {
      dot.position.copy(marker.position).add(offset);
      dot.position.y -= marker.userData.lift || 0;  // from its path point
      dot.visible = true;
    }
    const attitude = marker.userData.hasAttitude && Attitude3d.blend(around, requestedAttitude);
    if (!attitude) return;
    ghost.position.copy(marker.position);
    ghost.quaternion.copy(attitude);
    ghost.visible = true;
  }

  // From the aircraft to the position target, null when none is logged
  function offsetAt({from, to, fraction}) {
    const offset = offsetOf(from.point);
    const next = offset && to && offsetOf(to.point);
    if (next) offset.lerp(next, fraction);
    return offset;
  }

  function offsetOf(point) {
    const {east, north, up} = point.setpoint.offset_m || {};
    if (!Number.isFinite(east) || !Number.isFinite(north)) return null;
    return new THREE.Vector3(east, (up ?? 0) * ViewOptions.heightScale(), -north);
  }

  // Logged as a quaternion (parser 1.20.0), else Euler angles (missing yaw: the measured one)
  function requestedAttitude(point) {
    const {quaternion, euler_deg: angles} = point.setpoint;
    const attitude = Attitude3d.quaternion({quaternion});
    if (attitude || !angles) return attitude;
    return Attitude3d.fromEuler({...angles, yaw: angles.yaw ?? point.attitude?.euler_deg?.yaw});
  }

  return {aimArrow, createGhost, createTarget, place};
})();
