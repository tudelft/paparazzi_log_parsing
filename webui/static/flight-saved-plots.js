// Saved plots: charts that the flight's project or aircraft adds to this page. The default ones open with every
// flight, all are in "Saved plots ▾". The server (logbook/flight_plots.py) gives those the user may see.
// From flight-*.js: flightId, Charts, MessageSeries, SavedPlotsDialog, Series.
window.SavedPlots = (() => {
  let plots = [];
  let targets = [];  // what the user may save a plot for: {project_id, drone_id, label}
  let isStarted = false;

  async function load() {
    const answer = await api(`/api/flights/${flightId}/plots`);
    plots = answer.plots;
    targets = answer.targets;
    Charts.renderMenus();
    renderMenu();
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
      const chart = usable(plot, hasValues);
      if (chart.isComplete) Charts.addSaved(chart, plot.name);
    }
  }

  // {kind, keys, isComplete} of a plot, with the keys that pass
  function usable(plot, isUsable) {
    const {kind, keys} = Series.split(plot.series);
    if (kind === Series.XY) {  // X stays X
      return {kind, keys: keys.map(key => isUsable(key) ? key : ''), isComplete: keys.every(isUsable)};
    }
    const found = keys.filter(isUsable);
    return {kind, keys: found, isComplete: found.length > 0};
  }

  function hasValues(key) {
    if (MessageSeries.isKey(key)) return MessageSeries.has(key);
    return Series.find(key) != null && Series.isAvailable(key);
  }

  function addToCharts(id) {
    const plot = plots.find(one => one.id === id);
    Charts.addSaved(usable(plot, key => MessageSeries.isKey(key) || hasValues(key)), plot.name);
  }

  // ---- "Saved plots ▾": those of the project and of the aircraft

  // The server names the project and aircraft only for who may edit the plot
  function headingOf({label, project_id: projectId, drone_id: droneId}) {
    if (label) return label;
    if (projectId == null) return 'This aircraft';
    return droneId == null ? 'The project' : 'This aircraft in the project';
  }

  function groupHtml(heading) {
    const buttons = plots.filter(plot => headingOf(plot) === heading).map(plot =>
      `<button type="button" class="ext-item" data-plot="${plot.id}">${esc(plot.name)}`
      + (plot.is_default ? ' <span class="mute" title="Opens with every flight">default</span>' : '') + '</button>');
    return `<b class="mute">${esc(heading)}</b>${buttons.join('')}`;
  }

  function renderMenu() {
    const headings = [...new Set(plots.map(headingOf))];
    $('savedPlotsWrap').hidden = !plots.length && !canSave();
    $('savedPlotsMenu').innerHTML = headings.map(groupHtml).join('')
      + (canSave() ? '<button type="button" class="ext-item" data-manage>Manage saved plots…</button>' : '');
  }

  $('savedPlotsMenu').onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    $('savedPlotsMenu').hidden = true;
    if (button.dataset.plot) {
      addToCharts(Number(button.dataset.plot));
      Charts.showNewest();
    } else SavedPlotsDialog.manage();
  };

  const all = () => plots;
  const allTargets = () => targets;
  const canSave = () => targets.length > 0;
  return {all, allTargets, canSave, load, start};
})();
