// Stands the aircraft of the 3D view on the ground: a path point is the aircraft's height above takeoff, so a model
// drawn with its centre there would be half in the ground.
window.Standing3d = (() => {
  const DIRECTIONS = 200;  // spread over all sides of the model
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

  // Evenly spread unit vectors (a Fibonacci sphere)
  const directions = () => Array.from({length: DIRECTIONS}, (_, i) => {
    const y = 1 - 2 * (i + .5) / DIRECTIONS;
    const radius = Math.sqrt(1 - y * y);
    return new THREE.Vector3(Math.cos(i * GOLDEN_ANGLE) * radius, y, Math.sin(i * GOLDEN_ANGLE) * radius);
  });

  // Calls use(x, y, z) for each corner of the model, in the model's own frame
  function eachCorner(model, use) {
    model.updateMatrixWorld(true);
    const toModel = model.matrixWorld.clone().invert();
    const corner = new THREE.Vector3();
    model.traverse(part => {
      const corners = part.isMesh && part.geometry.attributes.position;
      if (!corners) return;
      const matrix = toModel.clone().multiply(part.matrixWorld);
      for (let i = 0; i < corners.count; i++) {
        corner.fromBufferAttribute(corners, i).applyMatrix4(matrix);
        use(corner.x, corner.y, corner.z);
      }
    });
  }

  // The model's outermost corners: the few it can stand on, in any attitude
  function outerCorners(model) {
    const furthest = directions().map(({x, y, z}) => ({x, y, z, distance: -Infinity, corner: null}));
    eachCorner(model, (x, y, z) => {
      for (const side of furthest) {
        const distance = side.x * x + side.y * y + side.z * z;
        if (distance <= side.distance) continue;
        side.distance = distance;
        side.corner = [x, y, z];
      }
    });
    const corners = furthest.filter(side => side.corner).map(side => side.corner);
    return [...new Map(corners.map(corner => [corner.join(), new THREE.Vector3(...corner)])).values()];
  }

  // How far the model reaches below its centre, in its present attitude
  function depth(marker) {
    marker.userData.outerCorners ||= outerCorners(marker);
    const point = new THREE.Vector3();
    let lowest = 0;
    for (const corner of marker.userData.outerCorners) {
      lowest = Math.min(lowest, point.copy(corner).applyQuaternion(marker.quaternion).y);
    }
    return -lowest;
  }

  // Raises the model from its path point: on the ground at height 0, less with height, not at all from twice its
  // depth up, so that it follows the path without a jump
  function raise(marker) {
    const below = depth(marker);
    const lift = Math.max(0, below - marker.position.y / 2);
    marker.position.y += lift;
    marker.userData.lift = lift;
  }

  return {raise};
})();
