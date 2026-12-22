// Choices of View ▾ kept in this browser, not in the address: the colours (flight-colors.js), the arrow to the
// position target (flight-target-arrow.js) and the instruments (flight-instruments.js).
window.ViewPrefs = (() => {
  const STORAGE_KEY = 'logbook.flight.view';
  const prefs = load();  // {colors: {layer: '#rrggbb'}, carrot, carrotDist, instruments}

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return saved && typeof saved === 'object' ? saved : {};
    } catch {
      return {};
    }
  }

  const get = name => prefs[name];

  function set(changes) {
    Object.assign(prefs, changes);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch { /* private mode */ }
  }

  return {get, set};
})();
