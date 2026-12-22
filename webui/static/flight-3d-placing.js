// Place 3D model… (administrators): drag the location's model over the ground, turn it with the ring and raise or
// lower it with the arrow (three.js TransformControls), or type the values; the flight path stays in view to line it
// up. Save stores the placement for the location (POST /api/admin/places/<id>/model), Cancel or Escape puts it back.
// From flight-*.js: D, view3d, heightScale(), loadScript(), Place3d.
window.Placing3d = (() => {
  const CONTROLS_URL = 'https://unpkg.com/three@0.147.0/examples/js/controls/TransformControls.js';
  const RING_COLOR = '#f0a020';
  const HANDLE_SIZE = 1.2;
  const HINT = 'Drag the model to move it over the ground · orange ring: turn · arrow: raise or lower';
  const FROM_CENTRE = 'From the centre of the location ';
  const FIELDS = [
    {key: 'east_m', label: 'East m', digits: 2, title: FROM_CENTRE},
    {key: 'north_m', label: 'North m', digits: 2, title: FROM_CENTRE},
    {key: 'height_m', label: 'Up m', digits: 2, title: FROM_CENTRE},
    {
      key: 'heading_deg',
      label: 'Heading °',
      digits: 1,
      title: 'Turned clockwise seen from above; 0: the model\'s +X points east',
    },
    {key: 'scale', label: 'Scale', digits: 6, title: 'Of the model\'s units to metres'},
  ];
  let placing = null;  // {view, model, bar, hint, hintText, turnRing, liftArrow, listeners}, null when not

  async function start() {
    $('showMenu').hidden = true;
    if (!$('buildings3d').checked) {
      $('buildings3d').checked = true;
      $('buildings3d').onchange();
    }
    const view = view3d;
    const model = D.place_model;
    if (!view?.place || !model || placing) return;
    try {
      if (!THREE.TransformControls) await loadScript(CONTROLS_URL);
    } catch {
      return;
    }
    if (view3d !== view || placing) return;  // rebuilt, closed or started twice meanwhile
    placing = {view, model, bar: addBar(model), listeners: new AbortController()};
    changeHint();
    addHandles();
    listen();
    showValues(model);
    view.render();
  }

  // Puts the model where it was, or at the saved placement
  function stop(session = placing, saved = null) {
    if (!session) return;
    const {view} = session;
    session.listeners.abort();
    for (const handle of [session.turnRing, session.liftArrow]) {
      handle.detach();
      view.scene.remove(handle);
      handle.dispose();
    }
    view.controls.enabled = true;
    session.bar.remove();
    $('map3d').style.cursor = '';
    if (session.hint) session.hint.textContent = session.hintText;
    placing = null;
    if (view3d !== view) return;
    Place3d.pose(view, saved || D.place_model);
    view.render();
  }

  // ---- The bar with the values

  function fieldHtml({key, label, title}, model) {
    const fullTitle = title === FROM_CENTRE ? title + esc(model.place || '') : title;
    return `<label title="${fullTitle}">${label}<input type="number" step="any" data-k="${key}"></label>`;
  }

  function barHtml(model) {
    return `<b title="${esc(model.name || '')}">Place ${esc(model.name || '3D model')}</b>
      ${FIELDS.map(field => fieldHtml(field, model)).join('')}
      <span class="err" role="alert"></span>
      <span class="acts">
        <button type="button" class="primary" data-a="save">Save</button>
        <button type="button" class="sec" data-a="cancel">Cancel</button>
      </span>`;
  }

  function addBar(model) {
    const bar = document.createElement('div');
    bar.className = 'place-bar';
    bar.innerHTML = barHtml(model);
    $('map3d').append(bar);
    bar.oninput = applyTyped;
    bar.querySelector('[data-a=cancel]').onclick = () => stop();
    bar.querySelector('[data-a=save]').onclick = save;
    return bar;
  }

  const inputOf = key => placing.bar.querySelector(`[data-k=${key}]`);

  function changeHint() {
    placing.hint = $('map3d').querySelector('.hint');
    placing.hintText = placing.hint?.textContent;
    if (placing.hint) placing.hint.textContent = HINT;
  }

  // The placement now: from the model's position and heading, and the typed scale
  function currentValues() {
    const {view, model} = placing;
    const {position, quaternion} = view.place;
    const centre = view.toLocal(model.lat, model.lon, 0);
    const east = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion);  // where the model's +X points
    const heading = Math.atan2(east.z, east.x) * 180 / Math.PI;
    const scale = +inputOf('scale').value;
    return {
      up: model.up,
      east_m: position.x - centre.x,
      north_m: centre.z - position.z,
      height_m: (position.y - centre.y) / heightScale(),
      heading_deg: (heading % 360 + 360) % 360,
      scale: scale > 0 ? scale : model.scale,
    };
  }

  // Not in the field that is being typed in
  function showValues(values = currentValues()) {
    for (const {key, digits} of FIELDS) {
      const input = inputOf(key);
      if (document.activeElement !== input) input.value = +values[key].toFixed(digits);
    }
  }

  function applyTyped() {
    const {view, model} = placing;
    const typed = Object.fromEntries(FIELDS.map(({key}) => [key, +inputOf(key).value]));
    if (!Object.values(typed).every(Number.isFinite) || !(typed.scale > 0)) return;
    Place3d.pose(view, {...model, ...typed});
    view.render();
  }

  async function save() {
    const session = placing;
    const {model, bar} = session;
    const error = bar.querySelector('.err');
    const values = currentValues();
    for (const {key, digits} of FIELDS) values[key] = +values[key].toFixed(digits);
    const form = new FormData();
    form.append('placement', JSON.stringify(values));
    error.textContent = '';
    const url = `/api/admin/places/${model.place_id}/model`;
    const response = await fetch(url, {method: 'POST', body: form}).catch(() => null);
    const answer = await response?.json().catch(() => ({}));
    if (!response?.ok) {
      error.textContent = answer?.error || 'Could not save the placement.';
      return;
    }
    D.place_model = answer.model || {...model, ...values};
    stop(session, D.place_model);
  }

  // ---- The ring and the arrow

  function addHandles() {
    const {view} = placing;
    const createHandle = mode => {
      const handle = new THREE.TransformControls(view.camera, view.renderer.domElement);
      handle.setMode(mode);
      handle.showX = handle.showZ = false;
      return handle;
    };
    placing.turnRing = createHandle('rotate');
    placing.turnRing.setSpace('world');
    placing.liftArrow = createHandle('translate');
    for (const handle of [placing.turnRing, placing.liftArrow]) {
      handle.size = HANDLE_SIZE;
      handle.attach(view.place);
      handle.addEventListener('change', view.render);
      handle.addEventListener('objectChange', () => showValues());
      handle.addEventListener('dragging-changed', event => { view.controls.enabled = !event.value; });
      view.scene.add(handle);
    }
    placing.turnRing.traverse(part => {
      if (part.material?.color && part.name === 'Y') part.material.color.set(RING_COLOR);
    });
  }

  // ---- Dragging the model itself over the ground: on a level plane at the height where it is held

  function listen() {
    const {view, turnRing, liftArrow, listeners} = placing;
    const element = $('map3d');
    const canvas = view.renderer.domElement;
    const ray = new THREE.Raycaster();
    const plane = new THREE.Plane();
    const held = new THREE.Vector3();  // from the model's position to where it is held
    let pointer = null;  // the id of the pointer that drags the model

    const isOnHandle = () => turnRing.axis || liftArrow.axis;
    const aimRay = event => {
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width * 2 - 1;
      const y = -(event.clientY - rect.top) / rect.height * 2 + 1;
      ray.setFromCamera(new THREE.Vector2(x, y), view.camera);
    };
    const touched = () => ray.intersectObject(view.place, true)[0];

    const onDown = event => {
      if (event.button !== 0 || event.target !== canvas) return;
      for (const handle of [turnRing, liftArrow]) handle.pointerHover(handle._getPointer(event));
      if (isOnHandle()) return;  // its own drag
      aimRay(event);
      const hit = touched();
      if (!hit) return;
      event.stopPropagation();  // not to OrbitControls
      plane.set(new THREE.Vector3(0, 1, 0), -hit.point.y);
      held.copy(hit.point).sub(view.place.position);
      pointer = event.pointerId;
      canvas.setPointerCapture(pointer);
      element.style.cursor = 'grabbing';
    };

    const onMove = event => {
      const isDragging = pointer === event.pointerId;
      const isHovering = pointer == null && !isOnHandle() && event.target === canvas;
      if (!isDragging && !isHovering) return;
      aimRay(event);
      if (isHovering) {
        element.style.cursor = touched() ? 'grab' : '';
        return;
      }
      const position = ray.ray.intersectPlane(plane, new THREE.Vector3());
      if (!position) return;
      view.place.position.x = position.x - held.x;
      view.place.position.z = position.z - held.z;
      showValues();
      view.render();
    };

    const onUp = event => {
      if (pointer !== event.pointerId) return;
      pointer = null;
      element.style.cursor = '';
    };

    const onKey = event => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      stop();
    };

    const {signal} = listeners;
    element.addEventListener('pointerdown', onDown, {capture: true, signal});
    element.addEventListener('pointermove', onMove, {signal});
    element.addEventListener('pointerup', onUp, {signal});
    document.addEventListener('keydown', onKey, {capture: true, signal});
  }

  $('placeModelBtn').onclick = start;
  return {stop: () => stop()};
})();
