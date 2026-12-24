// Uploaded aircraft models (GLB, STL, OBJ) for the 3D views: the flight's 3D view and the 3D model editor
// (model-editor.js). A model is turned so its nose points along -z and its top along +y (the axes chosen when
// uploading), centred, and scaled to the size of the built-in models. Its moving parts (named objects of the file, or
// part files in the same coordinates) turn around a pivot by an actuator: tilt (control surfaces, tilting motors) or
// spin (rotors), also on another moving part (moves with). three.js and its loaders come from the same place as the 3D view's.
window.Model3d = (() => {
  const BASE = 'https://unpkg.com/three@0.147.0/';
  const LOADERS = {glb: 'GLTFLoader', stl: 'STLLoader', obj: 'OBJLoader'};
  // Rotor spin, only a visual hint (not the real rotor speed): revolutions per second at full command, and a curve
  // that spreads the speeds (half command: 35 %), so faster and slower rotors are told apart at a glance. At most
  // 5 rev/s: faster would seem to stand still or turn backwards at a normal frame rate (as wagon wheels on film).
  const SPIN_RPS = 5, SPIN_CURVE = 1.5;
  const scripts = new Map(), parsed = new Map(), ready = new Map();
  const script = src => scripts.get(src) || scripts.set(src, new Promise((ok, fail) => {
    const s = document.createElement('script'); s.src = src; s.onload = ok; document.head.append(s);
    s.onerror = () => {
      scripts.delete(src);  // the next call tries again
      fail(new Error('The 3D viewer could not be loaded: no connection. Try again.'));
    };
  })).get(src);
  const three = () => window.THREE ? Promise.resolve() : script(BASE + 'build/three.min.js');
  async function loader(format) {
    await three();
    const name = LOADERS[format];
    if (!name) throw new Error('Unknown 3D model format');
    if (!THREE[name]) await script(`${BASE}examples/js/loaders/${name}.js`);
    return new THREE[name]();
  }
  async function read(load, buffer, format) {
    if (format === 'stl') return new THREE.Mesh(load.parse(buffer));
    if (format === 'obj') return load.parse(new TextDecoder().decode(buffer));
    return new Promise((ok, fail) => load.parse(buffer, '', gltf => ok(gltf.scene), fail));
  }
  // The file as it is (its coordinates, named objects kept). Only a GLB has colours: other meshes get the body colour.
  async function parse(buffer, format) {
    const load = await loader(format);
    const root = await read(load, buffer, format).catch(() => {
      throw new Error('The file could not be read as a 3D model.');  // the loader's own message is a technical one
    });
    let meshes = 0;
    root.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      meshes++;
      if (!o.geometry.attributes.normal || format === 'stl') o.geometry.computeVertexNormals();  // STL normals are often 0
      o.userData.ownMaterial = format === 'glb';
    });
    if (!meshes) throw new Error('The file has no shapes');
    root.userData.format = format;
    return root;
  }
  // The named objects of a model file that can be moving parts (each name once).
  function names(template) {
    const out = [], seen = new Set();
    template?.traverse(o => { if (o !== template && o.name && !seen.has(o.name)) { seen.add(o.name); out.push(o.name); } });
    return out;
  }
  const AXES = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]};
  const axis = s => new THREE.Vector3(...AXES[s.at(-1)]).multiplyScalar(s.at(-2) === '-' ? -1 : 1);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  // A part's movement for actuator value v: tilt angle in degrees (through min, neutral, max, or straight between the
  // points of its curve, [value, angle] by value), or spin fraction 0–1.
  function movement(part, v) {
    const {min, max, curve} = part;
    if (!Number.isFinite(v)) return null;
    if (part.motion !== 'spin' && curve?.length >= 2) {
      if (v <= curve[0][0]) return curve[0][1];
      const k = curve.findIndex(([x]) => x >= v);
      if (k < 0) return curve.at(-1)[1];
      const [[x0, a0], [x1, a1]] = [curve[k - 1], curve[k]];
      return a0 + (a1 - a0) * (v - x0) / (x1 - x0);
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) return null;
    if (part.motion === 'spin') return clamp((v - min) / (max - min), 0, 1);
    const neutral = Number.isFinite(part.neutral) ? part.neutral : (min + max) / 2;
    const toMax = (v - neutral) * (max - neutral) >= 0;
    const end = toMax ? max : min, angle = (toMax ? part.angle_max : part.angle_min) ?? 0;
    return end === neutral ? 0 : clamp((v - neutral) / (end - neutral), 0, 1) * angle;
  }
  // The aircraft, nose along -z, right wing +x, up +y, its largest size 2.8 r (the span of the built-in plane).
  // model: {axes, parts}; partOf(part): the loaded file of a part file (default: by its url). A GLB keeps its own
  // colours unless a colour is given (other flights); STL and OBJ have none, so take the colour.
  function instance(template, model, r, color, keepOwn = true, partOf = p => ready.get(p.url)) {
    const [nose, up] = (model?.axes || '+z,+y').split(',').map(axis);
    const body = new THREE.MeshStandardMaterial({color: color || '#ffd33d', roughness: .55, metalness: 0});
    const root = template.clone(true);
    const objects = (model?.parts || []).map(p => {
      if (!p.url && !p.key) return root.getObjectByName(p.node) || null;
      const file = partOf(p);
      if (!file) return null;
      const copy = file.clone(true);
      root.add(copy);
      return copy;
    });
    root.traverse(o => {
      if (!o.isMesh) return;
      const own = keepOwn && o.userData.ownMaterial && o.material;
      o.material = own ? (Array.isArray(own) ? own.map(m => m.clone()) : own.clone()) : body;
    });
    root.updateMatrixWorld(true);
    // a part that moves with another (an aileron on a tilting wing) goes inside it, where it is
    (model?.parts || []).forEach((p, i) => {
      const node = objects[i], on = objects[p.on];
      let inside = false;
      on?.traverseAncestors(a => { inside ||= a === node; });
      if (node && on && node !== on && node !== root && !inside) on.attach(node);
    });
    root.updateMatrixWorld(true);
    // each moving part in a hinge at its pivot (in the file's coordinates), so it turns around the pivot's axis
    const moving = [];
    (model?.parts || []).forEach((p, i) => {
      const node = objects[i];
      if (!node || node === root) return;
      const pivot = p.pivot ? new THREE.Vector3(...p.pivot)
        : p.url || p.key ? root.worldToLocal(new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()))
        : root.worldToLocal(node.getWorldPosition(new THREE.Vector3()));
      // the axis in the file's coordinates, or the part's own axis as set in the file
      const dir = axis(p.axis || '+x').applyQuaternion((p.axis || '').startsWith('local') ? node.getWorldQuaternion(new THREE.Quaternion())
        : root.getWorldQuaternion(new THREE.Quaternion()));  // now in world (= the file's, root is unmoved) coordinates
      // the hinge goes where the part is, so a part inside another moving part (a rotor on a tilting motor) follows it
      const parent = node.parent, hinge = new THREE.Group();
      hinge.position.copy(parent.worldToLocal(root.localToWorld(pivot.clone())));
      parent.add(hinge);
      hinge.updateMatrixWorld(true);
      hinge.attach(node);
      dir.applyQuaternion(parent.getWorldQuaternion(new THREE.Quaternion()).invert());
      moving.push({hinge, node, axis: dir.normalize(), part: p, index: i, phase: 0, t: null});
    });
    const box = new THREE.Box3().setFromObject(root), size = box.getSize(new THREE.Vector3());
    root.position.sub(box.getCenter(new THREE.Vector3()));
    const inner = new THREE.Group();
    inner.add(root);
    inner.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1))
      .multiply(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(nose, up), up, nose).transpose()));
    inner.scale.setScalar(2.8 * r / Math.max(size.x, size.y, size.z, 1e-9));
    const g = new THREE.Group();
    g.add(inner);
    g.userData = {uploaded: true, moving, root, objects};
    return g;
  }
  // Move the parts to the actuator values ({name: value}) at time t (seconds; spin advances with the time passed).
  // test: {part index: value} overrides a part's actuator (the editor's sliders).
  function pose(g, actuators, t, test = {}) {
    for (const m of g.userData.moving || []) {
      const v = m.index in test ? test[m.index] : actuators?.[m.part.actuator];
      const move = movement(m.part, v);
      if (m.part.motion === 'spin') {
        const dt = Number.isFinite(t) && Number.isFinite(m.t) ? t - m.t : 0;
        if (move != null && dt > 0 && dt < 2) m.phase = (m.phase + dt * move ** SPIN_CURVE * SPIN_RPS * 2 * Math.PI) % (2 * Math.PI);
        m.t = t;
        m.hinge.quaternion.setFromAxisAngle(m.axis, m.phase);
      } else if (move != null) m.hinge.quaternion.setFromAxisAngle(m.axis, move * Math.PI / 180);
    }
  }
  // ---- Light for the 3D views: sky (hemisphere) and reflections (a room environment) and a sun with a soft shadow ----
  // Colours are sRGB in and out (as in GLB files), so uploaded models look as in other viewers. Call prepare() once
  // three.js is loaded and before making colours and materials. Modes: 'sun' (direction given, e.g. the real sun),
  // 'bright' (even light from above, for dark models or night flights).
  async function prepare() {
    await three();
    if (!THREE.RoomEnvironment) await script(BASE + 'examples/js/environments/RoomEnvironment.js');
    if (THREE.ColorManagement) THREE.ColorManagement.legacyMode = false;
  }
  function lights(renderer, scene) {
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const pmrem = new THREE.PMREMGenerator(renderer), env = pmrem.fromScene(new THREE.RoomEnvironment(), .04).texture;
    pmrem.dispose();
    scene.environment = env;
    const hemi = new THREE.HemisphereLight(0xe8f1ff, 0x9a917f, 1), sun = new THREE.DirectionalLight(0xfff3df, 1);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -.0005;
    sun.shadow.normalBias = .02;
    scene.add(hemi, sun, sun.target);
    const dir = new THREE.Vector3(.4, .8, .45).normalize();
    // mode, and the direction towards the sun (x east, y up, z south; below the horizon: night)
    function set(mode, towards) {
      if (towards) dir.copy(towards).normalize();
      const day = mode === 'bright' ? 1 : Math.max(0, Math.min(1, (dir.y + .05) / .2));  // dusk over ~10° of elevation
      hemi.intensity = mode === 'bright' ? .9 : .2 + .3 * day;
      sun.intensity = mode === 'bright' ? .6 : 1.1 * day;
      sun.userData.dir = mode === 'bright' ? new THREE.Vector3(.25, 1, .35).normalize() : new THREE.Vector3(dir.x, Math.max(dir.y, .1), dir.z).normalize();
      for (const m of materials(scene)) m.envMapIntensity = mode === 'bright' ? .5 : .15 + .25 * day;
    }
    // The sun's shadow falls around point (a Vector3), from objects within `reach` of the line to the sun, up to
    // `depth` towards it (an aircraft that high above its shadow).
    function aim(point, reach, depth = 0) {
      const d = sun.userData.dir || dir, far = depth + reach * 4;
      sun.target.position.copy(point);
      sun.position.copy(point).addScaledVector(d, far);
      const c = sun.shadow.camera;
      c.left = c.bottom = -reach; c.right = c.top = reach; c.near = .1; c.far = far + reach * 4;
      c.updateProjectionMatrix();
      sun.target.updateMatrixWorld();
    }
    set('sun');
    return {hemi, sun, set, aim, dispose: () => env.dispose()};
  }
  const materials = root => {
    const out = new Set();
    root.traverse(o => { for (const m of [o.material].flat()) if (m && 'envMapIntensity' in m) out.add(m); });
    return out;
  };
  // The direction towards the sun at time utc (ms) seen from lat/lon (degrees), in the 3D frame (x east, y up,
  // z south); about 1° accurate (a low-precision solar position, enough for light and shadows).
  function sunDirection(utc, lat, lon) {
    const rad = Math.PI / 180, d = utc / 864e5 - 10957.5;  // days since J2000
    const g = (357.529 + .98560028 * d) * rad, q = 280.459 + .98564736 * d;
    const L = (q + 1.915 * Math.sin(g) + .02 * Math.sin(2 * g)) * rad, e = (23.439 - 3.6e-7 * d) * rad;
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
    const h = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * rad - ra, phi = lat * rad;
    const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h));
    const az = Math.atan2(-Math.sin(h), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(h));  // from north, clockwise
    return new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az));
  }
  function load(entry) {
    if (!entry?.url) return Promise.resolve(null);
    if (!parsed.has(entry.url)) parsed.set(entry.url, fetch(entry.url)
      .then(r => { if (!r.ok) throw new Error(r.statusText); return r.arrayBuffer(); })
      .then(buffer => parse(buffer, entry.format)).catch(() => null)
      .then(template => {
        if (!template) parsed.delete(entry.url);  // the next call tries again
        ready.set(entry.url, template);
        return template;
      }));
    return parsed.get(entry.url);
  }
  return {
    // Load a model ({url, format, parts} from the server) and its part files once; the model, or null when unreadable.
    load: model => Promise.all([load(model), ...(model?.parts || []).filter(p => p.url).map(load)]).then(([main]) => main),
    // The loaded model of this {url}, or null (not loaded or unreadable).
    loaded: model => ready.get(model?.url) || null,
    parse, names, instance, pose, movement, three, prepare, lights, sunDirection,
    formatOf: name => (/\.(glb|stl|obj)$/i.exec(name || '') || [])[1]?.toLowerCase() || null,
    defaultAxes: format => format === 'glb' ? '+z,+y' : '+x,+z',  // glTF: +z forward, y up; CAD: often x forward, z up
  };
})();
