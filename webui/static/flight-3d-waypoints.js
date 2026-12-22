// The flight plan's waypoints in the 3D view (View ▾ → Show flight plan), with the ones that were moved in flight.
// From flight-*.js: D, view3d, shownAt, alt(), mapPos(), geographicPosition(), LayerColors, Marks3d,
// Update3d, ViewOptions, WaypointMoves.
window.Waypoints3d = (() => {
  const DOT_SIZE = .007;  // radius, of the size of the flight
  const DASH_SIZE = .01;
  const DASH_GAP = .008;
  const TEXT_PX = 13;
  const TEXT_OUTLINE_PX = 6;

  // Named _...: not shown in 3D
  const isHidden = waypoint => typeof waypoint.name === 'string' && waypoint.name.startsWith('_');

  // Gives the height of a waypoint above the start of the path (null: not known). The path is drawn at the INS height
  // when there is one, above the navigation origin (D.nav_origins, parser 1.24.0), so waypoints are measured from that
  // origin too: its altitude can be metres off the GPS altitude at takeoff. Waypoints the plan gives as x/y are flown
  // at their height above the plan's ground_alt, whatever the origin's altitude. Else against the first GPS altitude.
  function heights() {
    const first = D.path.find(point => geographicPosition(mapPos(point)) && alt(point) != null);
    const origin = first?.ins?.position_ned_m && originAt(first.time_s);
    const start = origin ? origin.alt_m + alt(first) : firstGpsAltitude();
    const localOffset = origin ? origin.alt_m - (D.flight_plan?.ground_alt_m ?? 0) : 0;
    return waypoint => {
      if (start == null || waypoint.alt_m == null) return null;
      return waypoint.alt_m - start + (waypoint.x != null ? localOffset : 0);
    };
  }

  function originAt(t) {
    const origins = D.nav_origins || [];
    return origins.filter(origin => origin.time_s <= t).pop() || origins[0];
  }

  function firstGpsAltitude() {
    const hasAltitude = point => point.position?.gps_alt_m != null && geographicPosition(mapPos(point));
    return D.path.find(hasAltitude)?.position.gps_alt_m;
  }

  // ---- Drawing

  // Shows or hides the waypoints as chosen; made once, when first shown
  function toggle() {
    const view = view3d;
    if (!view) return;
    const isShown = $('showPlan').checked;
    if (view.plan) view.plan.visible = isShown;
    else if (isShown) add(view);
    view.render();
  }

  function add(view) {
    view.plan = new THREE.Group();
    draw(view);
    view.scene.add(view.plan);
    Marks3d.scaleLabels(view.scene, view.camera, $('map3d').clientHeight);
    if (view.marker) Update3d.at(shownAt);
  }

  // Each waypoint at its height (on the ground when not known) with its name and a line down. Sets view.planDots, and
  // view.movedWaypoints: the ones with objects of their own, which move() moves with the time.
  function draw(view) {
    const heightOf = heights();
    const positionOf = waypoint =>
      view.toLocal(waypoint.lat, waypoint.lon, Math.max(0, heightOf(waypoint) ?? 0) * ViewOptions.heightScale());
    const drops = [];
    view.planDots = [];
    view.movedWaypoints = [];
    for (const {waypoint, moved} of shownWaypoints()) {
      const position = geographicPosition(waypoint) ? positionOf(waypoint) : new THREE.Vector3();
      const dot = addDot(view, position);
      const label = addLabel(view, position, String(waypoint.name ?? ''));
      if (moved) view.movedWaypoints.push({moved, dot, label, positionOf, ...addMovedLines(view, position, moved)});
      else if (position.y > 0) drops.push(position, Marks3d.below(position));
    }
    if (drops.length) view.plan.add(ViewOptions.heightLine(dashedLines(view, drops, .6)));
  }

  // The plan's waypoints, and the moved ones that are not in the plan
  function shownWaypoints() {
    const plan = (D.flight_plan?.waypoints || []).filter(geographicPosition);
    const notInPlan = WaypointMoves.all().filter(moved => !moved.plan);
    return [
      ...plan.map(waypoint => ({waypoint, moved: WaypointMoves.ofPlan(waypoint)})),
      ...notInPlan.map(moved => ({waypoint: {name: moved.name}, moved})),
    ].filter(({waypoint}) => !isHidden(waypoint));
  }

  function addDot(view, position, fade) {
    const dot = Marks3d.dot(LayerColors.of('waypoints'), view.size * DOT_SIZE, fade);
    dot.position.copy(position);
    view.plan.add(dot);
    view.planDots.push(dot);
    return dot;
  }

  // The name just above the dot, the same size on screen whatever the zoom (as on the map)
  function addLabel(view, position, name) {
    const label = new THREE.Sprite(new THREE.SpriteMaterial({depthTest: false, sizeAttenuation: false}));
    Marks3d.setText(label, Marks3d.textTexture(name, LayerColors.of('waypoints'), TEXT_OUTLINE_PX), TEXT_PX);
    label.center.set(.5, -.15);
    label.position.copy(position);
    view.plan.add(label);
    return label;
  }

  function dashedLines(view, points, opacity) {
    const color = LayerColors.of('waypoints');
    return Marks3d.dashedLines(points, {color, dash: view.size * DASH_SIZE, gap: view.size * DASH_GAP, opacity});
  }

  // Of a moved waypoint: its own line down, and its flight-plan position faint with a dashed line to where it is now
  function addMovedLines(view, position, moved) {
    const drop = ViewOptions.heightLine(dashedLines(view, [position, position], .6));
    const link = dashedLines(view, [position, position], .5);
    const planDot = moved.plan ? addDot(view, position, .4) : null;
    if (planDot) planDot.visible = link.visible = false;
    view.plan.add(drop, link);
    return {drop, link, planDot, shown: undefined};  // shown: the position drawn
  }

  // ---- Moved waypoints

  // Where they are at time t: only the ones whose position changed since the last call are touched
  function move(t) {
    for (const item of view3d?.movedWaypoints || []) {
      const waypoint = t == null ? item.moved.plan : WaypointMoves.positionAt(item.moved, t);
      if (waypoint === item.shown) continue;
      item.shown = waypoint;
      place(item, waypoint);
    }
  }

  function place({moved, dot, label, drop, link, planDot, positionOf}, waypoint) {
    const isAway = !!waypoint && !!moved.plan && !WaypointMoves.isSameSpot(waypoint, moved.plan);
    dot.visible = label.visible = !!waypoint;
    link.visible = isAway;
    if (planDot) planDot.visible = isAway;
    if (!waypoint) return;
    const position = positionOf(waypoint);
    dot.position.copy(position);
    label.position.copy(position);
    setLine(drop, position, Marks3d.below(position));
    if (isAway) setLine(link, planDot.position, position);
  }

  function setLine(line, from, to) {
    line.geometry.setFromPoints([from, to]);
    line.computeLineDistances();
  }

  return {heights, isHidden, move, toggle};
})();
