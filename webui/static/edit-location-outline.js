// The outline of a location's 3D model seen from above, for Place on map… (edit-location-model.js): the convex
// hull of the corners of its shapes. Needs three.js (Model3d.three).
window.EditLocationOutline = (() => {
  const MAX_POINTS = 20000;  // roughly, per shape
  const AXES = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]};

  // The model in a group of its own, with its up axis ('+y', '-z', …) turned up
  function upright(template, up) {
    const [sign, axis] = up;
    const model = template.clone(true);
    const group = new THREE.Group();
    const modelUp = new THREE.Vector3(...AXES[axis]).multiplyScalar(sign === '-' ? -1 : 1);
    model.quaternion.setFromUnitVectors(modelUp, new THREE.Vector3(0, 1, 0));
    group.add(model);
    group.updateMatrixWorld(true);
    return model;
  }

  // [[east, north], …] of the corners, in metres
  function cornersFromAbove(model, scale) {
    const corners = [];
    const corner = new THREE.Vector3();
    model.traverse(part => {
      const positions = part.isMesh && part.geometry?.attributes?.position;
      if (!positions) return;
      const step = Math.max(1, Math.floor(positions.count / MAX_POINTS));
      for (let i = 0; i < positions.count; i += step) {
        corner.fromBufferAttribute(positions, i).applyMatrix4(part.matrixWorld);
        corners.push([corner.x * scale, -corner.z * scale]);
      }
    });
    return corners;
  }

  // Above zero when a → b → c turns left
  const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

  // One side of the hull of sorted points (Andrew's monotone chain), without its last point: the other side has it
  function hullSide(points) {
    const side = [];
    for (const point of points) {
      while (side.length > 1 && turn(side.at(-2), side.at(-1), point) <= 0) side.pop();
      side.push(point);
    }
    return side.slice(0, -1);
  }

  // [[east, north], …] in metres, scaled but not yet turned by its heading
  function fromAbove(template, up, scale) {
    const corners = cornersFromAbove(upright(template, up), scale);
    corners.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return [...hullSide(corners), ...hullSide([...corners].reverse())];
  }

  return {fromAbove};
})();
