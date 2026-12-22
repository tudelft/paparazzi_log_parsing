// The rows of flights and days.
function flightRows(f, cls = '') {
  const ids = crewIds(f);
  return `<tr class="flight ${cls}${open_.has(f.record_key) ? ' open' : ''}${ticked(ids) ? ' ticked' : ''}" data-id="${f.record_key}">${cells(f, {landing_utc: f.landing_utc, count: cls ? '' : (f.flight_count || 1), sources: srcLabel([f]), duration_s: f.duration_s, distance_m: f.distance_m, max_from_takeoff_m: f.max_from_takeoff_m, goal: f.goal, comment: f.comment, project: projectCell(f), tags: tagChips(f.tags, f.tags_hidden), preflight: preflightCell([f]), ids, canEdit: selectable(f)}, f)}</tr>`
    + (open_.has(f.record_key) ? `<tr><td colspan="${COLUMN_COUNT}" class="detail">${detail(f)}</td></tr>` : '');
}
function groupRows(g) {
  if (g.flights.length === 1) return flightRows(g.flights[0]);
  const isOpen = openGroups.has(g.id);
  const first = {...g.flights[0]};
  for (const r of ['pac', 'gcs']) if (!first[r] && !first[r + '_user']) {
    const named = g.flights.find(f => f[r] || f[r + '_user']);
    if (named) Object.assign(first, {[r]: named[r], [r + '_user']: named[r + '_user']});
  }
  const times = g.flights.map(f => `${fmtHm(f.takeoff_utc)}–${fmtHm(f.landing_utc) || '?'}`).join(', ');
  const ids = [...new Set(g.flights.flatMap(crewIds))];
  const flightIds = g.flights.map(f => f.flight_id).filter(id => id != null);
  return `<tr class="group${ticked(ids) ? ' ticked' : ''}" data-gid="${g.id}">${cells(first, {group: true, flights: g.flights, open: isOpen, flightIds, times: 'Flights: ' + times, landing_utc: g.landing_utc, count: g.flights.length, sources: srcLabel(g.flights), duration_s: g.duration_s, distance_m: g.distance_m, max_from_takeoff_m: g.max_from_takeoff_m, goal: g.goals.join(', '), comment: g.comments.join(' · '), project: groupProject(g, first),
    tags: tagChips([...new Set(g.flights.flatMap(f => f.tags || []))], g.flights.flatMap(f => f.tags_hidden || [])), preflight: preflightCell(g.flights), ids, canEdit: g.flights.some(selectable)}, g)}</tr>`
    + (isOpen ? g.flights.map(f => flightRows(f, 'sub')).join('') : '');
}
