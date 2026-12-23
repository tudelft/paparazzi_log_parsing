// The totals of the Overview.
function renderTotals(list) {
  const sum = k => list.reduce((s, f) => s + (f[k] || 0), 0);
  const seconds = sum('duration_s');
  const count = list.reduce((s, f) => s + (f.flight_count || 1), 0);
  const days = new Set(list.map(f => fmtDate(f.takeoff_utc)).filter(Boolean)).size;
  const dates = list.map(f => f.takeoff_utc).filter(Boolean).sort();
  const logs = shownLogs(list);
  const tiles = [
    [count, 'Flights'],
    [fmtHours(seconds), 'Flight time'],
    [count ? fmtDur(seconds / count) : '—', 'Average flight'],
    [list.some(f => f.distance_m != null) ? fmtDist(sum('distance_m')) : '—', 'Recorded distance flown'],
    [days, 'Flying days'],
    [fmtDate(dates[0]) || '—', 'First flight'],
    [fmtDate(dates[dates.length - 1]) || '—', 'Last flight'],
  ];
  if (KIND !== 'aircraft') tiles.push([new Set(list.map(f => f.drone_id ?? f.aircraft)).size, 'Aircraft']);
  if (KIND !== 'projects') tiles.push([new Set(list.map(f => f.project_id)).size, 'Projects']);
  if (KIND !== 'locations') tiles.push([new Set(list.map(f => f.takeoff_place_id ?? null).filter(x => x != null)).size, 'Named locations']);
  tiles.push([logs.length, 'Log files']);
  tiles.push([fmtSize(logs.reduce((s, l) => s + (l.size_bytes || 0), 0)) || '0 kB', 'Log data']);
  $('totals').innerHTML = tiles.map(([v, l]) => `<div><strong>${esc(v)}</strong><span>${esc(l)}</span></div>`).join('');
  $('roleSummary').hidden = KIND !== 'people';
  $('roleSummary').innerHTML = KIND === 'people' ? ROLES.map(([role, label]) => {
    const mine = list.filter(f => f[role + '_user']?.id === ITEM_ID);
    const flights = mine.reduce((s, f) => s + (f.flight_count || 1), 0);
    const seconds = mine.reduce((s, f) => s + (f.duration_s || 0), 0);
    return `<span><strong>${esc(label)}</strong> · ${flights} flight${flights === 1 ? '' : 's'} · ${fmtHours(seconds)}</span>`;
  }).join('') : '';
}
