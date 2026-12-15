// Uploaded aircraft models (GLB, STL, OBJ) for the 3D views: the flight's 3D view and the preview in Edit aircraft.
// A model is turned so its nose points along -z and its top along +y (the axes chosen when uploading), centred, and
// scaled to the size of the built-in models. three.js and its loaders come from the same place as the 3D view's.
window.Model3d = (() => {
  const BASE = 'https://unpkg.com/three@0.147.0/';
  const LOADERS = {glb: 'GLTFLoader', stl: 'STLLoader', obj: 'OBJLoader'};
  const scripts = new Map(), parsed = new Map(), ready = new Map();
  const script = src => scripts.get(src) || scripts.set(src, new Promise((ok, fail) => {
    const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = fail; document.head.append(s);
  })).get(src);
  const three = () => window.THREE ? Promise.resolve() : script(BASE + 'build/three.min.js');
  async function loader(format) {
    await three();
    const name = LOADERS[format];
    if (!name) throw new Error('Unknown 3D model format');
    if (!THREE[name]) await script(`${BASE}examples/js/loaders/${name}.js`);
    return new THREE[name]();
  }
  // The file's meshes, flattened into one group (the transforms of a GLB's nodes baked into copies of their geometry).
  async function parse(buffer, format) {
    const load = await loader(format);
    let root;
    if (format === 'glb') root = await new Promise((ok, fail) => load.parse(buffer, '', gltf => ok(gltf.scene), fail));
    else if (format === 'stl') root = new THREE.Mesh(load.parse(buffer));
    else root = load.parse(new TextDecoder().decode(buffer));
    root.updateMatrixWorld(true);
    const flat = new THREE.Group();
    root.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      const geometry = o.geometry.clone().applyMatrix4(o.matrixWorld);
      if (!geometry.attributes.normal || format === 'stl') geometry.computeVertexNormals();  // STL normals are often 0
      const own = format === 'glb' && o.material && !Array.isArray(o.material) ? o.material : null;
      flat.add(new THREE.Mesh(geometry, own));
    });
    if (!flat.children.length) throw new Error('The file has no shapes');
    return flat;
  }
  const AXES = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]};
  const axis = s => new THREE.Vector3(...AXES[s[1]]).multiplyScalar(s[0] === '-' ? -1 : 1);
  // The aircraft, nose along -z, right wing +x, up +y, its largest size 2.8 r (the span of the built-in plane).
  // A GLB keeps its own colours unless a colour is given (other flights); STL and OBJ have none, so take the colour.
  function instance(template, axes, r, color, keepOwn = true) {
    const [nose, up] = (axes || '+z,+y').split(',').map(axis);
    const turn = new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1))
      .multiply(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(nose, up), up, nose).transpose());
    const g = new THREE.Group(), box = new THREE.Box3();
    const body = new THREE.MeshLambertMaterial({color: color || '#ffd33d'});
    for (const m of template.children) {
      const geometry = m.geometry.clone().applyMatrix4(turn);
      geometry.computeBoundingBox();
      box.union(geometry.boundingBox);
      g.add(new THREE.Mesh(geometry, keepOwn && m.material ? m.material : body));
    }
    const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
    const k = 2.8 * r / Math.max(size.x, size.y, size.z, 1e-9);
    for (const m of g.children) m.geometry.translate(-centre.x, -centre.y, -centre.z).scale(k, k, k);
    g.userData.uploaded = true;
    return g;
  }
  return {
    // Load a model ({url, format} from the server) once; null when it cannot be read.
    load(model) {
      if (!model?.url) return Promise.resolve(null);
      if (!parsed.has(model.url)) parsed.set(model.url, fetch(model.url)
        .then(r => { if (!r.ok) throw new Error(r.statusText); return r.arrayBuffer(); })
        .then(buffer => parse(buffer, model.format)).catch(() => null)
        .then(template => { ready.set(model.url, template); return template; }));
      return parsed.get(model.url);
    },
    // The loaded model of this {url}, or null (not loaded or unreadable).
    loaded: model => ready.get(model?.url) || null,
    parse, instance,
    formatOf: name => (/\.(glb|stl|obj)$/i.exec(name || '') || [])[1]?.toLowerCase() || null,
    defaultAxes: format => format === 'glb' ? '+z,+y' : '+x,+z',  // glTF: +z forward, y up; CAD: often x forward, z up
  };
})();
