// The ground and the buildings of the 3D view, each changed on its own (no rebuild of the rest, no flashing).
// From flight-*.js: D, view3d, mapPos(), geographicPosition(), Marks3d, Place3d, ViewOptions.
// From world3d.js: World3d.
window.Ground3d = (() => {
  const PATH_CHECKS = 50;  // about this many path points are checked for being inside a building

  const source = () => $('ground3d').value === 'aerial' && !$('ground3d').hidden ? 'aerial' : 'map';

  // Replaces the ground: the map or the aerial photo, as chosen
  function replace() {
    const view = view3d;
    if (!view) return;
    if (view.ground) {
      view.scene.remove(view.ground);
      Marks3d.disposeTree(view.ground);
    }
    view.ground = new THREE.Group();
    view.scene.add(view.ground);
    view.land = World3d.ground(view.ground, view.groundBox, view.origin, view.toLocal, view.render, source());
    view.render();
  }

  // Shows or hides the buildings, with the location's own model; loaded once, when first shown
  function toggleBuildings() {
    const view = view3d;
    if (!view) return;
    const isShown = $('buildings3d').checked;
    if (view.buildings) view.buildings.visible = isShown;
    else if (isShown) addBuildings(view);
    Place3d.toggle(isShown);
    view.render();
  }

  // Not around an indoor flight (OptiTrack): the flight is inside that building
  function addBuildings(view) {
    view.buildings = new THREE.Group();
    view.scene.add(view.buildings);
    const step = Math.max(1, Math.floor(D.path.length / PATH_CHECKS));
    const within = D.path.filter((point, i) => i % step === 0)
      .map(mapPos)
      .filter(geographicPosition)
      .map(({lat, lon}) => [lat, lon]);
    const options = {scale: ViewOptions.heightScale(), within, live: () => view3d === view};
    World3d.buildings(view.buildings, view.groundBox, view.origin, view.toLocal, view.render, options);
  }

  return {replace, toggleBuildings};
})();
