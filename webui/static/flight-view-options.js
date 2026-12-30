// The options of View ▾ kept in the address, most of them of the 3D view: heights stretched (?zx=5), height lines
// (?lines=1), ground (?ground=map), buildings (?buildings=0), aircraft model (?model=quad|plane|dot) and the setpoint
// (?ghost=1: the requested attitude and position target). The arrows of the aircraft are in flight-3d-motion.js.
// From flight-*.js: D, view3d, shownAt, show(), mapPos(), geographicPosition(), Aircraft3d, Ground3d, Motion3d,
// Scene3d, TargetArrow, Waypoints3d. From world3d.js: World3d.
window.ViewOptions = (() => {
  const HEIGHT_SCALES = [2, 5, 10];

  const heightScale = () => HEIGHT_SCALES.find(scale => scale === +getParam('zx')) || 1;

  // Marks a line of the 3D view as a height line: shown and hidden without building the view again
  function heightLine(line) {
    line.userData.heightLine = true;
    line.visible = $('heightLines').checked;
    return line;
  }

  // ---- The menu, for the map or the 3D view

  function renderMenu(is3d) {
    $('hiddenWaypointsBox').hidden = is3d;
    $('sectorsBox').hidden = is3d;
    $('view3dBox').hidden = !is3d;
    $('light3d').value = getParam('light') === 'bright' ? 'bright' : 'sun';
    $('model3d').value = getParam('model') || '';
    $('model3d').options[0].textContent = defaultModelText();
    $('heightLines').checked = getParam('lines') === '1';
    renderSetpoint(is3d);
    renderGround();
    $('buildings3d').checked = getParam('buildings') !== '0';
    $('heightScale').value = String(heightScale());
  }

  function defaultModelText() {
    const kind = D?.aircraft_model_3d;
    if (kind === 'custom') return D.aircraft_model_file ? 'Model: uploaded (aircraft)' : 'Model: auto';
    return kind ? `Model: ${kind} (aircraft)` : 'Model: auto';
  }

  // The map shows the position target only, the 3D view the requested attitude too
  function renderSetpoint(is3d) {
    const setpoints = (D?.path || []).map(point => point.setpoint).filter(Boolean);
    const hasTarget = setpoints.some(setpoint => setpoint.offset_m);
    $('carrotBox').hidden = !hasTarget;
    $('ghostBox').hidden = !(is3d ? setpoints.length : hasTarget);
    $('setpointColorBox').hidden = $('ghostBox').hidden;
    $('ghost').checked = getParam('ghost') === '1';
    TargetArrow.renderMenu();
    Motion3d.renderMenu();
  }

  // The aerial photo is of the Netherlands only
  function renderGround() {
    const position = (D?.path || []).map(mapPos).find(geographicPosition);
    const hasPhoto = Boolean(position && World3d.inNL(position.lat, position.lon));
    $('ground3d').hidden = !hasPhoto;
    $('ground3d').value = hasPhoto && getParam('ground') !== 'map' ? 'aerial' : 'map';
  }

  // ---- Changes

  $('heightScale').onchange = () => {
    setParam('zx', $('heightScale').value === '1' ? null : $('heightScale').value);
    Scene3d.build();
  };
  $('heightLines').onchange = () => {
    const isShown = $('heightLines').checked;
    setParam('lines', isShown ? '1' : null);
    view3d?.scene.traverse(object => {
      if (object.userData.heightLine) object.visible = isShown;
    });
    view3d?.render();
  };
  $('ground3d').onchange = () => {
    setParam('ground', $('ground3d').value === 'map' ? 'map' : null);
    Ground3d.replace();
  };
  $('buildings3d').onchange = () => {
    setParam('buildings', $('buildings3d').checked ? null : '0');
    Ground3d.toggleBuildings();
  };
  $('model3d').onchange = () => {
    setParam('model', $('model3d').value);
    Aircraft3d.replace();
  };
  $('ghost').onchange = () => {
    setParam('ghost', $('ghost').checked ? '1' : null);
    if (D?.path?.length) show(shownAt);
  };
  $('showPlan').addEventListener('change', () => Waypoints3d.toggle());  // the map has its own (flight-map-plan.js)

  return {heightLine, heightScale, renderMenu};
})();
