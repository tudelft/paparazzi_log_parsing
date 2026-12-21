// Place 3D model… (administrators): puts the location's model in its place.

// Place 3D model… (administrators): drag the model over the ground, turn it with the ring and raise or lower it with
// the arrow (three.js TransformControls), or type the values; the flight path stays in view to line it up. Save stores
// the placement for the location (POST /api/admin/places/<id>/model), Cancel or Escape puts it back.
let placing = null;
const PLACE_FIELDS = [['east_m', 'East m', 2], ['north_m', 'North m', 2], ['height_m', 'Up m', 2], ['heading_deg', 'Heading °', 1], ['scale', 'Scale', 6]];
async function startPlacing() {
  $('showMenu').hidden = true;
  if (!$('buildings3d').checked) { $('buildings3d').checked = true; $('buildings3d').onchange(); }
  const v = view3d, m = D.place_model;
  if (!v?.place || !m || placing) return;
  try { if (!THREE.TransformControls) await loadScript('https://unpkg.com/three@0.147.0/examples/js/controls/TransformControls.js'); } catch { return; }
  if (view3d !== v) return;
  const el = $('map3d'), bar = document.createElement('div');
  bar.className = 'place-bar';
  bar.innerHTML = `<b title="${esc(m.name || '')}">Place ${esc(m.name || '3D model')}</b>${PLACE_FIELDS.map(([k, label]) =>
    `<label title="${k === 'heading_deg' ? 'Turned clockwise seen from above; 0: the model\'s +X points east' : k === 'scale' ? 'Of the model\'s units to metres' : 'From the centre of the location ' + esc(m.place || '')}">${label}<input type="number" step="any" data-k="${k}"></label>`).join('')}
    <span class="err" role="alert"></span><span class="acts"><button type="button" class="primary" data-a="save">Save</button><button type="button" class="sec" data-a="cancel">Cancel</button></span>`;
  el.append(bar);
  const hint = el.querySelector('.hint'), hintText = hint?.textContent;
  if (hint) hint.textContent = 'Drag the model to move it over the ground · orange ring: turn · arrow: raise or lower';
  const turn = new THREE.TransformControls(v.camera, v.renderer.domElement), lift = new THREE.TransformControls(v.camera, v.renderer.domElement);
  turn.setMode('rotate'); turn.showX = turn.showZ = false; turn.setSpace('world');
  lift.setMode('translate'); lift.showX = lift.showZ = false;
  const size = Math.max(new THREE.Box3().setFromObject(v.place).getSize(new THREE.Vector3()).length(), 1);
  for (const c of [turn, lift]) {
    c.size = 1.2;
    c.attach(v.place);
    c.addEventListener('change', v.render);
    c.addEventListener('objectChange', () => show());
    c.addEventListener('dragging-changed', e => { v.controls.enabled = !e.value; });
    v.scene.add(c);
  }
  turn.traverse(o => { if (o.material?.color && o.name === 'Y') o.material.color.set('#f0a020'); });
  // the values now, from the model's position and heading (and the typed scale)
  const values = () => {
    const base = v.at(m.lat, m.lon, 0), p = v.place.position, x = new THREE.Vector3(1, 0, 0).applyQuaternion(v.place.quaternion);
    const scale = +bar.querySelector('[data-k=scale]').value;
    return {up: m.up, east_m: p.x - base.x, north_m: base.z - p.z, height_m: (p.y - base.y) / heightScale(),
      heading_deg: ((Math.atan2(x.z, x.x) * 180 / Math.PI) % 360 + 360) % 360, scale: scale > 0 ? scale : m.scale};
  };
  const show = (from = values()) => {
    for (const [k, , digits] of PLACE_FIELDS) {
      const input = bar.querySelector(`[data-k=${k}]`);
      if (document.activeElement !== input) input.value = +from[k].toFixed(digits);
    }
  };
  bar.oninput = () => {
    const typed = Object.fromEntries(PLACE_FIELDS.map(([k]) => [k, +bar.querySelector(`[data-k=${k}]`).value]));
    if (!PLACE_FIELDS.every(([k]) => Number.isFinite(typed[k])) || !(typed.scale > 0)) return;
    posePlace3d(v, {...m, ...typed});
    v.render();
  };
  // dragging the model itself moves it over the ground (a level plane at its height); the handles keep their own drags
  const ray = new THREE.Raycaster(), plane = new THREE.Plane(), hit = new THREE.Vector3(), grab = new THREE.Vector3();
  const cast = e => {
    const r = v.renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), v.camera);
  };
  let drag = null;
  const down = e => {
    if (e.button !== 0 || e.target !== v.renderer.domElement) return;
    for (const c of [turn, lift]) c.pointerHover(c._getPointer(e));  // on a handle: its own drag
    if (turn.axis || lift.axis) return;
    cast(e);
    const touched = ray.intersectObject(v.place, true)[0];
    if (!touched) return;
    e.stopPropagation();  // not to OrbitControls
    plane.set(new THREE.Vector3(0, 1, 0), -touched.point.y);
    grab.copy(touched.point).sub(v.place.position);
    drag = e.pointerId;
    v.renderer.domElement.setPointerCapture(e.pointerId);
    el.style.cursor = 'grabbing';
  };
  const move = e => {
    if (drag !== e.pointerId) {
      if (drag == null && !turn.axis && !lift.axis && e.target === v.renderer.domElement) { cast(e); el.style.cursor = ray.intersectObject(v.place, true).length ? 'grab' : ''; }
      return;
    }
    cast(e);
    if (!ray.ray.intersectPlane(plane, hit)) return;
    v.place.position.x = hit.x - grab.x;
    v.place.position.z = hit.z - grab.z;
    show();
    v.render();
  };
  const up = e => { if (drag === e.pointerId) { drag = null; el.style.cursor = ''; } };
  const key = e => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) { e.preventDefault(); e.stopImmediatePropagation(); stop(); } };
  el.addEventListener('pointerdown', down, true);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  document.addEventListener('keydown', key, true);
  function stop(saved) {
    el.removeEventListener('pointerdown', down, true);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    document.removeEventListener('keydown', key, true);
    for (const c of [turn, lift]) { c.detach(); v.scene.remove(c); c.dispose(); }
    v.controls.enabled = true;
    bar.remove();
    el.style.cursor = '';
    if (hint) hint.textContent = hintText;
    placing = null;
    if (view3d === v) { posePlace3d(v, saved || D.place_model); v.render(); }
  }
  bar.querySelector('[data-a=cancel]').onclick = () => stop();
  bar.querySelector('[data-a=save]').onclick = async () => {
    const now = values(), err = bar.querySelector('.err');
    for (const [k, , digits] of PLACE_FIELDS) now[k] = +now[k].toFixed(digits);
    const form = new FormData();
    form.append('placement', JSON.stringify(now));
    err.textContent = '';
    const r = await fetch(`/api/admin/places/${m.place_id}/model`, {method: 'POST', body: form}).catch(() => null);
    const out = await r?.json().catch(() => ({}));
    if (!r?.ok) { err.textContent = out?.error || 'Could not save the placement.'; return; }
    D.place_model = out.model || {...m, ...now};
    stop(D.place_model);
  };
  placing = {stop};
  show({...m});
  v.render();
}
$('placeModelBtn').onclick = startPlacing;
