// The agenda on the flight page (modules/agenda, page hooks of flight.html): the outdoor operation this flight
// belongs to (D.operation: its slot and team, with the planned height and 1:1 buffer, or that a flight at a bookable
// location was not planned), and its location boundary, flight area and ground risk buffer under the path.
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

  // Rows of the Operation box: kv(label, html) is the page's row helper.
  Modules.on('flight.operation', (D, kv) => {
    const o = D.operation;
    if (!o) return '';
    if (o.missing) return kv('Flight plan', `<span style="color:var(--warn);font-weight:600">Not planned</span> <span class="mute">no outdoor operation booked at ${esc(o.missing)} for this time</span>`)
      + (o.supersaas ? kv('Booked', `<span title="Booking${o.supersaas.ids.length > 1 ? 's' : ''} ${esc(o.supersaas.ids.join(', '))} of the lab's SuperSaaS login">${esc(o.supersaas.provider || 'SuperSaaS')}: ${esc(o.supersaas.field)}, ${esc(o.supersaas.start.slice(11))}–${esc(o.supersaas.end.slice(11))}</span>`) : '');
    const when = `${o.start.slice(0, 10)} ${o.start.slice(11)}–${o.end.slice(0, 10) === o.start.slice(0, 10) ? o.end.slice(11) : o.end.replace('T', ' ')}`;
    const buffer = o.buffer_m ? ` · height ${o.height_m} m, buffer ${Math.round(o.buffer_m)} m (1:1) ${o.buffer_inside ? '<span style="color:var(--ok)">✓ inside</span>' : o.buffer_inside === false ? '<span style="color:var(--err);font-weight:600">! crossed the boundary</span>' : ''}` : '';
    return kv('Flight plan', `<a href="/agenda?item=${o.thing_id}&amp;week=${esc(o.start.slice(0, 10))}&amp;slot=${o.booking_id}">${esc(o.place)}, ${esc(when)} local</a> · team ${esc(o.pic)}${buffer}`
      + ` <span class="mute">${o.automatic ? '(matched)' : '(linked by hand)'}</span>`);
  });

  // The boundary, flight area and buffer (the booked team's, else the location's default) in their own pane below the
  // path; the buffer needs turf, loaded on first use. current() is the page's map now (it may be redrawn meanwhile).
  // Returns the boundary's bounds (to zoom to when there is no path), or null.
  let turfLoad = null;
  Modules.on('flight.map', (m, D, current) => {
    const o = D.operation && D.operation.map;
    if (!o || !o.boundary) return null;
    m.createPane('operationArea').style.zIndex = 350;  // below the path (overlay pane, 400)
    const pane = 'operationArea', b = o.boundary;
    const boundary = b.type === 'circle' ? L.circle(b.center, {radius: b.radius_m, pane}) : L.polygon(b.points, {pane});
    boundary.setStyle({color: '#57606a', weight: 2, fill: false, dashArray: '2 4', interactive: false}).addTo(m);
    const bounds = boundary.getBounds();
    if (!o.area) return bounds;
    L.polygon(o.area, {pane, color: '#1a7f37', weight: 2, fillOpacity: .2, interactive: false})
      .bindTooltip('Flight area').addTo(m);
    if (!o.buffer_m) return bounds;
    turfLoad = turfLoad || new Promise((ok, fail) => { const s = document.createElement('script');
      s.src = 'https://unpkg.com/@turf/turf@6.5.0/turf.min.js'; s.onload = ok; s.onerror = fail; document.head.append(s); });
    turfLoad.then(() => {
      if (m !== current()) return;  // the map was redrawn meanwhile
      const ring = [...o.area.map(([lat, lon]) => [lon, lat]), [o.area[0][1], o.area[0][0]]];
      const buffer = turf.buffer(turf.polygon([ring]), o.buffer_m, {units: 'meters', steps: 16});
      L.polygon(buffer.geometry.coordinates[0].map(([lon, lat]) => [lat, lon]), {pane, color: '#cf222e',
        weight: o.inside === false ? 4 : 2, fillOpacity: o.inside === false ? .18 : .06, dashArray: '6 4', interactive: false})
        .addTo(m);
    }).catch(() => {});
    return bounds;
  });
})();
