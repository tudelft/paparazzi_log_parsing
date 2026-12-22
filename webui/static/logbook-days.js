// Group by day.
const km = (a, b) => {
  const r = Math.PI / 180, dLat = (b.takeoff_lat - a.takeoff_lat) * r, dLon = (b.takeoff_lon - a.takeoff_lon) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.takeoff_lat * r) * Math.cos(b.takeoff_lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
};

// Group by day: one row per aircraft, crew, day (in the time zone in use) and takeoff place, like a paper daily log. The PIC must be
// the same; an empty PAC or GCS matches a name, two different names do not. Logged flights share a place at the
// same named location, within 1 km of the day's first takeoff, or when neither has a position (indoor flights
// without GPS). Paper flight records group with each other at the same named location, never with logs; paper
// daily totals already cover a day.
const DAY_GROUP_KM = 1;
// Flights with a set date but no time (date_override only) sort and group by that date, as the server orders them.
const when = f => f.takeoff_utc || (f.date_override ? f.date_override + 'T00:00:00Z' : '');
// The day of a flight in the zone in use; a set date (date_override) is a calendar date and stays as it is.
const whenDay = f => f.takeoff_utc ? fmtDate(f.takeoff_utc) : f.date_override || '';
// Flights without a takeoff time (e.g. Blackbox logs with only a date) share a time: then the log file name in natural
// order (LOG00015 before LOG00018) and the flight number in the log decide, not the order the logs were parsed in.
const byName = (a, b) => (a.log_name || '').localeCompare(b.log_name || '', undefined, {numeric: true, sensitivity: 'base'})
  || (a.idx ?? 0) - (b.idx ?? 0);
const inOrder = (a, b) => when(a).localeCompare(when(b)) || byName(a, b);
const crewName = (f, r) => f[r + '_user'] ? 'u' + f[r + '_user'].id : f[r] ? 'n' + f[r].toLowerCase() : '';
const groupable = f => f.date_ok && (f.manual_id ? f.record_kind !== 'daily' && f.takeoff_place_id != null : true);
const hasPosition = f => f.takeoff_lat != null && f.takeoff_lon != null;
function samePlace(a, b) {
  if (a.takeoff_place_id != null && b.takeoff_place_id != null) return a.takeoff_place_id === b.takeoff_place_id;
  if (a.manual_id) return false;
  if (hasPosition(a) && hasPosition(b)) return km(a, b) <= DAY_GROUP_KM;
  return !hasPosition(a) && !hasPosition(b);  // both without GPS: the same unknown place
}
const crewFits = (g, f) => crewName(f, 'pic') === g.crew.pic
  && ['pac', 'gcs'].every(r => !g.crew[r] || !crewName(f, r) || g.crew[r] === crewName(f, r));
function combine(list) {
  const groups = [], byKey = new Map();  // the groups of each key: only those can take the flight
  for (const f of [...list].sort(inOrder)) {
    const key = [f.manual_id ? 'paper' : 'log', f.drone_id ?? f.aircraft, whenDay(f), !!f.simulation?.detected, !!f.date_estimated].join('|');
    const g = groupable(f) && (byKey.get(key) || []).find(g => groupable(g.flights[0]) && samePlace(g.flights[0], f) && crewFits(g, f));
    if (g) {
      g.flights.push(f);
      for (const r of ['pac', 'gcs']) g.crew[r] ||= crewName(f, r);
    } else {
      const g = {key, flights: [f], crew: Object.fromEntries(['pic', 'pac', 'gcs'].map(r => [r, crewName(f, r)]))};
      groups.push(g);
      byKey.has(key) ? byKey.get(key).push(g) : byKey.set(key, [g]);
    }
  }
  for (const g of groups) {
    const fl = g.flights, last = fl[fl.length - 1];
    g.id = fl[0].record_key;
    g.duration_s = fl.reduce((s, f) => s + (f.duration_s || 0), 0);
    g.distance_m = fl.some(f => f.distance_m != null) ? fl.reduce((s, f) => s + (f.distance_m || 0), 0) : null;
    g.max_from_takeoff_m = fl.reduce((s, f) => Math.max(s, f.max_from_takeoff_m || 0), 0);
    g.landing_utc = last.landing_utc;
    g.landing_lat = last.landing_lat; g.landing_lon = last.landing_lon; g.landing_place = last.landing_place;
    g.landing_place_id = last.landing_place_id; g.landing_place_short = last.landing_place_short;
    const uniq = k => [...new Set(fl.map(f => f[k]).filter(Boolean))];
    g.goals = uniq('goal');
    g.comments = uniq('comment');
  }
  return groups.sort((a, b) => inOrder(b.flights[0], a.flights[0]));
}
// Group by day for logs without flights: one row per aircraft and day in the time zone in use (undated logs stay single), with the
// number of logs and a button that copies their log numbers; opened, it lists the logs.
function combineLogs(list) {
  const groups = [];
  for (const l of [...list].sort((a, b) => (a.start_utc || '').localeCompare(b.start_utc || '') || a.id - b.id)) {
    const day = window.flightFilters.day(l), key = [l.aircraft_names || '', day].join('|');
    const g = day && groups.find(g => g.key === key);
    if (g) g.logs.push(l);
    else groups.push({key: day ? key : null, logs: [l], id: 'nologday:' + l.id});
  }
  return groups;
}
