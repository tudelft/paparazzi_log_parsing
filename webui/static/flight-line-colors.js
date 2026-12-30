// The colours of the lines in one chart. A value of the flight path has its own colour (flight-series.js); every line
// of a message gets one that the chart does not have yet, so that two messages are not both blue. A ready-made plot can
// have a fixed one (plots.json): a target has that of its measured value.
// From flight-*.js: Series.
window.LineColors = (() => {
  const COLORS = ['#1f6feb', '#cf222e', '#1a7f37', '#8250df', '#e36209', '#0891b2', '#d63384', '#9a6700',
    '#57606a', '#0a7d6f', '#6639ba', '#bc4c00'];

  const at = i => COLORS[i % COLORS.length];

  // {key: [a colour per line]} for the series of a chart; with more lines than colours, each is used equally often
  function of(keys) {
    const uses = Object.fromEntries(COLORS.map(color => [color, 0]));
    // Not when it has several lines after all
    const fixedOf = ({fixedColor, ownLines}) => ownLines.length > 1 ? undefined : fixedColor;
    const isOfMessage = key => Series.all[key].lines != null;
    const ownColorOf = key => isOfMessage(key) ? fixedOf(Series.all[key]) : Series.all[key].color;
    for (const key of keys) {
      const color = ownColorOf(key);
      if (color in uses) uses[color]++;
    }

    function takeColor() {
      const fewest = Math.min(...Object.values(uses));
      const color = COLORS.find(other => uses[other] === fewest);
      uses[color]++;
      return color;
    }

    // Also one for a message that is still being read
    function colorsOf(key) {
      const color = ownColorOf(key);
      return color ? [color] : Array.from({length: Series.all[key].ownLines.length || 1}, takeColor);
    }

    return Object.fromEntries(keys.map(key => [key, colorsOf(key)]));
  }

  return {at, of};
})();
