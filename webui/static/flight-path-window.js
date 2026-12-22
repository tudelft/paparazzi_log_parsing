// View ▾ → Path: the whole path, or only the part around the time shown (?around=<seconds before and after>), on
// the map and in 3D, for this flight and the overlapping ones. The lines are made once and give the time of their points
// here (setTimes); update() then shows the part around the time.
// From flight-*.js: map, view3d.
window.PathWindow = (() => {
  const select = $('pathAround');
  let shownTime = null;

  // ---- The times of a line

  // The times of each piece of a path, given those of all its points
  function split(times, pieces) {
    let start = 0;
    return pieces.map(piece => times.slice(start, start += piece.length));
  }

  // `line` is a Leaflet or three.js line, or a Leaflet circle for a single point. Its points are at `times` (sorted, on
  // this flight's clock). A line over a break gives `until` too: each point then stands for the time from times[i] to
  // until[i], so that the line shows as a whole.
  function setTimes(line, times, until = times) {
    line.pathTimes = {times, until, points: line.getLatLngs?.(), range: null};
    return line;
  }

  // ---- Showing a part

  // How many items at the start of a sorted list pass the test
  function countFirst(list, test) {
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (test(list[middle])) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  function clip(line, from, to) {
    const {times, until, points, range} = line.pathTimes;
    const start = countFirst(until, time => time < from);
    const end = Math.max(start, countFirst(times, time => time <= to));
    if (range ? range[0] === start && range[1] === end : end - start === times.length) return;  // as drawn
    line.pathTimes.range = [start, end];
    if (line.geometry) line.geometry.setDrawRange(start, end - start);
    else if (points) line.setLatLngs(points.slice(start, end));
    else line.setStyle({stroke: end > start, fill: end > start});
  }

  // Shows the part around time t, by default the last one given. The caller draws the 3D view.
  function update(t = shownTime) {
    shownTime = t;
    const seconds = Number(select.value) || Infinity;
    if (t == null) return;
    const clipLine = line => {
      if (line.pathTimes) clip(line, t - seconds, t + seconds);
    };
    map?.eachLayer(clipLine);
    view3d?.scene.children.forEach(clipLine);
  }

  // ---- The choice

  function restore() {
    const asked = new URLSearchParams(location.search).get('around');
    if ([...select.options].some(option => option.value === asked)) select.value = asked;
  }

  select.onchange = () => {
    const url = new URL(location.href);
    if (select.value) url.searchParams.set('around', select.value);
    else url.searchParams.delete('around');
    history.replaceState(history.state, '', url);
    update();
    view3d?.render();
  };

  restore();
  return {setTimes, split, update};
})();
