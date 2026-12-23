// The Map / 3D switch. 3D is the default; ?view=map keeps the map, and without positions or WebGL the map is shown
// instead.
// From flight-*.js: D, map, marker, FlightMap, MapSetpoint, Scene3d, ViewOptions.
window.ViewSwitch = (() => {
  const TITLE_3D = $('view3d').title;
  let canShow3d = true;

  const is3d = () => canShow3d && getParam('view') !== 'map';

  function choose(isTo3d) {
    setParam('view', isTo3d ? null : 'map');
    render(isTo3d);
  }

  // Shows the view of the address
  function apply() {
    choose(is3d());
  }

  function render(isTo3d) {
    $('view2d').setAttribute('aria-pressed', String(!isTo3d));
    $('view3d').setAttribute('aria-pressed', String(isTo3d));
    $('map').hidden = isTo3d;
    $('map3d').hidden = !isTo3d;
    ViewOptions.renderMenu(isTo3d);
    if (isTo3d) {
      Scene3d.build();
      return;
    }
    Scene3d.dispose();
    if (map) FlightMap.onShown();
    if (marker && D?.path?.length) MapSetpoint.place(+$('scrub').value);  // Setpoint as just set from the address
  }

  // When 3D cannot be drawn (no positions, three.js or WebGL unavailable); the address stays the same.
  // canRetry: three.js did not load, a click on 3D tries again
  function disable3d({canRetry = false} = {}) {
    if (!canShow3d) return;
    canShow3d = false;
    render(false);
    $('view3d').disabled = !canRetry;
    $('view3d').title = canRetry ? 'The 3D viewer could not be loaded: click to try again'
      : 'No 3D view for this flight (no positions, or the 3D viewer could not start)';
  }

  $('view2d').onclick = () => choose(false);
  $('view3d').onclick = () => {
    canShow3d = true;
    $('view3d').title = TITLE_3D;
    choose(true);
  };
  return {apply, disable3d, is3d};
})();
