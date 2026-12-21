// SuperSaaS on the flight page (what was booked there during a flight that was not planned: D.operation.supersaas) and
// under Background work of Statistics (its worker, d.supersaas). Page hooks of flight.html and stats.html.
(function () {
  Modules.on('flight.operation', (D, kv) => {
    const o = D.operation;
    if (!o || !o.supersaas) return '';
    return kv('Booked', `<span title="Booking${o.supersaas.ids.length > 1 ? 's' : ''} ${esc(o.supersaas.ids.join(', '))} of the lab's SuperSaaS login">${esc(o.supersaas.provider || 'SuperSaaS')}: ${esc(o.supersaas.field)}, ${esc(o.supersaas.start.slice(11))}–${esc(o.supersaas.end.slice(11))}</span>`);
  });
  Modules.on('stats.background_help', () => ' <em>Location bookings</em> books and cancels blocks at locations booked'
    + ' through SuperSaaS, every few minutes; details are in the Audit log (Location bookings). ');
  Modules.on('stats.background', (d, row, ago) => {
    const ss = d.supersaas;
    return ss ? row('Location bookings', ss.error ? 'Failed' : ss.last_round ? 'Working' : 'Starting',
      (ss.error ? ss.error + ' · ' : '') + `last round ${ago(ss.last_round)} · ${ss.requested} to book · ${ss.cancels} to cancel`, !!ss.error) : '';
  });
})();
