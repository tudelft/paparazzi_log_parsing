// The velocity and acceleration of the aircraft in the 3D view: an arrow each from its centre, with the value at the
// tip. Off by default; the choices of View ▾ → 3D are kept in the address (?velocity=1, ?acceleration=1).
// From flight-*.js: D, view3d, shownAt, show(), Acceleration, LayerColors, Marks3d, MessageSeries, ViewOptions.
window.Motion3d = (() => {
  // full: the value that gives an arrow of FULL_RADII; other values in proportion
  const KINDS = {
    velocity: {box: 'velocityArrow', unit: 'm/s', full: 10},
    acceleration: {box: 'accelerationArrow', unit: 'm/s²', full: 5},
  };
  const FULL_RADII = 4;  // of the aircraft as drawn
  const FULL_MIN_PX = 120;  // and at least this on the screen, when zoomed out
  const SHAFT_PX = 3;  // the arrow is as thick on the screen at any zoom
  const HEAD_PX = 16;
  const HEAD_WIDTH_PX = 13;
  const MAX_HEAD = .5;  // of the length: a short arrow has a smaller head
  const MIN_LENGTH_PX = 8;  // a shorter arrow is not drawn
  const TEXT_PX = 13;
  const TEXT_OUTLINE_PX = 8;
  const TEXT_BESIDE = {x: .6, y: .8};  // how far the middle of the text is from the tip, in its width and height

  const isChosen = name => $(KINDS[name].box).checked;

  // ---- The arrows, hidden until place()

  // {velocity, acceleration}: {group, shaft, head, label, vector}; vector: north, east, down, null when not shown
  function create(scene) {
    return Object.fromEntries(Object.keys(KINDS).map(name => [name, createArrow(scene, LayerColors.of(name))]));
  }

  // Flat, along +y, 1 high and 1 wide: aimArrow() scales the parts and turns them to the camera
  function createArrow(scene, color) {
    const material = new THREE.MeshBasicMaterial({
      color,
      depthTest: false,  // seen through the aircraft
      transparent: true,
      side: THREE.DoubleSide,
    });
    const shaft = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0, .5, 0), material);
    const corners = [[0, 0], [-.5, -1], [.5, -1]].map(([x, y]) => new THREE.Vector3(x, y, 0));
    const head = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(corners), material);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({depthTest: false, sizeAttenuation: false}));
    const group = new THREE.Group();
    shaft.renderOrder = head.renderOrder = 2;
    label.renderOrder = 3;
    group.visible = label.visible = false;
    group.add(shaft, head);
    scene.add(group, label);
    return {group, shaft, head, label, color, vector: null};
  }

  // ---- At the time shown

  // around: the samples of the path at that time (Update3d), null: none. Not on an estimated part of the path.
  function place(around, time) {
    const {motion, marker} = view3d;
    const isShown = name => around != null && marker.visible && isChosen(name);
    motion.velocity.vector = isShown('velocity') ? velocityAt(around) : null;
    motion.acceleration.vector = isShown('acceleration') ? Acceleration.at(time) : null;
  }

  function velocityAt({from, to, fraction}) {
    const velocity = velocityOf(from.point);
    const next = velocity && to && velocityOf(to.point);
    if (!next) return velocity;
    const between = axis => velocity[axis] + (next[axis] - velocity[axis]) * fraction;
    return {north: between('north'), east: between('east'), down: between('down')};
  }

  function velocityOf(point) {
    const velocity = point.ins?.velocity_ned_ms;
    const isKnown = velocity && [velocity.north, velocity.east, velocity.down].every(Number.isFinite);
    return isKnown ? velocity : null;
  }

  // ---- Before each frame: the size on the screen depends on the camera

  function aim(camera, height) {
    if (!view3d.marker) return;
    for (const name of Object.keys(KINDS)) aimArrow(name, camera, height);
    keepApart(view3d.motion.velocity.label, view3d.motion.acceleration.label, camera, height);
  }

  function aimArrow(name, camera, height) {
    const {marker, aircraftRadius, motion: {[name]: arrow}} = view3d;
    const {group, shaft, head, label, vector} = arrow;
    group.visible = label.visible = false;
    if (!vector) return;
    const {north, east, down} = vector;
    const value = Math.hypot(north, east, down);
    const pixel = 1 / Marks3d.pixelsPerMetre(camera, height, marker.position);  // in metres
    const length = value / KINDS[name].full * Math.max(FULL_RADII * aircraftRadius, FULL_MIN_PX * pixel);
    if (length < MIN_LENGTH_PX * pixel) return;
    // along the path as drawn, also with the heights stretched; the length is that of the true value
    const direction = new THREE.Vector3(east, -down * ViewOptions.heightScale(), -north).normalize();
    const headLength = Math.min(HEAD_PX * pixel, length * MAX_HEAD);
    const headWidth = headLength * HEAD_WIDTH_PX / HEAD_PX;
    group.position.copy(marker.position);
    faceCamera(group, direction, camera);
    shaft.scale.set(SHAFT_PX * pixel, length - headLength, SHAFT_PX * pixel);
    head.position.y = length;
    head.scale.set(headWidth, headLength, headWidth);
    setText(arrow, `${value.toFixed(1)} ${KINDS[name].unit}`);
    Marks3d.scaleLabel(label, camera, height);
    label.position.copy(marker.position).addScaledVector(direction, length);
    putBeyondTip(label, marker.position, camera);
    group.visible = label.visible = true;
  }

  // Turned about its own direction, so that its flat side is seen
  function faceCamera(group, direction, camera) {
    const toCamera = camera.position.clone().sub(group.position);
    const side = direction.clone().cross(toCamera).normalize();
    const normal = side.clone().cross(direction);
    group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, direction, normal));
  }

  // The text on the side of the tip that the arrow points to on the screen
  function putBeyondTip(label, start, camera) {
    const from = start.clone().project(camera);
    const to = label.position.clone().project(camera);
    const across = (to.x - from.x) * camera.aspect;
    const up = to.y - from.y;
    const length = Math.hypot(across, up) || 1;
    label.center.set(.5 - TEXT_BESIDE.x * across / length, .5 - TEXT_BESIDE.y * up / length);
  }

  // Two short arrows the same way have their tips together: the lower text then goes below the other one
  function keepApart(first, second, camera, height) {
    if (!first.visible || !second.visible) return;
    const [a, b] = [first, second].map(label => middleOf(label, camera, height));
    const overlap = (a.height + b.height) / 2 - Math.abs(a.y - b.y);
    if (overlap <= 0 || Math.abs(a.x - b.x) >= (a.width + b.width) / 2) return;
    const lower = b.y >= a.y ? second : first;
    lower.center.y += overlap / lower.userData.sizePx[1];
  }

  // The middle and the size of a text on the screen, in pixels, y down
  function middleOf(label, camera, height) {
    const {x, y} = label.position.clone().project(camera);
    const [width, textHeight] = label.userData.sizePx;
    return {
      x: x * camera.aspect * height / 2 + (.5 - label.center.x) * width,
      y: -y * height / 2 - (.5 - label.center.y) * textHeight,
      width,
      height: textHeight,
    };
  }

  // Drawn again only when the text changes
  function setText({label, color}, text) {
    if (label.userData.text === text) return;
    label.userData.text = text;
    label.material.map?.dispose();
    Marks3d.setText(label, Marks3d.textTexture(text, LayerColors.darker(color), TEXT_OUTLINE_PX), TEXT_PX);
    label.material.needsUpdate = true;
  }

  // ---- The menu: only what this log has

  function renderMenu() {
    const hasVelocity = (D?.path || []).some(velocityOf);
    $('velocityBox').hidden = !hasVelocity;
    $('accelerationBox').hidden = !Acceleration.isLogged();
    $('motionBox').hidden = $('velocityBox').hidden && $('accelerationBox').hidden;
    for (const [name, {box}] of Object.entries(KINDS)) $(box).checked = getParam(name) === '1';
    if (!$('accelerationBox').hidden && isChosen('acceleration')) loadAcceleration();
  }

  // The first time the server reads the log for it, which can take a while
  async function loadAcceleration() {
    $('accelerationNote').textContent = 'reading the log…';
    $('accelerationNote').textContent = await Acceleration.load();
    update();
  }

  function update() {
    if (D?.path?.length) show(shownAt);
  }

  for (const [name, {box}] of Object.entries(KINDS)) {
    $(box).onchange = () => {
      setParam(name, isChosen(name) ? '1' : null);
      if (name === 'acceleration' && isChosen(name)) loadAcceleration();
      update();
    };
  }

  return {aim, create, place, renderMenu};
})();
