// Builds and closes the 3D view. Sets view3d (flight-base.js), the state the flight-3d-*.js files share:
// - renderer, scene, camera, controls (OrbitControls), resize (observer), resolution (AutoResolution),
//   render(): draws a frame
// - origin {lat, lon} and toLocal(lat, lon, height): the local metres of Track3d
// - main (track of this flight), others [{track, color, model, file, marker}] (overlapping flights)
// - size of the flight, aircraftRadius, shadowReach (all in metres), groundBox
// - light, sky, sunDirection (Light3d); target: the position target (Setpoint3d); motion: the arrows
//   of Motion3d
// - set later: marker, ghost, spinFrame (Aircraft3d), ground, land, buildings (Ground3d), place (Place3d), plan,
//   planDots, movedWaypoints (Waypoints3d)
// From flight-*.js: D, shownAt, IS_TOUCH, ZOOM_KEY, mapPos(), geographicPosition(), LayerColors, Overlap, PathWindow,
// ViewLink, ViewSwitch, AutoResolution and the other flight-3d-*.js files.
// From other files: Model3d, World3d, MediaSync.
window.Scene3d = (() => {
  const FIELD_OF_VIEW_DEG = 45;
  const NEAR_M = .1;
  const FAR_M = 1e6;
  const MIN_CAMERA_HEIGHT_M = .3;  // above the ground
  const MIN_SLOPE = .02;  // of the view down to a target on (or below) the ground: camera height per metre of distance
  const MIN_SIZE_M = 40;
  const AIRCRAFT_SIZE = .008;  // a bit larger than life, to show from further away: about 8 m on a 1 km flight
  const MIN_AIRCRAFT_M = 1;
  const MIN_END_DOT_M = .2;
  const GROUND_MARGIN = 1.5;  // of the size of the flight: the detailed ground reaches past the camera
  const MIN_GROUND_MARGIN_M = 300;
  const FOLLOW_DISTANCE = 14;  // of the size of the aircraft
  let lastRun = 0;

  async function build() {
    const run = ++lastRun;
    try {
      await ThreeLibrary.load();
      await Model3d.prepare();
    } catch {
      ViewSwitch.disable3d({canRetry: true});
      return;
    }
    const flights = await Overlap.loadShown();
    await loadModels(flights);
    if (run !== lastRun || !ViewSwitch.is3d()) return;  // built again or closed meanwhile
    const lastLook = view3d && {position: view3d.camera.position.clone(), target: view3d.controls.target.clone()};
    dispose();
    const first = D.path.find(point => geographicPosition(mapPos(point)));
    const renderer = first && createRenderer();  // without a position the map says why there is no path
    if (!renderer) {
      ViewSwitch.disable3d();
      return;
    }
    view3d = createView(renderer, mapPos(first), flights, lastLook);
    PathWindow.update();
    Ground3d.replace();
    Ground3d.toggleBuildings();
    Waypoints3d.toggle();
    Aircraft3d.replace();
    MediaSync.scene3d();  // photo markers
  }

  function dispose() {
    if (!view3d) return;
    Placing3d.stop();
    cancelAnimationFrame(view3d.spinFrame);
    view3d.resize.disconnect();
    view3d.resolution.stop();
    view3d.light.dispose();
    view3d.renderer.dispose();
    view3d = null;
    $('map3d').replaceChildren();
  }

  function loadModels(flights) {
    const own = Aircraft3d.chosenKind() === 'custom' ? [D.aircraft_model_file] : [];
    const others = flights.filter(flight => flight.model === 'custom').map(flight => flight.file);
    return Promise.all([...own, D.place_model, ...others].map(file => Model3d.load(file)));
  }

  // ---- The scene

  function createView(renderer, origin, flights, lastLook) {
    const element = $('map3d');
    element.replaceChildren(renderer.domElement);
    element.insertAdjacentHTML('beforeend', hintHtml());
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      FIELD_OF_VIEW_DEG, element.clientWidth / element.clientHeight, NEAR_M, FAR_M);
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    keepAboveGround(controls, camera);
    const view = {renderer, scene, camera, controls, origin, toLocal: Track3d.localFrame(origin)};
    view.resolution = AutoResolution.create({kind: '3d', renderer, element, redraw: () => view.render()});
    view.resolution.fit();
    view.render = () => {
      if (view3d !== view) return;
      drawFrame(view, element.clientHeight);
      view.resolution.drawn();
    };
    controls.addEventListener('change', view.render);
    const box = addTracks(view, flights);
    view.groundBox = groundBox(view, box);
    addMarks(view);
    addLight(view);
    look(view, box, lastLook);
    Marks3d.scaleLabels(scene, camera, element.clientHeight);
    view.resize = new ResizeObserver(() => fitTo(view, element));
    view.resize.observe(element);
    return view;
  }

  function createRenderer() {
    try {
      return new THREE.WebGLRenderer({antialias: true});
    } catch {
      return null;  // no WebGL
    }
  }

  function hintHtml() {
    const gestures = IS_TOUCH ? 'Drag to rotate · two fingers to pan and zoom'
      : `Drag to rotate · right-drag to pan · <span class="zoom-key">${ZOOM_KEY} + </span>scroll to zoom`;
    return `<span class="hint">${gestures} · height above the first recorded position</span>`;
  }

  const otherPosition = point => geographicPosition(point.ins) ? point.ins : point.position;

  // The paths of this flight and the overlapping ones; sets the sizes and returns the box around the paths
  function addTracks(view, flights) {
    const {scene, toLocal} = view;
    view.main = Track3d.create(D.path, mapPos, toLocal);
    Track3d.draw(scene, view.main, LayerColors.of('path'));
    view.others = flights.filter(flight => flight.samples.length).map(({samples, color, model, file}) => {
      const track = Track3d.create(samples, otherPosition, toLocal);
      Track3d.draw(scene, track, color, .9);
      return {track, color, model, file};
    });
    const samples = [view.main, ...view.others.map(other => other.track)].flatMap(track => track.samples);
    const box = new THREE.Box3().setFromPoints(samples.map(sample => sample.position));
    view.size = Math.max(box.max.x - box.min.x, box.max.z - box.min.z, box.max.y, MIN_SIZE_M);
    view.aircraftRadius = Math.max(view.size * AIRCRAFT_SIZE, MIN_AIRCRAFT_M);
    view.shadowReach = view.aircraftRadius * 2.5;
    return box;
  }

  // The ground covers the paths and the waypoints, with a wide margin around them
  function groundBox({toLocal, size}, pathBox) {
    const box = pathBox.clone();
    const waypoints = [...(D.flight_plan?.waypoints || []), ...(D.waypoint_moves || [])];
    for (const waypoint of waypoints) {
      if (!geographicPosition(waypoint) || Waypoints3d.isHidden(waypoint)) continue;
      box.expandByPoint(toLocal(waypoint.lat, waypoint.lon, 0));
    }
    const margin = Math.max(size * GROUND_MARGIN, MIN_GROUND_MARGIN_M);
    return box.expandByVector(new THREE.Vector3(margin, 0, margin));
  }

  function addMarks(view) {
    const {scene, main, size} = view;
    Track3d.drawBreaks(scene, main, size);
    view.sky = World3d.sky(scene, size);
    Track3d.drawEnds(scene, main, Math.max(view.aircraftRadius * .2, MIN_END_DOT_M));
    view.target = Setpoint3d.createTarget(scene, size);
    view.motion = Motion3d.create(scene);
  }

  function addLight(view) {
    view.light = Model3d.lights(view.renderer, view.scene);
    view.sunDirection = Light3d.sunDirection(view.origin);
    Light3d.apply(view);
  }

  // ---- The camera

  // The camera may look up from below a target in the air, down to just above the ground (y = 0). The lowest angle
  // depends on the target and the distance, which update() itself changes (pan, zoom): once more when it ends too low.
  function keepAboveGround(controls, camera) {
    const update = controls.update;
    const lowestAngle = () => {
      const distance = Math.max(camera.position.distanceTo(controls.target), 1e-6);
      const slope = Math.min((MIN_CAMERA_HEIGHT_M - controls.target.y) / distance, MIN_SLOPE);
      return Math.acos(Math.max(slope, -1));
    };
    controls.update = () => {
      controls.maxPolarAngle = lowestAngle();
      const isChanged = update();
      controls.maxPolarAngle = lowestAngle();
      const isTooLow = controls.getPolarAngle() > controls.maxPolarAngle + 1e-6;
      return isTooLow ? update() : isChanged;
    };
  }

  // As before a rebuild, else from the link (Copy link), else close behind the aircraft (Follow), else the whole flight
  function look({camera, controls, main, size, aircraftRadius}, box, lastLook) {
    const linked = (ViewLink.take('cam') || '').split(',').map(Number);
    if (lastLook) {
      camera.position.copy(lastLook.position);
      controls.target.copy(lastLook.target);
    } else if (linked.length === 6 && linked.every(Number.isFinite)) {
      camera.position.fromArray(linked);
      controls.target.fromArray(linked, 3);
    } else if ($('follow').checked && main.samples.length) {
      const {position} = main.byIndex.get(shownAt) || main.samples[0];
      const behind = new THREE.Vector3(.5, .45, .74).normalize().multiplyScalar(aircraftRadius * FOLLOW_DISTANCE);
      controls.target.copy(position);
      camera.position.copy(position).add(behind);
    } else {
      const centre = box.getCenter(new THREE.Vector3());
      const height = Math.max(box.max.y, size * .2) + size * .7;
      controls.target.set(centre.x, box.max.y / 3, centre.z);
      camera.position.set(centre.x + size * .9, height, centre.z + size * 1.1);
    }
    controls.update();
  }

  function fitTo({resolution, scene, camera, render}, {clientWidth, clientHeight}) {
    if (!clientWidth) return;
    resolution.fit();
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
    Marks3d.scaleLabels(scene, camera, clientHeight);
    render();
  }

  function drawFrame({renderer, scene, camera, controls, ghost, land, plan, planDots, target}, height) {
    if (ghost?.visible) ghost.userData.sync();  // its moving parts as the aircraft's
    land?.near(controls.target, camera.position.distanceTo(controls.target));  // sharp ground where looked at
    Marks3d.scaleDots([...(plan?.visible ? planDots : []), target.dot], camera, height);
    Setpoint3d.aimArrow(camera, height);
    Motion3d.aim(camera, height);
    renderer.render(scene, camera);
  }

  return {build, dispose};
})();
