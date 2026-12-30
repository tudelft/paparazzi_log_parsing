// The colours of the path, aircraft, waypoints, setpoint and arrows (View ▾ → Colours), kept in this browser. A copied
// link carries changed colours (?colors=path-ff0000.arrow-00aa00): they show on the page it opens, without changing
// that browser's own choice.
// From flight-*.js: D, map, view3d, shownAt, show(), FlightMap, Scene3d, ViewPrefs.
window.LayerColors = (() => {
  const DEFAULTS = {
    path: '#1f6feb',
    aircraft: '#ffd33d',
    waypoints: '#8250df',
    setpoint: '#f0a020',
    arrow: '#f0a020',
    velocity: '#12b5cb',
    acceleration: '#e5399f',
  };
  const TEXT_SHADE = .75;  // of a colour, to read as text
  const swatches = document.querySelectorAll('#showMenu [data-color]');
  let changed = valid(fromLink() || ViewPrefs.get('colors'));  // {layer: '#rrggbb'}, only the ones not the default

  function valid(colors) {
    const isChange = ([layer, color]) => layer in DEFAULTS && /^#[0-9a-f]{6}$/.test(color) && color !== DEFAULTS[layer];
    return Object.fromEntries(Object.entries(colors || {}).filter(isChange));
  }

  // ---- In a link

  // The colours of the link that opened the page, taken out of the address; null without
  function fromLink() {
    const text = getParam('colors');
    if (text == null) return null;
    setParam('colors', null);
    const pairs = text.split('.').map(pair => pair.split('-'));
    return Object.fromEntries(pairs.map(([layer, hex]) => [layer, '#' + (hex || '').toLowerCase()]));
  }

  const isChanged = () => Object.keys(changed).length > 0;
  const toLink = () => Object.entries(changed).map(([layer, color]) => `${layer}-${color.slice(1)}`).join('.');

  // ---- For the layers

  const of = layer => changed[layer] || DEFAULTS[layer];

  // The colour chosen for a layer; undefined for the default
  const chosen = layer => changed[layer];

  function darker(color) {
    const channels = [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16));
    return '#' + channels.map(value => Math.round(value * TEXT_SHADE).toString(16).padStart(2, '0')).join('');
  }

  // ---- The menu

  function renderMenu() {
    for (const swatch of swatches) swatch.value = of(swatch.dataset.color);
    $('defaultColors').hidden = !isChanged();
    document.documentElement.style.setProperty('--carrot-dist', darker(of('arrow')));
  }

  function change(colors) {
    changed = valid(colors);
    ViewPrefs.set({colors: changed});
    renderMenu();
    if (D?.path?.length) redraw();
  }

  // Draws the map and the 3D view again, keeping where they look
  function redraw() {
    if (map) {
      const wasShownAt = shownAt;
      const center = map.getCenter();
      const zoom = map.getZoom();
      FlightMap.rebuild();
      map.setView(center, zoom, {animate: false});
      show(wasShownAt);
    }
    if (view3d) Scene3d.build();
  }

  for (const swatch of swatches) {
    swatch.onchange = () => change({...changed, [swatch.dataset.color]: swatch.value.toLowerCase()});
  }
  const reset = () => change({});
  $('defaultColors').onclick = reset;
  renderMenu();
  return {chosen, darker, isChanged, of, reset, toLink};
})();
