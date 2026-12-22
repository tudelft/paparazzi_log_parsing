// The location's own 3D model (D.place_model, e.g. an indoor flight arena), shown with the buildings.
// From flight-*.js: D, me, view3d, ViewOptions. From model3d.js: Model3d.
window.Place3d = (() => {
  const COLOR = '#b8bcc2';  // of parts without a material of their own
  const AXES = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]};

  function toggle(isShown) {
    const view = view3d;
    const template = Model3d.loaded(D.place_model);
    $('placeModelBtn').hidden = !(me?.is_admin && template);
    if (!view || !template) return;
    if (!view.place && isShown) {
      view.place = create(template, D.place_model.up);
      pose(view, D.place_model);
      view.scene.add(view.place);
    }
    if (view.place) view.place.visible = isShown;
  }

  // The group holds the position and heading, its child the scale (stretched with the heights), and that the model
  // with its up axis (e.g. +z) turned up
  function create(template, up) {
    const model = template.clone(true);
    const grey = new THREE.MeshStandardMaterial({color: COLOR, roughness: .8, metalness: 0, side: THREE.DoubleSide});
    model.traverse(part => {
      if (part.isMesh && !part.userData.ownMaterial) part.material = grey;
    });
    const [sign, axis] = up;
    const modelUp = new THREE.Vector3(...AXES[axis]).multiplyScalar(sign === '-' ? -1 : 1);
    model.quaternion.setFromUnitVectors(modelUp, new THREE.Vector3(0, 1, 0));
    const scaled = new THREE.Group();
    scaled.add(model);
    const group = new THREE.Group();
    group.add(scaled);
    return group;
  }

  // In metres around the location's centre, turned clockwise by its heading (0: the model's +x to the east)
  function pose({place, toLocal}, placement) {
    const stretch = ViewOptions.heightScale();
    const {scale} = placement;
    place.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -placement.heading_deg * Math.PI / 180);
    place.children[0].scale.set(scale, scale * stretch, scale);
    place.position.copy(toLocal(placement.lat, placement.lon, placement.height_m * stretch))
      .add(new THREE.Vector3(placement.east_m, 0, -placement.north_m));
  }

  return {pose, toggle};
})();
