// The agenda on the Statistics and Audit log pages (modules/agenda, page hooks of stats.html and audit.html), for
// administrators: its activity tiles and approvals waiting, the SuperSaaS round under Background work (Statistics),
// and the Location bookings tab of the Audit log (the booking log of locations booked elsewhere; its page and filter
// are kept in the URL).
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const $ = id => document.getElementById(id);
  document.head.insertAdjacentHTML('beforeend', `<style>
  table.loc-log { table-layout:fixed; width:100%; }
  table.loc-log th:nth-child(1) { width:8.5em; } table.loc-log th:nth-child(2) { width:4.5em; }
  table.loc-log th:nth-child(3) { width:7.5em; } table.loc-log th:nth-child(4) { width:32%; }
  table.loc-log td { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .loc-booked { color:var(--ok); } .loc-not_booked, .loc-cancel_failed { color:var(--err); } .loc-requested { color:var(--mute); }
</style>`);

  Modules.on('stats.activity', (a, tile) =>
    tile(a.bookings, 'Agenda bookings', 'Bookings made in the agenda during the last 30 days, planned flights not included')
    + tile(a.planned, 'Planned flights', 'Teams that planned an outdoor flight during the last 30 days'));
  Modules.on('stats.waiting', w => `${w.bookings} booking(s), ${w.plans} flight plan(s)`);
  Modules.on('stats.background_help', () => ' <em>Location bookings</em> books and cancels blocks at locations booked'
    + ' through SuperSaaS, every few minutes; details are in the Audit log (Location bookings). ');
  Modules.on('stats.background', (d, row, ago) => {
    const ss = d.supersaas;
    return ss ? row('Location bookings', ss.error ? 'Failed' : ss.last_round ? 'Working' : 'Starting',
      (ss.error ? ss.error + ' · ' : '') + `last round ${ago(ss.last_round)} · ${ss.requested} to book · ${ss.cancels} to cancel`, !!ss.error) : '';
  });

  const LABEL = {requested: 'Requested', booked: 'Booked', not_booked: 'Not booked', cancelled: 'Cancelled', cancel_failed: 'Cancel failed'};
  let state = (() => { const p = new URLSearchParams(location.search);
    return {page: Math.max(0, (+p.get('locpage') || 1) - 1), action: p.get('locaction') || '', size: window.viewState.rowSize(p.get('locsize'))}; })();
  function save() {
    const p = new URLSearchParams(location.search);
    if (state.page) p.set('locpage', state.page + 1); else p.delete('locpage');
    if (state.action) p.set('locaction', state.action); else p.delete('locaction');
    if (state.size !== window.viewState.ROW_SIZES[0]) p.set('locsize', state.size); else p.delete('locsize');
    history.replaceState(history.state, '', location.pathname + (p.size ? '?' + p : '') + location.hash);
  }
  async function load() {
    const r = await fetch(`/api/admin/location-bookings?offset=${state.page * state.size}&limit=${state.size}&action=${state.action}`);
    if (!r.ok) return;
    const d = await r.json();
    $('locCard').hidden = false;
    $('locAction').value = state.action;
    $('locAction').onchange = () => { state = {...state, page: 0, action: $('locAction').value}; save(); load(); };
    const when = t => { const x = new Date(t); return isNaN(x) ? '' : `${x.getDate()} ${x.toLocaleString('en-GB', {month: 'short'})} ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
    $('locRows').innerHTML = d.entries.map(e => {
      const tip = [e.place, e.actor ? 'by ' + e.actor : 'by the logbook', e.created_at.replace('T', ' ').replace('Z', ' UTC')].filter(Boolean).join(' · ');
      const slot = e.slot ? (e.slot_exists ? `<a href="/agenda?slot=${e.slot}">S${e.slot}</a>` : `<span class="mute" title="The slot is gone">S${e.slot}</span>`) : '';
      const why = [e.reason, e.actor ? 'by ' + e.actor : ''].filter(Boolean).join(' ') || 'automatic';
      return `<tr title="${esc(tip)}"><td>${esc(when(e.created_at))}</td><td>${slot}</td><td class="loc-${e.action}">${LABEL[e.action] || esc(e.action)}</td>`
        + `<td title="${esc(e.blocks)}">${esc(e.blocks)}</td><td class="mute" title="${esc(e.refs)}">${esc(e.refs)}</td><td class="mute" title="${esc(why)}">${esc(why)}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="mute">Nothing.</td></tr>';
    window.viewState.rowsPager($('locPages'), state.page, state.size, d.total, page => { state.page = page; save(); load(); },
      size => { state = {...state, size, page: 0}; save(); load(); });
  }
  Modules.on('audit.tabs', () => ({name: 'locations', label: 'Location bookings', load, html: `
  <section class="card" id="locCard" hidden>
    <div class="section-heading"><h2 class="tab-title">Location bookings</h2><span style="float:left;display:flex;gap:10px;align-items:baseline">
      <select id="locAction" aria-label="What"><option value="">All</option><option value="booked">Booked</option><option value="cancelled">Cancelled</option><option value="failed">Failed</option><option value="requested">Requested</option></select></span>
      <details><summary>Help</summary><p>What the logbook did at locations booked elsewhere, newest first, for administrators: <em>Requested</em> when a plan was approved, its time or blocks changed or someone pressed <em>Try again</em> (and the request mail of a location booked by mail); <em>Booked</em> with the booking numbers there (or the number entered by hand); <em>Not booked</em> with why (the bookers were mailed); <em>Cancelled</em> when a slot moved or was cancelled; <em>Cancel failed</em> after three tries (the administrators were mailed to cancel it there). Hover a row for the location and who caused it; click a slot to open it.</p></details>
    </div>
    <div class="scroll"><table class="loc-log"><thead><tr><th>When</th><th>Slot</th><th>What</th><th>Blocks</th><th>There</th><th>Why</th></tr></thead>
      <tbody id="locRows"></tbody></table></div>
    <div id="locPages"></div>
  </section>`}));
})();
