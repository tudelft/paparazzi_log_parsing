// The agenda on the Statistics and Audit log pages (modules/agenda, page hooks of stats.html and audit.html), for
// administrators: its activity tiles and approvals waiting (Statistics), and the Location bookings tab of the Audit log
// (the booking log of locations booked elsewhere; its page and filter are kept in the URL).
(() => {
  const $ = id => document.getElementById(id);

  document.head.insertAdjacentHTML('beforeend', `<style>
  table.loc-log { table-layout:fixed; width:100%; }
  table.loc-log th:nth-child(1) { width:8.5em; } table.loc-log th:nth-child(2) { width:4.5em; }
  table.loc-log th:nth-child(3) { width:7.5em; } table.loc-log th:nth-child(4) { width:32%; }
  table.loc-log td { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .loc-booked { color:var(--ok); } .loc-not_booked, .loc-cancel_failed { color:var(--err); }
  .loc-requested { color:var(--mute); }
</style>`);

  // ---- Statistics

  Modules.on('stats.activity', (activity, tile) => {
    const bookings = 'Bookings made in the agenda during the last 30 days, planned flights not included';
    const planned = 'Teams that planned an outdoor flight during the last 30 days';
    return tile(activity.bookings, 'Agenda bookings', bookings) + tile(activity.planned, 'Planned flights', planned);
  });

  Modules.on('stats.waiting', waiting => `${waiting.bookings} booking(s), ${waiting.plans} flight plan(s)`);

  // ---- Audit log: what the tab shows, and its place in the URL

  const ACTION_LABELS = {
    requested: 'Requested',
    booked: 'Booked',
    not_booked: 'Not booked',
    cancelled: 'Cancelled',
    cancel_failed: 'Cancel failed',
  };
  const shown = readUrl();  // {page (from 0), action ('': all), size (rows per page)}

  function readUrl() {
    const params = new URLSearchParams(location.search);
    return {
      page: Math.max(0, (Number(params.get('locpage')) || 1) - 1),
      action: params.get('locaction') || '',
      size: window.viewState.rowSize(params.get('locsize')),
    };
  }

  function saveUrl() {
    const params = new URLSearchParams(location.search);
    const set = (name, value) => value ? params.set(name, value) : params.delete(name);
    set('locpage', shown.page ? shown.page + 1 : '');
    set('locaction', shown.action);
    set('locsize', shown.size === window.viewState.ROW_SIZES[0] ? '' : shown.size);
    const query = params.size ? '?' + params : '';
    history.replaceState(history.state, '', location.pathname + query + location.hash);
  }

  function show(change) {
    Object.assign(shown, change);
    saveUrl();
    load();
  }

  // ---- Audit log: the rows

  // "7 Jan 10:00", in the browser's time zone
  function shortTime(text) {
    const date = new Date(text);
    if (isNaN(date)) return '';
    const twoDigits = number => String(number).padStart(2, '0');
    const month = date.toLocaleString('en-GB', {month: 'short'});
    return `${date.getDate()} ${month} ${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
  }

  function slotHtml(entry) {
    if (!entry.slot) return '';
    if (!entry.slot_exists) return `<span class="mute" title="The slot is gone">S${entry.slot}</span>`;
    return `<a href="/agenda?slot=${entry.slot}">S${entry.slot}</a>`;
  }

  function rowHtml(entry) {
    const by = entry.actor ? 'by ' + entry.actor : '';
    const time = entry.created_at.replace('T', ' ').replace('Z', ' UTC');
    const title = [entry.place, by || 'by the logbook', time].filter(Boolean).join(' · ');
    const why = [entry.reason, by].filter(Boolean).join(' ') || 'automatic';
    return `<tr title="${esc(title)}">
      <td>${esc(shortTime(entry.created_at))}</td>
      <td>${slotHtml(entry)}</td>
      <td class="loc-${entry.action}">${ACTION_LABELS[entry.action] || esc(entry.action)}</td>
      <td title="${esc(entry.blocks)}">${esc(entry.blocks)}</td>
      <td class="mute" title="${esc(entry.refs)}">${esc(entry.refs)}</td>
      <td class="mute" title="${esc(why)}">${esc(why)}</td>
    </tr>`;
  }

  async function load() {
    const {page, size, action} = shown;
    const url = `/api/admin/location-bookings?offset=${page * size}&limit=${size}&action=${action}`;
    const response = await fetch(url);
    if (!response.ok) return;
    const {entries, total} = await response.json();
    $('locCard').hidden = false;
    $('locAction').value = shown.action;
    $('locAction').onchange = () => show({page: 0, action: $('locAction').value});
    $('locRows').innerHTML = entries.map(rowHtml).join('')
      || '<tr><td colspan="6" class="mute">Nothing.</td></tr>';
    window.viewState.rowsPager($('locPages'), shown.page, shown.size, total,
      newPage => show({page: newPage}), newSize => show({size: newSize, page: 0}));
  }

  const HELP_HTML = `What the logbook did at locations booked elsewhere, newest first, for administrators:
    <em>Requested</em> when a plan was approved, its time or blocks changed or someone pressed <em>Try again</em> (and
    the request mail of a location booked by mail); <em>Booked</em> with the booking numbers there (or the number
    entered by hand); <em>Not booked</em> with why (the bookers were mailed); <em>Cancelled</em> when a slot moved or
    was cancelled; <em>Cancel failed</em> after three tries (the administrators were mailed to cancel it there). Hover a
    row for the location and who caused it; click a slot to open it.`;

  const TAB_HTML = `
  <section class="card" id="locCard" hidden>
    <div class="section-heading">
      <h2 class="tab-title">Location bookings</h2>
      <span style="float:left;display:flex;gap:10px;align-items:baseline">
        <select id="locAction" aria-label="What">
          <option value="">All</option>
          <option value="booked">Booked</option>
          <option value="cancelled">Cancelled</option>
          <option value="failed">Failed</option>
          <option value="requested">Requested</option>
        </select></span>
      <details><summary>Help</summary><p>${HELP_HTML}</p></details>
    </div>
    <div class="scroll"><table class="loc-log">
      <thead><tr><th>When</th><th>Slot</th><th>What</th><th>Blocks</th><th>There</th><th>Why</th></tr></thead>
      <tbody id="locRows"></tbody>
    </table></div>
    <div id="locPages"></div>
  </section>`;

  Modules.on('audit.tabs', () => ({name: 'locations', label: 'Location bookings', load, html: TAB_HTML}));
})();
