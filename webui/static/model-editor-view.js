// The preview of the 3D model dialog (three.js): the model with its moving parts, a grid and an arrow at the nose, the
// marks of the part in focus, and picking a pivot on the model.
// From theme-base.js: loadThemeScript(). From model3d.js: Model3d, THREE. From flight-resolution.js, loaded here on
// other pages than the flight page: AutoResolution. From model-editor-*.js: ModelEditorDialog, ModelEditorFlight,
// ModelEditorPanel, ModelEditorParts, ModelEditorState, ModelEditorValues.
window.ModelEditorView = (() => {
  const CONTROLS_URL = 'https://unpkg.com/three@0.147.0/examples/js/controls/OrbitControls.js';
  const CLICK_MOVE_PX = 4;  // moved further with the button down: turning the view, not a click
  const RED = 0xcf222e;
  const BLUE = 0x1f6feb;
  const $ = id => document.getElementById(id);

  // ---- Start and stop

  function createScene() {
    const scene = new THREE.Scene();
    const background = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    scene.background = new THREE.Color(background || '#f6f8fa');
    const grid = new THREE.GridHelper(6, 12, 0x8c959f, 0xd0d7de);
    grid.position.y = -1.6;
    const forward = new THREE.Vector3(0, 0, -1);
    const noseArrow = new THREE.ArrowHelper(forward, new THREE.Vector3(0, 0, -1.5), .9, RED, .28, .18);
    scene.add(grid, noseArrow);
    return scene;
  }

  // Of the part in focus: a blue box around it, its pivot and axis in red
  function createMarks(scene) {
    const box = new THREE.Box3Helper(new THREE.Box3(), BLUE);
    const pivot = new THREE.Mesh(new THREE.SphereGeometry(.035, 16, 12),
      new THREE.MeshBasicMaterial({color: RED, depthTest: false}));
    const axisLine = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), .6, RED, .12, .07);
    for (const mark of [box, pivot, axisLine]) {
      mark.visible = false;
      mark.renderOrder = 2;
      scene.add(mark);
    }
    return {box, pivot, axisLine};
  }

  function createView() {
    const renderer = new THREE.WebGLRenderer({antialias: true});
    $('meView').prepend(renderer.domElement);
    const scene = createScene();
    const light = Model3d.lights(renderer, scene);  // as in the flight's 3D view, the sun high on the right
    const camera = new THREE.PerspectiveCamera(40, 1, .01, 100);
    camera.position.set(3.4, 2.2, 3.6);
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0, 0);
    const resolution = AutoResolution.create({
      kind: 'model',
      renderer,
      element: $('meView'),
      redraw: () => renderer.render(scene, camera),
      hasCssSize: true,
    });
    return {renderer, scene, camera, controls, resolution, light, ...createMarks(scene), model: null,
      markedPart: null, pressedAt: null};
  }

  function fitToDialog({resolution, camera}) {
    const {clientWidth: width, clientHeight: height} = $('meView');
    if (!width || !height) return;
    resolution.fit();
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  function drawFrame(view, now) {
    const editor = ModelEditorState.current;
    if (!editor?.view) return;
    editor.view.frame = requestAnimationFrame(next => drawFrame(view, next));
    view.controls.update();
    ModelEditorFlight.play(now);
    const {model} = editor.view;
    if (model) {
      Model3d.pose(model, editor.flightSample?.actuators, now / 1000, editor.testValues);
      showMarks();
    }
    view.renderer.render(view.scene, view.camera);
    view.resolution.drawn();
  }

  async function start(editor) {
    await Model3d.prepare();
    if (!THREE.OrbitControls) await loadThemeScript(CONTROLS_URL);
    if (!window.AutoResolution) await loadThemeScript('/flight-resolution.js');
    if (ModelEditorState.current !== editor) return;
    const view = createView();
    editor.view = view;
    view.resize = new ResizeObserver(() => fitToDialog(view));
    view.resize.observe($('meView'));
    fitToDialog(view);
    view.renderer.domElement.addEventListener('pointerdown', ({clientX, clientY}) => {
      view.pressedAt = [clientX, clientY];
    });
    view.renderer.domElement.addEventListener('click', pick);
    view.frame = requestAnimationFrame(now => drawFrame(view, now));
    rebuild();
  }

  function stop() {
    const editor = ModelEditorState.current;
    if (!editor) return;
    stopPicking();
    if (!editor.view) return;
    const {frame, resize, resolution, light, renderer} = editor.view;
    cancelAnimationFrame(frame);
    resolution.stop();
    resize.disconnect();
    light.dispose();
    renderer.dispose();
    renderer.domElement.remove();
    editor.view = null;
  }

  // ---- The model

  // Makes the model again, after a change of its file, axes or parts
  function rebuild() {
    const editor = ModelEditorState.current;
    const view = editor?.view;
    if (!view) return;
    if (view.model) view.scene.remove(view.model);
    view.model = editor.template ? createModel(editor) : null;
    if (view.model) view.scene.add(view.model);
    view.light.set('sun');  // also for the model's new materials
    view.light.aim(new THREE.Vector3(), 2.2);
    highlight(editor.focusedPart);
  }

  function createModel(editor) {
    const {template, parts, partTemplates} = editor;
    if (ModelEditorValues.areAcross(...editor.axes.split(','))) editor.drawnAxes = editor.axes;
    const templateOf = part => part.key ? partTemplates.get(part.key) : Model3d.loaded(part);
    const model = Model3d.instance(template, {axes: editor.drawnAxes, parts}, 1, null, true, templateOf);
    model.traverse(object => { object.castShadow = object.isMesh; });
    return model;
  }

  // ---- The marks of a part

  // The part under the pointer or in focus, by number; null for none
  function highlight(index) {
    const view = ModelEditorState.current?.view;
    if (!view) return;
    view.markedPart = index;
    showMarks();
  }

  function showMarks() {
    const {model, markedPart, box, pivot, axisLine} = ModelEditorState.current.view;
    const moving = model?.userData.moving.find(({index}) => index === markedPart);
    box.visible = pivot.visible = axisLine.visible = !!moving;
    if (!moving) return;
    model.updateMatrixWorld(true);
    box.box.setFromObject(moving.node);
    moving.hinge.getWorldPosition(pivot.position);
    axisLine.position.copy(pivot.position);
    const turned = moving.hinge.parent.getWorldQuaternion(new THREE.Quaternion());
    axisLine.setDirection(moving.axis.clone().applyQuaternion(turned).normalize());
  }

  // ---- Picking a pivot: the next click on the model sets it

  function setPicking(index) {
    const editor = ModelEditorState.current;
    const isPicking = index != null;
    editor.pickingPart = index;
    $('meView').classList.toggle('picking', isPicking);
    $('meHint').textContent = isPicking
      ? `Click on the model where ${ModelEditorParts.nameOf(editor.parts[index])} turns`
      : ModelEditorDialog.VIEW_HINT;
  }

  const togglePicking = index => setPicking(ModelEditorState.current.pickingPart === index ? null : index);

  function stopPicking() {
    if (ModelEditorState.current.pickingPart != null) setPicking(null);
  }

  function hasTurned({clientX, clientY}, {pressedAt}) {
    return !!pressedAt && Math.hypot(clientX - pressedAt[0], clientY - pressedAt[1]) > CLICK_MOVE_PX;
  }

  // The clicked point of the model, in the file's coordinates; null next to the model
  function pointAt(event, {camera, model}) {
    const area = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - area.left) / area.width * 2 - 1;
    const y = -(event.clientY - area.top) / area.height * 2 + 1;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x, y), camera);
    const hit = ray.intersectObject(model, true).find(({object}) => object.isMesh);
    return hit ? model.userData.root.worldToLocal(hit.point.clone()) : null;
  }

  function pick(event) {
    const editor = ModelEditorState.current;
    const index = editor.pickingPart;
    if (index == null || !editor.view.model || hasTurned(event, editor.view)) return;
    const point = pointAt(event, editor.view);
    if (!point) return;
    delete editor.parts[index].pivotText;
    editor.parts[index].pivot = point.toArray().map(value => +value.toPrecision(6));
    editor.focusedPart = index;
    setPicking(null);
    ModelEditorPanel.render();
    rebuild();
  }

  return {highlight, rebuild, start, stop, stopPicking, togglePicking};
})();
