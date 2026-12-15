// The 3D world around a flight (flight page): a sky with the sun, haze in the colour of the horizon, the ground (map
// or, in the Netherlands, aerial photo) fading into the land around it, and buildings (3D BAG in the Netherlands, else
// OpenStreetMap). Tiles and buildings come from this server, which keeps a copy (logbook/world.py).
// Frame: x east, y up, z south, in metres around the flight; at(lat, lon, h) gives a point.
const World3d = (() => {
  const NL = [50.7, 3.2, 53.7, 7.3];  // south, west, north, east (as the server)
  const inNL = (lat, lon) => lat > NL[0] && lat < NL[2] && lon > NL[1] && lon < NL[3];
  const DAY = ['#3f74c4', '#8fb3de', '#c9d6e2'], NIGHT = ['#04070d', '#0b1220', '#1a2230'];  // zenith, mid, horizon
  const DEFAULT_SUN = () => new THREE.Vector3(.4, .8, .45).normalize();

  // The sky around the camera (drawn behind everything) and the haze; set(mode, towardsSun) as Model3d.lights.
  function sky(scene, size) {
    const u = {sun: {value: DEFAULT_SUN()}, zenith: {value: new THREE.Color()}, mid: {value: new THREE.Color()},
      horizon: {value: new THREE.Color()}, glow: {value: 1}};
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false, uniforms: u,
      vertexShader: 'varying vec3 d; void main() { d = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.); gl_Position = p.xyww; }',
      fragmentShader: `uniform vec3 sun, zenith, mid, horizon; uniform float glow; varying vec3 d;
        void main() {
          vec3 v = normalize(d); float h = max(v.y, 0.);
          vec3 c = mix(horizon, mid, smoothstep(0., .25, pow(h, .6)));
          c = mix(c, zenith, smoothstep(.25, 1., h));
          float s = max(dot(v, normalize(sun)), 0.);
          c += glow * vec3(1., .95, .85) * (pow(s, 800.) * 2. + pow(s, 40.) * .25 + pow(s, 6.) * .08);
          gl_FragColor = vec4(c, 1.);
          #include <encodings_fragment>
        }`}));
    mesh.frustumCulled = false;
    mesh.renderOrder = -10;  // first, behind everything (the ground is drawn over it)
    mesh.onBeforeRender = (renderer, scene, camera) => { mesh.position.copy(camera.position); mesh.updateMatrixWorld(); };
    scene.add(mesh);
    scene.background = null;
    scene.fog = new THREE.FogExp2(new THREE.Color(), 1 / Math.max(5000, size * 6));
    function set(mode, towards) {
      const dir = towards ? towards.clone().normalize() : DEFAULT_SUN();
      const day = mode === 'bright' ? 1 : Math.max(0, Math.min(1, (dir.y + .05) / .2));
      u.sun.value.copy(dir);
      u.glow.value = dir.y > -.02 ? day : 0;
      ['zenith', 'mid', 'horizon'].forEach((k, i) => u[k].value.set(NIGHT[i]).lerp(new THREE.Color(DAY[i]), day));
      scene.fog.color.copy(u.horizon.value);
    }
    set('sun');
    return {set};
  }

  const tx = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
  const ty = (lat, z) => Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z);
  const lon2 = (x, z) => x / 2 ** z * 360 - 180, lat2 = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;
  // The box (local metres) in degrees: [west, north, east, south].
  function degrees(box, ref) {
    const k = 111320, cos = Math.cos(ref.lat * Math.PI / 180);
    return [ref.lon + box.min.x / (k * cos), ref.lat - box.min.z / k, ref.lon + box.max.x / (k * cos), ref.lat - box.max.z / k];
  }

  // The ground under box: map tiles (source 'map') or the aerial photo ('aerial'), at the zoom where at most 12×12
  // tiles cover it, on a coarser layer of the same reaching some kilometres around (to the haze), whose edges fade
  // into a wide plain in its average colour (no straight edge at the horizon), and a sharp layer around the point
  // looked at (near(point, distance), called before each frame), fading into the rest.
  // The layers lie in one plane and write no depth; they are drawn in a fixed order (plain, coarse, detailed), so they
  // never fight over which shows (no flicker), and everything else is drawn over them.
  function ground(scene, box, ref, at, render, source = 'map') {
    const base = source === 'aerial' ? '#7d8a6a' : '#e4e0d6';
    const reach = Math.max(2500, (box.max.x - box.min.x) * 2, (box.max.z - box.min.z) * 2);
    const around = box.clone().expandByVector(new THREE.Vector3(reach, 0, reach));
    const plain = new THREE.Mesh(new THREE.CircleGeometry(Math.max(30000, reach * 12), 64), new THREE.MeshBasicMaterial({color: base, depthWrite: false}));
    plain.rotation.x = -Math.PI / 2;
    plain.renderOrder = -4;
    const outer = layer(scene, around, ref, at, render, source, {base, most: 8, order: -3, edge: 'colour', plain});
    plain.position.set(outer.position.x, 0, outer.position.z);
    scene.add(plain);
    layer(scene, box, ref, at, render, source, {base, most: 12, order: -2});
    // The sharp layer: tiles at the zoom where 8×8 cover 1.5 × the camera's distance around the point looked at
    // (150–1200 m), built again when the point moves a third of the way out or the distance changes much; the new one
    // replaces the old one only once its tiles are in (no flashing).
    let detail = null, building = false, wanted = null;
    function near(point, distance) {
      const half = Math.max(150, Math.min(1200, distance * 1.5));
      wanted = {x: point.x, z: point.z, half};
      if (building || detail && Math.hypot(point.x - detail.x, point.z - detail.z) < detail.half / 3
        && Math.abs(Math.log(half / detail.half)) < Math.log(1.8)) return;
      building = true;
      const want = wanted, area = new THREE.Box3(new THREE.Vector3(want.x - half, 0, want.z - half), new THREE.Vector3(want.x + half, 0, want.z + half));
      layer(scene, area, ref, at, render, source, {base, most: 8, order: -1, edge: 'alpha', hidden: true, ready: plane => {
        if (detail) { scene.remove(detail.plane); detail.plane.geometry.dispose(); detail.plane.material.map.dispose(); detail.plane.material.dispose(); }
        plane.visible = true;
        detail = {...want, plane};
        building = false;
        render();
        near(new THREE.Vector3(wanted.x, 0, wanted.z), wanted.half / 1.5);  // where it is looked at by now
      }});
    }
    return {near};
  }
  // One layer of at most most×most tiles over box. order: its place in drawing; edge 'colour': its edges fade into
  // its average colour (also given to plain), 'alpha': they fade out; ready(plane) once its tiles are in.
  function layer(scene, box, ref, at, render, source, {base, most, order, edge, plain, hidden, ready}) {
    const [w, n, e, s] = degrees(box, ref);
    let z = 19;
    while (z > 3 && (tx(e, z) - tx(w, z) >= most || ty(s, z) - ty(n, z) >= most)) z--;
    const x0 = tx(w, z), x1 = tx(e, z), y0 = ty(n, z), y1 = ty(s, z);
    const canvas = document.createElement('canvas');
    canvas.width = (x1 - x0 + 1) * 256; canvas.height = (y1 - y0 + 1) * 256;
    const g = canvas.getContext('2d');
    g.fillStyle = base; g.fillRect(0, 0, canvas.width, canvas.height);
    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = 8;
    texture.encoding = THREE.sRGBEncoding;
    const a = at(lat2(y0, z), lon2(x0, z), 0), b = at(lat2(y1 + 1, z), lon2(x1 + 1, z), 0);
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(b.x - a.x, b.z - a.z), new THREE.MeshBasicMaterial({map: texture,
      depthWrite: false, transparent: edge === 'alpha'}));
    plane.rotation.x = -Math.PI / 2;
    plane.position.set((a.x + b.x) / 2, 0, (a.z + b.z) / 2);
    plane.renderOrder = order;
    plane.visible = !hidden;
    scene.add(plane);
    let pending = (x1 - x0 + 1) * (y1 - y0 + 1);
    const finish = () => {
      const W = canvas.width, H = canvas.height;
      if (edge === 'colour') {  // the average colour of the tiles around them, and the edges of the tiles fading into it
        const one = document.createElement('canvas'); one.width = one.height = 1;
        const og = one.getContext('2d'); og.drawImage(canvas, 0, 0, 1, 1);
        const [r, gr, bl] = og.getImageData(0, 0, 1, 1).data, avg = `rgb(${r},${gr},${bl})`, clear = `rgba(${r},${gr},${bl},0)`;
        plain?.material.color.set(avg);
        const f = Math.min(W, H) * .25;
        for (const [x, y, ww, hh, ax, ay, bx, by] of [[0, 0, W, f, 0, f, 0, 0], [0, H - f, W, f, 0, H - f, 0, H],
          [0, 0, f, H, f, 0, 0, 0], [W - f, 0, f, H, W - f, 0, W, 0]]) {
          const fade = g.createLinearGradient(ax, ay, bx, by);
          fade.addColorStop(0, clear); fade.addColorStop(1, avg);
          g.fillStyle = fade; g.fillRect(x, y, ww, hh);
        }
      } else if (edge === 'alpha') {  // sharp in the middle, fading out towards the edges (no visible border)
        const fade = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .3, W / 2, H / 2, Math.min(W, H) * .5);
        fade.addColorStop(0, '#000'); fade.addColorStop(1, 'rgba(0,0,0,0)');
        g.globalCompositeOperation = 'destination-in';
        g.fillStyle = fade; g.fillRect(0, 0, W, H);
        g.globalCompositeOperation = 'source-over';
      }
      texture.needsUpdate = true;
      if (ready) ready(plane); else render();
    };
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const img = new Image();
      img.onload = () => { g.drawImage(img, (x - x0) * 256, (y - y0) * 256); if (!hidden) { texture.needsUpdate = true; render(); } };
      const done = () => { if (--pending === 0) finish(); };
      img.addEventListener('load', done); img.addEventListener('error', done);
      img.src = `/api/world/tile/${source}/${z}/${x}/${y}`;
    }
    return plane;
  }

  const BUILDING_ZOOM = 15, MAX_BLOCKS = 25, MAX_BUILDINGS = 20000;
  const inside = ([lat, lon], ring) => {  // point in polygon (ray casting, lat/lon as plane coordinates)
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ai, oi] = ring[i], [aj, oj] = ring[j];
      if ((ai > lat) !== (aj > lat) && lon < (oj - oi) * (lat - ai) / (aj - ai) + oi) hit = !hit;
    }
    return hit;
  };
  // Buildings in box (and a margin), as blocks: extruded footprints at their height × scale, in one mesh per block.
  // live(): false once the view was rebuilt or closed (stop building). Buildings around any of the points `within` ([lat, lon]: an indoor flight) are left out.
  // Resolves to the number of buildings drawn and their source ('3dbag', 'osm' or both).
  async function buildings(scene, box, ref, at, render, {scale = 1, within = [], live = () => true} = {}) {
    const [w, n, e, s] = degrees(box, ref), c = [(tx(w, BUILDING_ZOOM) + tx(e, BUILDING_ZOOM)) / 2, (ty(n, BUILDING_ZOOM) + ty(s, BUILDING_ZOOM)) / 2];
    const blocks = [];
    for (let x = tx(w, BUILDING_ZOOM); x <= tx(e, BUILDING_ZOOM); x++) for (let y = ty(n, BUILDING_ZOOM); y <= ty(s, BUILDING_ZOOM); y++) blocks.push([x, y]);
    blocks.sort((p, q) => Math.hypot(p[0] - c[0], p[1] - c[1]) - Math.hypot(q[0] - c[0], q[1] - c[1]));  // the middle first
    const material = new THREE.MeshStandardMaterial({color: '#cdc6ba', roughness: .9, metalness: 0});
    const seen = new Set(), sources = new Set();
    let count = 0;
    // Fetched at once, built nearest block first, one block per frame (no stutter), up to MAX_BUILDINGS in all:
    // one mesh per block keeps the view smooth (a few draw calls, whatever the number of buildings).
    const fetched = blocks.slice(0, MAX_BLOCKS).map(([x, y]) => fetch(`/api/world/buildings/${x}/${y}`)
      .then(r => r.ok ? r.json() : null).catch(() => null));
    for (const pending of fetched) {
      const data = await pending;
      if (!data || count >= MAX_BUILDINGS || !live()) continue;
      const positions = [], normals = [];
      for (const b of data.buildings || []) {
        if (count >= MAX_BUILDINGS) break;
        if (seen.has(b.id) || !(b.h > 0) || within.some(p => inside(p, b.ring))) continue;
        seen.add(b.id);
        const shape = new THREE.Shape(b.ring.map(([lat, lon]) => { const v = at(lat, lon, 0); return new THREE.Vector2(v.x, -v.z); }));
        const geo = new THREE.ExtrudeGeometry(shape, {depth: b.h * scale, bevelEnabled: false});
        geo.rotateX(-Math.PI / 2);
        positions.push(geo.attributes.position.array); normals.push(geo.attributes.normal.array);
        geo.dispose();
        count++;
      }
      if (!positions.length) continue;
      sources.add(data.source);
      const merged = new THREE.BufferGeometry(), join = arrays => {
        const out = new Float32Array(arrays.reduce((t, a) => t + a.length, 0));
        let k = 0; for (const a of arrays) { out.set(a, k); k += a.length; }
        return out;
      };
      merged.setAttribute('position', new THREE.BufferAttribute(join(positions), 3));
      merged.setAttribute('normal', new THREE.BufferAttribute(join(normals), 3));
      scene.add(new THREE.Mesh(merged, material));
      render();
      await new Promise(done => requestAnimationFrame(done));
    }
    return {count, sources: [...sources]};
  }

  return {sky, ground, buildings, inNL};
})();
