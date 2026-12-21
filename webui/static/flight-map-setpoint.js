// The position target on the map.

// The position target on the map (Setpoint): an orange dot, and an arrow to it from the aircraft. The logged offset
// from the measured position, between the path points that carry one, as smooth as the aircraft.
let carrot2d = null;
function setpointOffsetAt(t) {
  const sp = D.path.setpoints ||= D.path.filter(p => Number.isFinite(p.setpoint?.offset_m?.east) && Number.isFinite(p.setpoint.offset_m.north));
  if (!sp.length) return null;
  let lo = 0, hi = sp.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; sp[mid].time_s < t ? lo = mid : hi = mid; }
  const a = sp[lo].setpoint.offset_m, b = sp[hi].setpoint.offset_m, span = sp[hi].time_s - sp[lo].time_s;
  if (span > 0 && span <= SMOOTH_GAP && t > sp[lo].time_s && t < sp[hi].time_s) {
    const f = (t - sp[lo].time_s) / span;
    return {east: a.east + (b.east - a.east) * f, north: a.north + (b.north - a.north) * f, up: a.up + (b.up - a.up) * f};
  }
  const near = Math.abs(sp[hi].time_s - t) < Math.abs(sp[lo].time_s - t) ? sp[hi] : sp[lo];
  return Math.abs(near.time_s - t) > 5 ? null : near.setpoint.offset_m;
}
function placeCarrot2d(t) {
  if (carrot2d?.map !== map) {
    const style = {color: layerColor('arrow'), weight: 3, opacity: .95, interactive: false};
    carrot2d = {map, arrow: L.polyline([], style), dot: L.circleMarker([0, 0], {...style, color: layerColor('setpoint'), weight: 2, radius: 5, fillOpacity: .5}),
      label: L.tooltip({permanent: true, direction: 'right', offset: [6, 0], className: 'wp carrot-dist', interactive: false})};
    map.on('zoomend', () => { if (carrot2d?.map === map && carrot2d.t != null) placeCarrot2d(carrot2d.t); });
  }
  const {arrow, dot, label} = carrot2d, o = !estimate && marker && map.hasLayer(marker) && $('ghost').checked && setpointOffsetAt(t);
  carrot2d.t = t;
  arrow.remove(); label.remove();
  if (!o) { dot.remove(); return; }
  const from = marker.getLatLng(), to = L.latLng(from.lat + o.north / 111320,
    from.lng + o.east / (111320 * Math.cos(from.lat * Math.PI / 180)));
  dot.setLatLng(to).addTo(map);
  // In pixels: from the aircraft marker's edge to the dot's edge, with a head of two short strokes.
  const a = map.latLngToLayerPoint(from), b = map.latLngToLayerPoint(to), d = b.subtract(a), n = d.distanceTo(L.point(0, 0));
  if (n < 8 + 5 + 14 || carrotMode() === 'off') return;
  const u = d.divideBy(n), start = a.add(u.multiplyBy(9)), tip = b.subtract(u.multiplyBy(6));
  const side = L.point(-u.y, u.x), back = tip.subtract(u.multiplyBy(10));
  const ll = pt => map.layerPointToLatLng(pt);
  arrow.setLatLngs([[ll(start), ll(tip)], [ll(back.add(side.multiplyBy(6))), ll(tip), ll(back.subtract(side.multiplyBy(6)))]]).addTo(map);
  if (carrotMode() === 'dist') label.setLatLng(ll(a.add(b).divideBy(2))).setContent(carrotLabelText(Math.hypot(o.east, o.north), o.up)).addTo(map);
}
