// The 360° view of a video window: the video on the inside of a sphere (three.js, as the 3D view). Drag to look,
// Ctrl (⌘) + scroll to zoom. Look (Video ▾): with the aircraft, fixed north, or free.
// From flight-*.js: D, IS_TOUCH, ZOOM_KEY, nearestIndex(), Attitude3d, AutoResolution, ThreeLibrary, WheelZoom.
window.MediaSphere = (() => {
  const START_ZOOM = 80, MIN_ZOOM = 25, MAX_ZOOM = 110;  // the angle of view from top to bottom [°]
  const MAX_PITCH = 1.5;                                  // [rad]
  const WIDEST = 16 / 9;                                  // the window shape at which the zoom angle is used as it is
  const radians = degrees => degrees * Math.PI / 180;

  // Shows `panel` (media-panels.js) as a 360° view, once three.js is loaded, and sets panel.view360.
  async function attach(panel) {
    const body = panel.box.querySelector('.mp-body');
    panel.video.classList.add('mp-src');
    body.insertAdjacentHTML('beforeend', '<span class="mp-hint">Loading 360° view…</span>');
    const hint = body.querySelector('.mp-hint');
    try {
      await ThreeLibrary.load();
    } catch {
      hint.textContent = '360° view unavailable';
      return;
    }
    if (!panel.box.isConnected) return;  // closed meanwhile
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({antialias: true});
    } catch {
      hint.textContent = 'No WebGL';
      return;
    }
    // The texture is decoded from sRGB (createBall): without this the picture is much darker than the video
    if ('outputEncoding' in renderer) renderer.outputEncoding = THREE.sRGBEncoding;
    hint.innerHTML = hintHtml();
    body.prepend(renderer.domElement);
    panel.view360 = createView(panel, body, renderer);
    panel.view360.resize();
    WheelZoom.bind(body);
  }

  function hintHtml() {
    if (IS_TOUCH) return 'Drag to look';
    return `Drag to look · <span class="zoom-key">${ZOOM_KEY} + </span>scroll to zoom`;
  }

  function createBall(video) {
    const texture = new THREE.VideoTexture(video);
    if ('encoding' in texture) texture.encoding = THREE.sRGBEncoding;
    const geometry = new THREE.SphereGeometry(100, 64, 32);
    geometry.scale(-1, 1, 1);        // seen from inside
    geometry.rotateY(-Math.PI / 2);  // the middle of the picture (forward) along -z: north, the aircraft's nose
    return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({map: texture}));
  }

  function createView(panel, body, renderer) {
    const {video} = panel, canvas = renderer.domElement;
    const scene = new THREE.Scene(), ball = createBall(video);
    scene.add(ball);
    const camera = new THREE.PerspectiveCamera(START_ZOOM, WIDEST, .1, 1000);
    camera.rotation.order = 'YXZ';
    let zoom = START_ZOOM, yaw = 0, pitch = 0;
    let look = MediaFiles.lookOf(panel.file);
    const resolution = AutoResolution.create({kind: '360', renderer, element: body, redraw: () => draw()});

    function draw(time = MediaSync.time) {
      ball.quaternion.identity();
      if (look === 'north' && time != null) {  // the camera turns with the aircraft: turn the picture back
        const attitude = Attitude3d.quaternion(D.path[nearestIndex(time)]?.attitude);
        if (attitude) ball.quaternion.copy(attitude);
      }
      camera.rotation.set(pitch, yaw, 0);
      renderer.render(scene, camera);
      resolution.drawn();
    }
    // In a window wider than 16:9 the angle of view is made smaller, so the picture is never wider than it is at 16:9:
    // a wide strip would stretch the sides.
    function applyZoom() {
      const tooWide = Math.max(1, camera.aspect / WIDEST);
      camera.fov = 2 * Math.atan(Math.tan(radians(zoom) / 2) / tooWide) * 180 / Math.PI;
      camera.updateProjectionMatrix();
    }
    function resize() {
      const width = body.clientWidth, height = body.clientHeight;
      if (!width || !height) return;
      resolution.fit();
      camera.aspect = width / height;
      applyZoom();
      draw();
    }
    function setLook(value) {
      look = value;
      yaw = pitch = 0;
      draw();
    }

    canvas.onpointerdown = down => {  // drag to look around
      canvas.setPointerCapture(down.pointerId);
      let x = down.clientX, y = down.clientY;
      canvas.onpointermove = move => {
        const perPixel = radians(camera.fov / canvas.clientHeight);
        yaw += (move.clientX - x) * perPixel;
        pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch + (move.clientY - y) * perPixel));
        x = move.clientX;
        y = move.clientY;
        draw();
      };
      canvas.onpointerup = () => { canvas.onpointermove = null; };
    };
    canvas.onwheel = event => {
      event.preventDefault();
      zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom + event.deltaY * .05));
      applyZoom();
      draw();
    };
    for (const ready of ['loadeddata', 'seeked']) video.addEventListener(ready, () => draw());

    let frame = requestAnimationFrame(drawWhilePlaying);
    function drawWhilePlaying() {
      if (!video.paused) draw();
      frame = requestAnimationFrame(drawWhilePlaying);
    }
    function dispose() {
      cancelAnimationFrame(frame);
      resolution.stop();
      ball.material.map.dispose();
      ball.geometry.dispose();
      ball.material.dispose();
      renderer.dispose();
    }
    return {draw, resize, setLook, dispose};
  }

  return {attach};
})();
