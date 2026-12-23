function paintRecent() {
  $('recentCard').hidden = !data.recent.length;
  $('recent').innerHTML = `<table class="flights">
    <thead><tr><th>Date</th><th>Aircraft</th><th>Goal</th><th class="opt">PIC</th><th>Time</th></tr></thead><tbody>${data.recent.map(r => {
      // telemetry: a UTC time shown in the zone in use; paper records: the date and the time as written
      const t = !r.paper && Times.parse(r.takeoff_utc);
      const clock = t ? Times.time(t) : (r.takeoff_utc || '').slice(11, 16);
      const day = t ? Times.date(t) : r.day;
      const date = `${+day.slice(8)} ${MONTHS[+day.slice(5, 7) - 1]}`;
      const when = (date + ' ' + clock).trim();
      const detail = [r.place, r.project, r.paper ? 'paper record' + (r.flight_count > 1 ? `, ${r.flight_count} flights` : '') : ''].filter(Boolean).join(' · ');
      return `<tr><td title="${esc(detail)}">${esc(when)}</td><td title="${esc(r.aircraft)}"><a href="${esc(r.url)}">${esc(r.aircraft || 'Flight')}</a></td>
        <td title="${esc(r.goal)}">${esc(r.goal || '')}</td><td class="opt" title="${esc(r.pic)}">${esc(r.pic || '')}</td><td>${r.duration_s ? mmss(r.duration_s) : ''}</td></tr>`;
    }).join('')}</tbody></table>`;
  // Date and Aircraft kept readable, Aircraft and Goal share the room left (fitColumns, theme.js)
  window.fitColumns($('recent').querySelector('table'), {grow: {1: 1, 2: 1}, primary: [0, 1]});
}
