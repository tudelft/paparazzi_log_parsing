// The waypoints of the flight plan on the map.

// The moved waypoints on the map at time t: only the ones whose position changed since the last call are touched.
function moveWaypoints2d(t) {
  for (const m of movedWaypoints.values()) {
    const g = m.map, pos = g && waypointAt(m, t);
    if (!g || pos === g.shown) continue;
    g.shown = pos;
    const off = !!(pos && m.plan) && !sameSpot(pos, m.plan);
    if (pos) g.marker.setLatLng([pos.lat, pos.lon]).setTooltipContent(g.label(m.name, pos.alt_m)).addTo(g.group);
    else g.marker.remove();
    if (!m.plan) continue;
    if (off) { g.plan.addTo(g.group); g.link.setLatLngs([[m.plan.lat, m.plan.lon], [pos.lat, pos.lon]]).addTo(g.group); }
    else { g.plan.remove(); g.link.remove(); }
  }
}
