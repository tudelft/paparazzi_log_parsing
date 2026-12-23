// The breakdown cards.
function group(list, keyFn, nameFn) {
  const map = new Map();
  for (const f of list) {
    for (const k of [].concat(keyFn(f))) {
      if (k == null) continue;
      let b = map.get(k.key);
      if (!b) map.set(k.key, b = {key: k.key, html: nameFn(f, k), name: k.name, flights: 0, seconds: 0, metres: null, last: ''});
      b.flights += f.flight_count || 1;
      b.seconds += f.duration_s || 0;
      if (f.distance_m != null) b.metres = (b.metres || 0) + f.distance_m;
      if ((f.takeoff_utc || '') > b.last) b.last = f.takeoff_utc || '';
    }
  }
  return [...map.values()].sort((a, b) => b.seconds - a.seconds || b.flights - a.flights || a.name.localeCompare(b.name));
}

const byAircraft = list => group(list, f => ({key: f.drone_id != null ? 'd' + f.drone_id : 'n' + (f.aircraft || '').toLowerCase(), name: f.aircraft || 'Unknown'}), aircraftLink);
const byProject = list => group(list, f => ({key: 'p' + (f.project_id ?? 'none'), name: f.project_name || 'No project'}), projectLink);
const byPlace = list => group(list, f => ({key: f.takeoff_place_id != null ? 'l' + f.takeoff_place_id : 'none', name: f.takeoff_place || 'Unnamed location'}),
  f => f.takeoff_place_id != null ? link('locations', f.takeoff_place_id, f.takeoff_place) : '<span class="mute">Unnamed location</span>');
const personKey = (f, role) => {
  const u = f[role + '_user'];
  if (u) return {key: 'u' + u.id, name: u.display_name};
  const raw = (f[role] || '').trim();
  return raw ? {key: 'n' + raw.toLowerCase(), name: raw} : null;
};
const byPerson = (list, role, except) => group(list,
  f => { const k = personKey(f, role); return k && k.key !== except ? k : null; },
  f => personLink(f, role));

const expandedBreakdowns = new Set();
function toggleBreakdown(button, title, count) {
  const expanded = !expandedBreakdowns.has(title);
  if (expanded) expandedBreakdowns.add(title);
  else expandedBreakdowns.delete(title);
  button.closest('.breakdown').querySelectorAll('tr.extra-row').forEach(row => { row.hidden = !expanded; });
  button.setAttribute('aria-expanded', String(expanded));
  button.textContent = expanded ? 'Show fewer' : `Show all ${count}`;
  window.viewState.save();
}

function table(title, hint, rows, nameCol) {
  const expanded = expandedBreakdowns.has(title);
  return `<section class="card breakdown"><h2>${esc(title)} <span class="detail-count">· ${rows.length}</span></h2>${hint ? `<details class="help-text"><summary>Help</summary><p>${esc(hint)}</p></details>` : ''}
    <table><thead><tr><th>${esc(nameCol)}</th><th class="num">Flights</th><th class="num">Hours</th></tr></thead><tbody>
    ${rows.length ? rows.map((r, i) => `<tr${i >= 5 ? ` class="extra-row"${expanded ? '' : ' hidden'}` : ''}><td>${r.html}</td><td class="num">${r.flights}</td><td class="num">${fmtHours(r.seconds)}</td></tr>`).join('')
      : '<tr><td colspan="3" class="mute">No flights.</td></tr>'}
    </tbody></table>${rows.length > 5 ? `<button type="button" class="show-all" aria-expanded="${expanded}" onclick="toggleBreakdown(this, '${esc(title)}', ${rows.length})">${expanded ? 'Show fewer' : `Show all ${rows.length}`}</button>` : ''}</section>`;
}
function renderBreakdowns(list) {
  const parts = [];
  if (KIND !== 'aircraft') parts.push(table('Aircraft', '', byAircraft(list), 'Aircraft'));
  if (KIND !== 'projects') parts.push(table('Projects', '', byProject(list), 'Project'));
  if (KIND !== 'locations') parts.push(table('Locations', 'By takeoff location.', byPlace(list), 'Location'));
  if (KIND !== 'people') {
    parts.push(table('PIC', 'Pilot in command.', byPerson(list, 'pic'), 'PIC'));
    parts.push(table('PAC', 'Payload / co-pilot.', byPerson(list, 'pac'), 'PAC'));
  }
  $('breakdowns').innerHTML = parts.join('');
}
