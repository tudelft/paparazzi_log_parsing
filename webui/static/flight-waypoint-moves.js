// The waypoints that were moved during the flight (D.waypoint_moves, parser 1.22.0).
// A moved waypoint: {plan (the flight-plan waypoint, null when the plan has none), name, moves (in time order)};
// flight-map-plan.js adds `map`. From flight-*.js: D, geographicPosition().
window.WaypointMoves = (() => {
  const SAME_LAT = 5e-6;  // degrees, about half a metre
  const SAME_LON = 8e-6;
  const SAME_HEIGHT_M = .5;
  let byId = new Map();

  // Once the flight is loaded
  function setup() {
    byId = new Map();
    const moves = [...(D.waypoint_moves || [])].sort((a, b) => a.time_s - b.time_s);
    for (const move of moves) {
      if (!geographicPosition(move) || !Number.isFinite(move.time_s)) continue;
      if (!byId.has(move.wp_id)) byId.set(move.wp_id, createMoved(move));
      byId.get(move.wp_id).moves.push(move);
    }
  }

  // Waypoint id k is the plan's waypoint k - 1
  function createMoved({wp_id: id, name}) {
    const inPlan = (D.flight_plan?.waypoints || [])
      .find(waypoint => waypoint.index === id - 1 && (name == null || waypoint.name === name));
    return {
      plan: geographicPosition(inPlan) ? inPlan : null,
      name: name ?? inPlan?.name ?? `#${id}`,
      moves: [],
    };
  }

  const all = () => [...byId.values()];

  // The moved waypoint of a flight-plan waypoint, null when it was not moved
  const ofPlan = waypoint => all().find(moved => moved.plan === waypoint) || null;

  // Where a moved waypoint is at time t: its last move up to t, else its flight-plan position (null: not known yet)
  function positionAt(moved, t) {
    let position = moved.plan;
    for (const move of moved.moves) {
      if (move.time_s > t) break;
      position = move;
    }
    return position;
  }

  function isSameSpot(a, b) {
    return Math.abs(a.lat - b.lat) < SAME_LAT
      && Math.abs(a.lon - b.lon) < SAME_LON
      && Math.abs((a.alt_m ?? 0) - (b.alt_m ?? 0)) < SAME_HEIGHT_M;
  }

  return {all, isSameSpot, ofPlan, positionAt, setup};
})();
