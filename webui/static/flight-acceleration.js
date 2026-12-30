// The acceleration of the aircraft at a time, for the arrow in the 3D view: from the logged INS message through a
// low-pass, as the Acceleration plot has it (logbook/plots.json). Not from the flight path: its 5 values a second show
// the vibration of the motors as slow movements.
// From flight-*.js: MessageSeries, Series.
window.Acceleration = (() => {
  const PLOTS = {north: 'plot:accel_north', east: 'plot:accel_east', down: 'plot:accel_down'};
  const keys = () => Object.values(PLOTS).map(MessageSeries.withDefault);  // with the filter of the plot

  // Whether this log has it; false while the messages of the log are not known
  const isLogged = () => Object.values(PLOTS).every(MessageSeries.has);

  // Reads the values, once. Returns what went wrong, '' when they are there.
  async function load() {
    await Promise.all(keys().map(MessageSeries.read));
    return keys().map(key => Series.all[key].note).find(Boolean) || '';
  }

  // {north, east, down} in m/s², null when it is not logged at that time (or not read yet)
  function at(time) {
    const [north, east, down] = keys().map(key => valueAt(Series.all[key]?.ownLines?.[0], time));
    return [north, east, down].includes(null) ? null : {north, east, down};
  }

  // Between the two values around that time
  function valueAt(line, time) {
    if (!line) return null;
    const {path, values, maxGap} = line;
    const next = firstFrom(path, time);
    if (path[next]?.time_s === time) return values[next];
    if (next === 0 || next === path.length) return null;
    const [before, after] = [path[next - 1].time_s, path[next].time_s];
    const [from, to] = [values[next - 1], values[next]];
    if (after - before > maxGap || from == null || to == null) return null;
    return from + (to - from) * (time - before) / (after - before);
  }

  // The index of the first point at or after a time
  function firstFrom(path, time) {
    let low = 0;
    let high = path.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (path[middle].time_s < time) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  return {at, isLogged, load};
})();
