// Moves the 3D view to the time shown: the aircraft, its arrows, setpoint, waypoints, sun and, with Follow, the camera.
// From flight-*.js: D, view3d, SMOOTH_GAP, MapMarkers, Aircraft3d, Light3d, Motion3d, Setpoint3d, Standing3d,
// Waypoints3d.
window.Update3d = (() => {
  const MAX_AGE_S = 5;  // an aircraft further than this from any sample is not shown

  // At path point i, or at time t near it (playback); overlapping flights by the same clock
  function at(i, t = D.path[i]?.time_s) {
    if (!view3d?.marker) return;  // none yet (the models are being made)
    const {marker, main, others} = view3d;
    Aircraft3d.place(marker, samplesAround(main.samples, t));
    for (const other of others) Aircraft3d.place(other.marker, samplesAround(other.track.samples, t));
    const isEstimated = placeEstimated(marker, main);
    Aircraft3d.fade(marker, isEstimated);
    // between the samples that carry a setpoint (often logged less often than the position), as smooth as the aircraft
    main.setpoints ||= main.samples.filter(sample => sample.point.setpoint);
    Setpoint3d.place(isEstimated ? null : samplesAround(main.setpoints, t));
    Motion3d.place(isEstimated ? null : samplesAround(main.samples, t), t);
    Waypoints3d.move(t);
    Light3d.follow(view3d);
    if ($('follow').checked && marker.visible) moveCamera(view3d);
    view3d.render();
  }

  // Where time t is in the samples of a path: {from, to, fraction} between two samples close together (smooth play),
  // else {from: the nearest, to: null}; null when that one is too far away
  function samplesAround(samples, t) {
    if (t == null || !samples.length) return null;
    let low = 0;
    let high = samples.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (samples[middle].t < t) low = middle;
      else high = middle;
    }
    const before = samples[low];
    const after = samples[high];
    const nearest = Math.abs(after.t - t) < Math.abs(before.t - t) ? after : before;
    if (Math.abs(nearest.t - t) > MAX_AGE_S) return null;
    const isBetween = t > before.t && t < after.t && after.t - before.t <= SMOOTH_GAP;
    if (!isBetween) return {from: nearest, to: null, fraction: 0};
    return {from: before, to: after, fraction: (t - before.t) / (after.t - before.t)};
  }

  // In a break of the path: on the dashed estimate, keeping the last known attitude. Returns whether it is in one.
  function placeEstimated(marker, track) {
    const estimate = MapMarkers.estimate();
    const from = estimate && track.byIndex.get(estimate.before);
    const to = estimate && track.byIndex.get(estimate.after);
    if (!from || !to) return false;
    marker.position.lerpVectors(from.position, to.position, estimate.fraction);
    if (marker.userData.hasAttitude) Standing3d.raise(marker);
    marker.visible = true;
    return true;
  }

  // Keeps the camera's offset to the aircraft
  function moveCamera({marker, camera, controls}) {
    const move = marker.position.clone().sub(controls.target);
    controls.target.add(move);
    camera.position.add(move);
    controls.update();
  }

  return {at};
})();
