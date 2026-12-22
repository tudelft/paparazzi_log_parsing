// The aircraft on the map at the time shown, with everything that moves along: the moved waypoints, the position
// target and the 3D view.
// From flight-*.js: map, marker, view3d, pt(), mapPos(), geographicPosition(), PathBreaks, Update3d,
// SMOOTH_GAP, PathWindow, MapPlan, MapSetpoint.
window.MapMarkers = (() => {
  const RECORDED_STYLE = {opacity: 1, fillOpacity: 1, dashArray: null};
  const ESTIMATED_STYLE = {opacity: .45, fillOpacity: .3, dashArray: '3 3'};
  let estimate = null;  // of PathBreaks.estimateAt(), while the time shown is in a break of the path

  // At path point i, or at time t near it (playback)
  function place(i, t = pt(i).time_s) {
    MapPlan.moveWaypoints(t);
    PathWindow.update(t);
    estimate = PathBreaks.estimateAt(t);
    if (marker) {
      placeAircraft(i, t);
      MapSetpoint.place(t);
    }
    Update3d.at(i, t);
  }

  function placeAircraft(i, t) {
    if (!estimate && !geographicPosition(mapPos(pt(i)))) {
      marker.remove();
      return;
    }
    marker.setLatLng(estimate ? PathBreaks.latLngOf(estimate) : latLngAt(i, t))
      .addTo(map)
      .setStyle(estimate ? ESTIMATED_STYLE : RECORDED_STYLE);
    if ($('follow').checked && !view3d) map.panTo(marker.getLatLng(), {animate: false});
  }

  // The position at time t near path point i: between it and its neighbour while playing (see SMOOTH_GAP)
  function latLngAt(i, t) {
    const point = pt(i);
    const here = mapPos(point);
    const neighbour = pt(t > point.time_s ? i + 1 : i - 1);
    const there = neighbour && mapPos(neighbour);
    const isBetween = neighbour && t !== point.time_s && geographicPosition(there)
      && Math.abs(neighbour.time_s - point.time_s) <= SMOOTH_GAP;
    if (!isBetween) return [here.lat, here.lon];
    const fraction = Math.min(1, (t - point.time_s) / (neighbour.time_s - point.time_s));
    return [here.lat + (there.lat - here.lat) * fraction, here.lon + (there.lon - here.lon) * fraction];
  }

  return {estimate: () => estimate, place};
})();
