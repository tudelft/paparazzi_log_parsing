// Attitudes in the 3D view's frame (x east, y up, z south; the model's nose along -z, right wing +x, up +y).
// Body and NED axes both map x→-z, y→+x, z→-y.
window.Attitude3d = (() => {
  const isUnit = length => length > .5 && length < 1.5;  // roughly; it is normalised

  // Of a logged attitude: from the NED-to-body quaternion [qi qx qy qz] when there is one (exact, no gimbal lock near
  // ±90° pitch, e.g. tailsitters), else from the Euler angles; null without either
  function quaternion(attitude) {
    const {qi, qx, qy, qz} = attitude?.quaternion || {};
    if ([qi, qx, qy, qz].every(Number.isFinite)) {
      const length = Math.hypot(qi, qx, qy, qz);
      if (isUnit(length)) return new THREE.Quaternion(qy / length, -qz / length, -qx / length, qi / length);
    }
    return attitude?.euler_deg ? fromEuler(attitude.euler_deg) : null;
  }

  // ZYX Euler angles in degrees: yaw from north clockwise, pitch nose up, roll right wing down
  function fromEuler({roll, pitch, yaw}) {
    const radians = degrees => (degrees || 0) * Math.PI / 180;
    return new THREE.Quaternion().setFromEuler(new THREE.Euler(radians(pitch), -radians(yaw), -radians(roll), 'YXZ'));
  }

  // quaternionOf(path point) at the time of `around` (Update3d): between its two samples when it has both
  function blend({from, to, fraction}, quaternionOf) {
    const attitude = quaternionOf(from.point);
    const next = attitude && to && quaternionOf(to.point);
    if (next) attitude.slerp(next, fraction);
    return attitude;
  }

  return {blend, fromEuler, quaternion};
})();
