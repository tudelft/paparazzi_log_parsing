// Saved plots: charts that the flight's project or aircraft adds to this page. The default ones open with every
// flight, the others are in "+ Add chart". The server (logbook/flight_plots.py) gives those the user may see.
// From flight-*.js: flightId, Charts, MessageSeries, Series.
window.SavedPlots = (() => {
  let plots = [];
  let targets = [];  // what the user may save a plot for: {project_id, drone_id, label}
  let isStarted = false;

  async function load() {
    const answer = await api(`/api/flights/${flightId}/plots`);
    plots = answer.plots;
    targets = answer.targets;
    Charts.renderMenus();
  }

  // Once, when the charts are first shown. withDefaults: not when a link says which charts there are
  async function start(withDefaults) {
    if (isStarted) return;
    isStarted = true;
    await load();
    if (withDefaults) await addDefaults();
  }

  // The default plots this log has values for
  async function addDefaults() {
    const defaults = plots.filter(plot => plot.is_default);
    if (defaults.some(plot => plot.series.some(MessageSeries.isKey))) {
      await MessageSeries.start().catch(() => {});  // without the list, only the values of the path
    }
    for (const plot of defaults) {
      const keys = plot.series.filter(hasValues);
      if (keys.length) Charts.addSaved(keys, plot.name);
    }
  }

  function hasValues(key) {
    if (MessageSeries.isKey(key)) return MessageSeries.has(key);
    return Series.find(key) != null && Series.isAvailable(key);
  }

  function addToCharts(id) {
    const plot = plots.find(one => one.id === id);
    const keys = plot.series.filter(key => MessageSeries.isKey(key) || hasValues(key));
    Charts.addSaved(keys, plot.name);
  }

  const all = () => plots;
  const allTargets = () => targets;
  const canSave = () => targets.length > 0;
  return {addToCharts, all, allTargets, canSave, load, start};
})();
