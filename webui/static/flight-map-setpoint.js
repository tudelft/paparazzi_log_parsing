// The position target on the map (View ▾ → Setpoint): a dot, and an arrow to it from the aircraft with the
// distance.
// From flight-*.js: D, map, marker, layerColor(), carrotMode(), carrotLabelText(), nearestSample(), SMOOTH_GAP,
// MapMarkers.
window.MapSetpoint = (() => {
  const MAX_AGE_S = 5;  // a target logged longer before or after the time shown is not drawn
  const METRES_PER_DEGREE = 111320;
  const DOT_PX = 5;
  const HEAD_PX = 10;  // length of the arrow head, and how wide it is to each side
  const HEAD_SIDE_PX = 6;
  const START_PX = 9;  // the arrow starts at the edge of the aircraft marker
  const TIP_PX = 6;  // and ends at the edge of the dot
  const MIN_ARROW_PX = 27;  // both edges and the head; a shorter arrow is not drawn
  let drawn = null;  // {map, arrow, dot, label, t}, made for each new map

  const hasOffset = point => {
    const offset = point.setpoint?.offset_m;
    return Number.isFinite(offset?.east) && Number.isFinite(offset.north);
  };

  // The logged offset from the measured position at time t, between the path points that carry one, as smooth as the
  // aircraft: {east, north, up} in metres
  function offsetAt(t) {
    const points = D.path.setpoints ||= D.path.filter(hasOffset);
    if (!points.length) return null;
    const index = nearestSample(points, t);
    const nearest = points[index];
    const other = points[t > nearest.time_s ? index + 1 : index - 1];
    const isBetween = other && t !== nearest.time_s;
    if (isBetween && Math.abs(other.time_s - nearest.time_s) <= SMOOTH_GAP) {
      return t > nearest.time_s ? between(nearest, other, t) : between(other, nearest, t);
    }
    return Math.abs(nearest.time_s - t) > MAX_AGE_S ? null : nearest.setpoint.offset_m;
  }

  function between(before, after, t) {
    const from = before.setpoint.offset_m;
    const to = after.setpoint.offset_m;
    const fraction = (t - before.time_s) / (after.time_s - before.time_s);
    const mix = key => from[key] + (to[key] - from[key]) * fraction;
    return {east: mix('east'), north: mix('north'), up: mix('up')};
  }

  function createLayers() {
    const style = {color: layerColor('arrow'), weight: 3, opacity: .95, interactive: false};
    const dotStyle = {...style, color: layerColor('setpoint'), weight: 2, radius: DOT_PX, fillOpacity: .5};
    const layers = {
      map,
      arrow: L.polyline([], style),
      dot: L.circleMarker([0, 0], dotStyle),
      label: L.tooltip({
        permanent: true,
        direction: 'right',
        offset: [6, 0],
        className: 'wp carrot-dist',
        interactive: false,
      }),
    };
    map.on('zoomend', () => {  // the arrow is measured in pixels
      if (drawn === layers && layers.t != null) place(layers.t);
    });
    return layers;
  }

  function targetFrom(aircraft, offset) {
    const metresPerDegreeEast = METRES_PER_DEGREE * Math.cos(aircraft.lat * Math.PI / 180);
    return L.latLng(aircraft.lat + offset.north / METRES_PER_DEGREE, aircraft.lng + offset.east / metresPerDegreeEast);
  }

  // Draws the target at time t, or removes it
  function place(t) {
    if (drawn?.map !== map) drawn = createLayers();
    drawn.t = t;
    drawn.arrow.remove();
    drawn.label.remove();
    const isAircraftShown = !MapMarkers.estimate() && marker && map.hasLayer(marker);
    const offset = isAircraftShown && $('ghost').checked && offsetAt(t);
    if (!offset) {
      drawn.dot.remove();
      return;
    }
    const target = targetFrom(marker.getLatLng(), offset);
    drawn.dot.setLatLng(target).addTo(map);
    if (carrotMode() !== 'off') drawArrow(target, offset);
  }

  // In pixels: from the aircraft marker's edge to the dot's edge, with a head of two short strokes
  function drawArrow(target, offset) {
    const from = map.latLngToLayerPoint(marker.getLatLng());
    const to = map.latLngToLayerPoint(target);
    const arrow = to.subtract(from);
    const length = arrow.distanceTo(L.point(0, 0));
    if (length < MIN_ARROW_PX) return;
    const along = arrow.divideBy(length);
    const across = L.point(-along.y, along.x);
    const start = from.add(along.multiplyBy(START_PX));
    const tip = to.subtract(along.multiplyBy(TIP_PX));
    const headBack = tip.subtract(along.multiplyBy(HEAD_PX));
    const headSide = across.multiplyBy(HEAD_SIDE_PX);
    const latLng = point => map.layerPointToLatLng(point);
    const shaft = [start, tip];
    const head = [headBack.add(headSide), tip, headBack.subtract(headSide)];
    drawn.arrow.setLatLngs([shaft.map(latLng), head.map(latLng)]).addTo(map);
    if (carrotMode() !== 'dist') return;
    const distance = Math.hypot(offset.east, offset.north);
    drawn.label.setLatLng(latLng(from.add(to).divideBy(2)))
      .setContent(carrotLabelText(distance, offset.up))
      .addTo(map);
  }

  return {place};
})();
