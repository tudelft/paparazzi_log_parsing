// The aircraft models of the 3D view: a simple quad or plane, or the aircraft's uploaded model.
// From model3d.js: Model3d.
window.AircraftModel = (() => {
  const RED = '#cf222e';  // nose and front arms
  const BODY_COLOR = '#ffd33d';
  const REAR_ARM_COLOR = '#57606a';
  const ROTOR_COLOR = '#8c959f';
  const PLANE_AIRSPEED_MS = 8;  // half of the flight faster than this: a plane
  const MIN_AIRSPEEDS = 20;

  // The model set on a flight's aircraft (its uploaded one: custom), else guessed; detail: the flight as D
  function kindOf(detail) {
    const kind = detail?.aircraft_model_3d;
    if (!kind || (kind === 'custom' && !detail.aircraft_model_file)) return guess(detail);
    return kind;
  }

  // A plane when the flight keeps an airspeed, else a quad
  function guess(detail) {
    const landing = detail?.landing_time_s ?? Infinity;
    const airspeeds = (detail?.path || [])
      .filter(point => point.time_s >= detail.takeoff_time_s && point.time_s <= landing)
      .map(point => point.airspeed?.eas_ms)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const median = airspeeds[airspeeds.length >> 1];
    return airspeeds.length > MIN_AIRSPEEDS && median > PLANE_AIRSPEED_MS ? 'plane' : 'quad';
  }

  // A small aircraft (nose along -z, right wing +x, up +y) of size `radius`, its body in color.
  // custom: the uploaded model (file, loaded by Scene3d), in its own colours unless a colour is given; a quad when it
  // could not be read.
  function create(kind, radius, color, file) {
    const uploaded = kind === 'custom' && Model3d.loaded(file);
    if (uploaded) return Model3d.instance(uploaded, file, radius, color, !color);
    const group = new THREE.Group();
    const bodyColor = color || BODY_COLOR;
    if (kind === 'plane') addPlane(group, radius, bodyColor);
    else addQuad(group, radius, bodyColor);
    return group;
  }

  // A box of [width, height, depth] at [x, y, z]
  function addBox(group, size, color, position = [0, 0, 0]) {
    const material = new THREE.MeshStandardMaterial({color, roughness: .55, metalness: 0});
    const box = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    box.position.set(...position);
    group.add(box);
    return box;
  }

  function addPlane(group, r, color) {
    const dark = '#' + new THREE.Color(color).multiplyScalar(.85).getHexString();
    addBox(group, [r * .35, r * .3, r * 2.2], color);  // fuselage
    addBox(group, [r * 2.8, r * .06, r * .55], dark, [0, 0, -r * .15]);  // wing
    addBox(group, [r * 1.1, r * .05, r * .3], dark, [0, 0, r * .95]);  // tailplane
    addBox(group, [r * .05, r * .5, r * .35], dark, [0, r * .25, r * .95]);  // fin
    addBox(group, [r * .36, r * .31, r * .12], RED, [0, 0, -r * 1.1]);  // nose
  }

  function addQuad(group, r, color) {
    addBox(group, [r * .5, r * .2, r * .5], color);
    for (const [x, z] of [[1, -1], [-1, -1], [1, 1], [-1, 1]]) {
      const isFront = z < 0;
      const armColor = isFront ? RED : REAR_ARM_COLOR;
      const arm = addBox(group, [r * 1.5, r * .08, r * .12], armColor, [x * r * .5, 0, z * r * .5]);
      arm.rotation.y = x * z > 0 ? -Math.PI / 4 : Math.PI / 4;
      const rotor = rotorDisc(r * .45, r * .03);
      rotor.position.set(x * r * .9, r * .1, z * r * .9);
      group.add(rotor);
    }
  }

  function rotorDisc(radius, height) {
    const look = {color: ROTOR_COLOR, roughness: .5, transparent: true, opacity: .55};
    return new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 24), new THREE.MeshStandardMaterial(look));
  }

  return {create, kindOf};
})();
