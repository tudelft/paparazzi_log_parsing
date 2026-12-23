// The tabs only an aircraft has on its page (detail.html): Technical log, Configuration and Documents. Each is a file
// with setup(pane, page), load(), render(), tab() (label and count, or null to leave it out) and its state in the URL.
// From aircraft-*.js: AircraftLog, AircraftConfiguration, AircraftDocuments.
window.AircraftTabs = (() => {
  const TABS = {
    'technical-log': AircraftLog,
    configuration: AircraftConfiguration,
    documents: AircraftDocuments,
  };
  const features = Object.values(TABS);
  let isSetUp = false;

  async function load(feature) {
    try {
      await feature.load();
    } catch (error) {
      console.error(error);  // the tab stays as it was
    }
  }

  // id: the aircraft; flights(): its flights; reload(): reads the aircraft again; drawTabs(): the row of tabs
  async function setup({id, flights, reload, drawTabs}) {
    const loadAll = () => Promise.all(features.map(load)).then(drawTabs);
    const changed = () => {
      reload();
      loadAll();
    };
    for (const [key, feature] of Object.entries(TABS)) {
      const pane = document.createElement('section');
      pane.className = 'card off-tab';
      pane.dataset.pane = key;
      document.getElementById('moduleCards').before(pane);
      feature.setup(pane, {id, flights, changed});
    }
    isSetUp = true;
    await loadAll();
  }

  // [[key, label, count]]
  const list = () => !isSetUp ? [] : Object.entries(TABS).filter(([, feature]) => feature.tab())
    .map(([key, feature]) => [key, ...feature.tab()]);

  const render = () => isSetUp && features.forEach(feature => feature.render());
  const readUrl = params => features.forEach(feature => feature.readUrl?.(params));
  const writeUrl = params => features.forEach(feature => feature.writeUrl?.(params));

  return {keys: Object.keys(TABS), list, readUrl, render, setup, writeUrl};
})();
