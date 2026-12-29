// The aircraft in the 3D view: this flight's with its setpoint ghost, and the overlapping flights' ones.
// From flight-*.js: D, view3d, activeTab, shownAt, AircraftModel, LayerColors, Attitude3d, Light3d,
// Marks3d, Setpoint3d, Standing3d, Update3d. From model3d.js: Model3d.
window.Aircraft3d = (() => {
  const DOT_SIZE = .9;  // of the size of a model
  const OTHER_DOT_SIZE = .75;
  const FADED_OPACITY = .3;

  // The model chosen in View ▾, else the one set on the aircraft (Edit aircraft)
  const chosenKind = () => $('model3d').value || AircraftModel.kindOf(D);

  const markers = view => [view.marker, ...view.others.map(other => other.marker)];

  // Replaces all aircraft and the ghost by ones in the chosen model
  async function replace() {
    const view = view3d;
    if (!view) return;
    const kind = chosenKind();
    if (kind === 'custom') await Model3d.load(D.aircraft_model_file);
    if (view3d !== view) return;  // rebuilt or closed
    removeAll(view);
    addAll(view, kind);
    view.light.set(Light3d.mode(), view.sunDirection);  // the light's reflections on the new materials
    spinRotors(view);
    Update3d.at(shownAt);
  }

  function removeAll(view) {
    for (const object of [view.ghost, ...markers(view)]) {
      if (!object) continue;
      view.scene.remove(object);
      Marks3d.disposeTree(object);
    }
    cancelAnimationFrame(view.spinFrame);
  }

  function addAll(view, kind) {
    const isDot = kind === 'dot';
    const radius = view.aircraftRadius;
    // an uploaded model keeps its own colours unless one is chosen
    const chosenColor = LayerColors.chosen('aircraft') || null;
    view.marker = isDot ? Marks3d.ball(LayerColors.of('aircraft'), radius * DOT_SIZE)
      : AircraftModel.create(kind, radius, chosenColor, D.aircraft_model_file);
    view.scene.add(view.marker);
    view.ghost = Setpoint3d.createGhost(view.marker);
    view.ghost.visible = false;
    view.scene.add(view.ghost);
    for (const other of view.others) {  // each in its own aircraft's model, all dots when dot is chosen
      other.marker = isDot ? Marks3d.ball(other.color, radius * OTHER_DOT_SIZE)
        : AircraftModel.create(other.model, radius, other.color, other.file);
      view.scene.add(other.marker);
    }
    for (const marker of markers(view)) {
      marker.userData.hasAttitude = !isDot;
      marker.traverse(part => { part.castShadow = part.isMesh; });
    }
  }

  // Rotors of uploaded models (moving parts that spin) turn smoothly in real time at the speed of the current logged
  // command, also while paused: a frame loop, only while the 3D view shows such an aircraft.
  function spinRotors(view) {
    const hasRotors = marker => marker.userData.moving?.some(({part}) => part.motion === 'spin');
    const spinning = markers(view).filter(hasRotors);
    if (!spinning.length) return;
    const drawFrame = () => {
      if (view3d !== view) return;  // rebuilt or closed
      view.spinFrame = requestAnimationFrame(drawFrame);
      const shown = spinning.filter(marker => marker.visible);
      if (activeTab !== 'path' || $('map3d').hidden || !shown.length) return;
      const now = performance.now() / 1000;
      for (const marker of shown) Model3d.pose(marker, marker.userData.actuators, now);
      view.render();
    };
    view.spinFrame = requestAnimationFrame(drawFrame);
  }

  // ---- At the time shown

  const measuredAttitude = point => Attitude3d.quaternion(point.attitude);

  // around: the samples of its path at that time (Update3d), null: none, not shown
  function place(marker, around) {
    marker.visible = !!around;
    if (!around) return;
    const {from, to, fraction} = around;
    if (to) marker.position.lerpVectors(from.position, to.position, fraction);
    else marker.position.copy(from.position);
    const attitude = marker.userData.hasAttitude && Attitude3d.blend(around, measuredAttitude);
    if (attitude) marker.quaternion.copy(attitude);
    if (marker.userData.hasAttitude) Standing3d.raise(marker);
    if (!marker.userData.moving?.length) return;
    marker.userData.actuators = to ? blendActuators(from.point.actuators, to.point.actuators, fraction)
      : from.point.actuators;
    Model3d.pose(marker, marker.userData.actuators, performance.now() / 1000);
  }

  function blendActuators(from, to, fraction) {
    if (!from || !to) return from || to;
    const blended = {...from};
    for (const key in to) {
      if (Number.isFinite(from[key]) && Number.isFinite(to[key])) blended[key] += (to[key] - from[key]) * fraction;
    }
    return blended;
  }

  // Makes an aircraft see-through (on an estimated part of the path), or solid again
  function fade(marker, isFaded) {
    if (!!marker.userData.isFaded === isFaded) return;
    marker.userData.isFaded = isFaded;
    marker.traverse(({material}) => {
      if (!material) return;
      const {opacity, transparent, depthWrite} = material;
      const solid = material.userData.solid ??= {opacity, transparent, depthWrite};
      const faded = {opacity: solid.opacity * FADED_OPACITY, transparent: true, depthWrite: false};
      Object.assign(material, isFaded ? faded : solid);
      material.needsUpdate = true;
    });
  }

  return {chosenKind, fade, place, replace};
})();
