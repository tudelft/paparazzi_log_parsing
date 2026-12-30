// Saved plots: charts that the flight's project or aircraft adds to this page. The default ones open with every
// flight, all are in "Saved plots ▾". A set is all charts together: the default one opens in place of the standard
// charts and the default plots. The server (logbook/flight_plots.py) gives those the user may see.
// From flight-*.js: flightId, Charts, MessageSeries, SavedPlotsDialog, Series.
window.SavedPlots = (() => {
  let plots = [];
  let sets = [];  // as plots, with charts [{name, series}] instead of series
  let defaultSet = null;  // the id of the set to open with
  let targets = [];  // what the user may save a plot for: {project_id, drone_id, label}
  let isStarted = false;

  async function load() {
    const answer = await api(`/api/flights/${flightId}/plots`);
    plots = answer.plots;
    sets = answer.sets;
    defaultSet = answer.default_set;
    targets = answer.targets;
    renderMenu();
    Charts.renderMenus();  // after renderMenu(): it also disables the plots in it when there are too many charts
  }

  // Once, when the charts are first shown. withDefaults: not when a link says which charts there are
  async function start(withDefaults) {
    if (isStarted) return;
    isStarted = true;
    await load();
    if (!withDefaults) return;
    if (defaultSet == null) await addDefaults();
    else await openSet(defaultSet);
  }

  // Without the list of messages, only the values of the path
  async function readMessageList(saved) {
    if (saved.some(({series}) => Series.split(series).keys.some(MessageSeries.isKey))) await MessageSeries.start().catch(() => {});
  }

  // The default plots this log has values for
  async function addDefaults() {
    const defaults = plots.filter(plot => plot.is_default);
    await readMessageList(defaults);
    for (const plot of defaults) {
      if (usable(plot, hasValues).isComplete) addChart(plot, hasValues);
    }
  }

  // The charts of a set that this log has values for. Charts that the user changed in the meantime stay.
  async function openSet(id) {
    const {name, charts} = sets.find(one => one.id === id);
    const before = Charts.toLink();
    await readMessageList(charts);
    if (Charts.toLink() !== before) return;
    const found = charts.map(chart => ({...usable(chart, hasValues), title: chart.name}))
      .filter(chart => chart.isComplete);
    if (found.length) Charts.replaceAll(found);
    const missing = charts.length - found.length;
    const note = `${name}: ${missing} of ${charts.length} charts not shown, this log has no values for them`;
    $('setNote').textContent = missing ? note : '';
  }

  async function openStandard() {
    $('setNote').textContent = '';
    Charts.showStandard();
    await addDefaults();
  }

  // {kind, keys, names, isComplete} of a plot, with the keys that pass
  function usable(plot, isUsable) {
    const {kind, keys, names} = Series.split(plot.series);
    if (kind === Series.DISCHARGE) return {kind, keys, isComplete: Series.isAvailable('energyUsed')};
    if (kind === Series.XY) {  // X stays X
      return {kind, names, keys: keys.map(key => isUsable(key) ? key : ''), isComplete: keys.every(isUsable)};
    }
    // A value of the path that this flight lacks stays (it is not shown), so that a set saved again still has it
    const kept = keys.filter(key => isUsable(key) || !MessageSeries.isKey(key));
    return {kind, names, keys: kept, isComplete: keys.some(isUsable)};
  }

  function hasValues(key) {
    if (MessageSeries.isKey(key)) return MessageSeries.has(key);
    return Series.find(key) != null && Series.isAvailable(key);
  }

  const addChart = (plot, isUsable) => Charts.addSaved({...usable(plot, isUsable), id: plot.id}, plot.name);

  function addToCharts(id) {
    const plot = plots.find(one => one.id === id);
    addChart(plot, key => MessageSeries.isKey(key) || hasValues(key));
  }

  // ---- "Saved plots ▾": the sets, and the plots of the project and of the aircraft

  // The server names the project and aircraft only for who may edit the plot
  function headingOf({label, project_id: projectId, drone_id: droneId}) {
    if (label) return label;
    if (projectId == null) return 'This aircraft';
    return droneId == null ? 'The project' : 'This aircraft in the project';
  }

  // Default plots do not open when there is a default set
  function groupHtml(heading) {
    const buttons = plots.filter(plot => headingOf(plot) === heading)
      .map(plot => itemHtml(`data-plot="${plot.id}"`, plot.name, plot.is_default && defaultSet == null));
    return `<b class="mute">${esc(heading)}</b>${buttons.join('')}`;
  }

  function itemHtml(data, name, isDefault = false) {
    return `<button type="button" class="ext-item" ${data}>${esc(name)}`
      + (isDefault ? ' <span class="mute" title="Opens with every flight">default</span>' : '') + '</button>';
  }

  function setsHtml() {
    if (!sets.length) return '';
    return '<b class="mute">Sets: replace all charts</b>'
      + sets.map(set => itemHtml(`data-set="${set.id}"`, set.name, set.id === defaultSet)).join('')
      + itemHtml('data-standard', 'Standard charts');
  }

  function renderMenu() {
    const headings = [...new Set(plots.map(headingOf))];
    $('savedPlotsWrap').hidden = !plots.length && !sets.length && !canSave();
    $('savedPlotsMenu').innerHTML = setsHtml() + headings.map(groupHtml).join('')
      + (canSave() ? itemHtml('data-save-set', 'Save all charts as a set…') + itemHtml('data-manage', 'Manage…') : '');
  }

  $('savedPlotsMenu').onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    $('savedPlotsMenu').hidden = true;
    if (button.dataset.plot) {
      addToCharts(Number(button.dataset.plot));
      Charts.showNewest();
    } else if (button.dataset.set) openSet(Number(button.dataset.set));
    else if (button.dataset.standard != null) openStandard();
    else if (button.dataset.saveSet != null) SavedPlotsDialog.saveSet();
    else SavedPlotsDialog.manage();
  };

  const all = () => plots;
  const allSets = () => sets;
  const allTargets = () => targets;
  const canSave = () => targets.length > 0;
  return {all, allSets, allTargets, canSave, load, start};
})();
