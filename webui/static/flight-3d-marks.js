// Small things drawn in the 3D view: balls, dots, texts and dashed lines, and their size on the screen.
window.Marks3d = (() => {
  const DOT_MIN_PX = 6;  // radius on the screen
  const DOT_MAX_PX = 16;
  const DOT_CORE = .28;  // of the dot's radius
  const FONT_PX = 36;  // the texts are drawn large and shown smaller, so they stay sharp
  const TEXT_HEIGHT_PX = 48;
  const TEXT_MARGIN_PX = 8;

  function ball(color, radius) {
    return new THREE.Mesh(new THREE.SphereGeometry(radius, 20, 14), new THREE.MeshBasicMaterial({color}));
  }

  // A see-through glassy ball with a small solid core, sized on screen by scaleDots(); fade < 1: fainter
  function dot(color, radius, fade = 1) {
    const glass = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: .25,
      roughness: .25,
      metalness: 0,
      transparent: true,
      opacity: .32 * fade,
      depthWrite: false,
    });
    const solid = new THREE.MeshBasicMaterial({color, transparent: fade < 1, opacity: .9 * fade});
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 20), glass));
    group.add(new THREE.Mesh(new THREE.SphereGeometry(radius * DOT_CORE, 16, 10), solid));
    group.userData.radius = radius;
    return group;
  }

  // A dashed line between each pair of points
  function dashedLines(points, {color, dash, gap, opacity}) {
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineDashedMaterial({color, dashSize: dash, gapSize: gap, transparent: true, opacity});
    return new THREE.LineSegments(geometry, material).computeLineDistances();
  }

  // The point under a position, on the ground or at another height
  function below(position, height = 0) {
    return new THREE.Vector3(position.x, height, position.z);
  }

  // Text with a white outline, as a texture for a sprite
  function textTexture(text, color, outlinePx) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const font = `600 ${FONT_PX}px system-ui`;
    context.font = font;
    canvas.width = Math.ceil(context.measureText(text).width) + 2 * TEXT_MARGIN_PX;
    canvas.height = TEXT_HEIGHT_PX;
    context.font = font;  // a new canvas size resets it
    context.lineWidth = outlinePx;
    context.strokeStyle = '#fff';
    context.fillStyle = color;
    context.textBaseline = 'middle';
    context.strokeText(text, TEXT_MARGIN_PX, TEXT_HEIGHT_PX / 2);
    context.fillText(text, TEXT_MARGIN_PX, TEXT_HEIGHT_PX / 2);
    const texture = new THREE.CanvasTexture(canvas);
    texture.encoding = THREE.sRGBEncoding;
    return texture;
  }

  // Puts a text texture on a sprite, with letters of textPx pixels on the screen whatever the zoom (scaleLabel())
  function setText(sprite, texture, textPx) {
    sprite.material.map = texture;
    const {width, height} = texture.image;
    sprite.userData.sizePx = [width * textPx / FONT_PX, height * textPx / FONT_PX];
  }

  // ---- Size on the screen; height: of the 3D view, in pixels

  // How many pixels a metre takes at a position
  function pixelsPerMetre(camera, height, position) {
    const distance = Math.max(camera.position.distanceTo(position), 1e-3);
    return height * camera.projectionMatrix.elements[5] / 2 / distance;
  }

  // Dots grow a little when zooming in and shrink when zooming out, within limits: never a big disc in front of the
  // aircraft, never lost from far away.
  function scaleDots(dots, camera, height) {
    for (const item of dots) {
      const radiusPx = item.userData.radius * pixelsPerMetre(camera, height, item.position);
      item.scale.setScalar(Math.min(DOT_MAX_PX, Math.max(DOT_MIN_PX, radiusPx)) / radiusPx);
    }
  }

  // A sprite without size attenuation of scale 1 is 1 / tan(field of view / 2) half viewport heights high.
  function scaleLabel(sprite, camera, height) {
    const scale = 2 / (height * camera.projectionMatrix.elements[5]);
    const [widthPx, heightPx] = sprite.userData.sizePx;
    sprite.scale.set(widthPx * scale, heightPx * scale, 1);
  }

  function scaleLabels(scene, camera, height) {
    scene.traverse(object => {
      if (object.userData.sizePx) scaleLabel(object, camera, height);
    });
  }

  function disposeTree(root) {
    root.traverse(object => {
      object.geometry?.dispose();
      for (const material of [object.material].flat()) {
        material?.map?.dispose();
        material?.dispose();
      }
    });
  }

  return {
    ball,
    below,
    dashedLines,
    disposeTree,
    dot,
    pixelsPerMetre,
    scaleDots,
    scaleLabel,
    scaleLabels,
    setText,
    textTexture,
  };
})();
