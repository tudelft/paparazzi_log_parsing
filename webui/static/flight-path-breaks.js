// Breaks in the path (a gap in time or points without a position, e.g. datalink loss): bridged by an estimate, a
// straight line at constant speed. It is drawn dashed, and the aircraft on the map is faded while it is on it.
// From flight-*.js: D, PATH_GAP_S, geoIndexes(), mapPos(), LayerColors, PathWindow.
window.PathBreaks = (() => {
  // Whether there is a break between two path points with a position (indexes, one after the other in geoIndexes())
  const isBreak = (before, after) =>
    after - before > 1 || D.path[after].time_s - D.path[before].time_s > PATH_GAP_S;

  // The estimate at time t, null outside the breaks: the path points (indexes) before and after the break, how far
  // between them (0 to 1) and the length of the break in seconds
  function estimateAt(t) {
    const indexes = geoIndexes();
    const timeOf = k => D.path[indexes[k]].time_s;
    let low = 0;
    let high = indexes.length - 1;
    if (high < 1 || !Number.isFinite(t) || t <= timeOf(low) || t >= timeOf(high)) return null;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (timeOf(middle) <= t) low = middle;
      else high = middle;
    }
    const start = timeOf(low);
    const seconds = timeOf(high) - start;
    if (t === start || !isBreak(indexes[low], indexes[high])) return null;
    return {before: indexes[low], after: indexes[high], fraction: seconds > 0 ? (t - start) / seconds : 0, seconds};
  }

  // [lat, lon] of an estimate
  function latLngOf({before, after, fraction}) {
    const from = mapPos(D.path[before]);
    const to = mapPos(D.path[after]);
    return [from.lat + (to.lat - from.lat) * fraction, from.lon + (to.lon - from.lon) * fraction];
  }

  // Adds the dashed lines to a layer of the map
  function addLines(layer, weight) {
    const indexes = geoIndexes();
    for (let k = 1; k < indexes.length; k++) {
      if (!isBreak(indexes[k - 1], indexes[k])) continue;
      breakLine(D.path[indexes[k - 1]], D.path[indexes[k]], weight).addTo(layer);
    }
  }

  function breakLine(before, after, weight) {
    const from = mapPos(before);
    const to = mapPos(after);
    const style = {color: LayerColors.of('path'), weight, opacity: .6, dashArray: '4 8'};
    const line = L.polyline([[from.lat, from.lon], [to.lat, to.lon]], style);
    PathWindow.setTimes(line, [before.time_s, before.time_s], [after.time_s, after.time_s]);
    const seconds = (after.time_s - before.time_s).toFixed(1);
    return line.bindTooltip(`No position for ${seconds} s: dashed is a straight-line estimate`, {sticky: true});
  }

  return {addLines, estimateAt, latLngOf};
})();
