// The aircraft on the map.

// Markers at path point i, or at time t (playback) on the estimate when t falls in a break of the path.
let estimate = null;
function placeMarkers(i, t = pt(i).time_s) {
  const p = pt(i);
  moveWaypoints2d(t);
  estimate = estimateAt(t);
  if (marker) {
    if (estimate || geographicPosition(mapPos(p))) {
      marker.setLatLng(estimate ? estimatedLatLng(estimate) : betweenLatLng(i, t)).addTo(map)
        .setStyle(estimate ? {opacity: .45, fillOpacity: .3, dashArray: '3 3'} : {opacity: 1, fillOpacity: 1, dashArray: null});
      if ($('follow').checked && !view3d) map.panTo(marker.getLatLng(), {animate: false});
    } else marker.remove();
    placeCarrot2d(t);
  }
  update3d(i, t);
}
// The map position at time t near path point i: between it and its neighbour while playing (see SMOOTH_GAP).
function betweenLatLng(i, t) {
  const p = pt(i), here = [mapPos(p).lat, mapPos(p).lon];
  const q = pt(t > p.time_s ? i + 1 : i - 1), o = q && mapPos(q);
  if (!q || t === p.time_s || !geographicPosition(o) || Math.abs(q.time_s - p.time_s) > SMOOTH_GAP) return here;
  const f = Math.min(1, (t - p.time_s) / (q.time_s - p.time_s));
  return [here[0] + (o.lat - here[0]) * f, here[1] + (o.lon - here[1]) * f];
}
