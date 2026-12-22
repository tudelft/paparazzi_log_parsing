// The light and the sky of the 3D view (?light=bright): the sun at the flight's time and place, or bright even light.
// From flight-*.js: D, view3d, shownAt, Update3d. From model3d.js: Model3d.
window.Light3d = (() => {
  const mode = () => new URLSearchParams(location.search).get('light') === 'bright' ? 'bright' : 'sun';

  // Where the sun was during the flight, null when its time is not known
  function sunDirection({lat, lon}) {
    const utc = D.path.find(point => point.utc)?.utc;
    return utc ? Model3d.sunDirection(Date.parse(utc), lat, lon) : null;
  }

  function apply(view) {
    view.light.set(mode(), view.sunDirection);
    view.sky.set(mode(), view.sunDirection);
  }

  // The sun follows the aircraft, so its parts shade each other (no shadow on the ground)
  function follow({marker, light, shadowReach}) {
    if (marker.visible) light.aim(marker.position, shadowReach);
  }

  $('light3d').onchange = () => {
    const url = new URL(location.href);
    if ($('light3d').value === 'bright') url.searchParams.set('light', 'bright');
    else url.searchParams.delete('light');
    history.replaceState(history.state, '', url);
    if (!view3d) return;
    apply(view3d);
    Update3d.at(shownAt);
  };

  return {apply, follow, mode, sunDirection};
})();
