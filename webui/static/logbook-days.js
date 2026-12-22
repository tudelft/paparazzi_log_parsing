// Group by day: one row per aircraft, crew, day (in the time zone in use) and takeoff place, like a paper daily log.
// The PIC must be the same; an empty PAC or GCS matches a name, two different names do not. Logged flights share a
// place at the same named location, within 1 km of the day's first takeoff, or when none has a position (indoors
// without GPS). Paper flight records group with each other at the same named location, never with logs; a paper daily
// total already covers a day.
// From logbook-format.js: LogbookFormat. From the theme: flightFilters.
window.LogbookDays = (() => {
  const SAME_PLACE_KM = 1;
  const EARTH_DIAMETER_KM = 12742;

  // ---- Order

  // A flight with a set date but no time sorts by that date, as the server orders them
  const timeOf = flight => flight.takeoff_utc || (flight.date_override ? flight.date_override + 'T00:00:00Z' : '');

  // The day in the zone in use; a set date is a calendar date and stays as it is
  const dayOf = flight => flight.takeoff_utc ? LogbookFormat.date(flight.takeoff_utc) : flight.date_override || '';

  // Flights without a takeoff time (Blackbox logs with only a date) share a time: then the name of the log decides in
  // natural order (LOG00015 before LOG00018) and the number in the log, not the order in which the logs were parsed
  function byName(a, b) {
    const options = {numeric: true, sensitivity: 'base'};
    return (a.log_name || '').localeCompare(b.log_name || '', undefined, options) || (a.idx ?? 0) - (b.idx ?? 0);
  }

  const inOrder = (a, b) => timeOf(a).localeCompare(timeOf(b)) || byName(a, b);

  // ---- Which flights belong together

  const hasPosition = flight => flight.takeoff_lat != null && flight.takeoff_lon != null;

  function distanceKm(a, b) {
    const radians = degrees => degrees * Math.PI / 180;
    const halfLat = radians(b.takeoff_lat - a.takeoff_lat) / 2;
    const halfLon = radians(b.takeoff_lon - a.takeoff_lon) / 2;
    const haversine = Math.sin(halfLat) ** 2
      + Math.cos(radians(a.takeoff_lat)) * Math.cos(radians(b.takeoff_lat)) * Math.sin(halfLon) ** 2;
    return EARTH_DIAMETER_KM * Math.asin(Math.sqrt(haversine));
  }

  function isSamePlace(a, b) {
    if (a.takeoff_place_id != null && b.takeoff_place_id != null) return a.takeoff_place_id === b.takeoff_place_id;
    if (a.manual_id) return false;
    if (hasPosition(a) && hasPosition(b)) return distanceKm(a, b) <= SAME_PLACE_KM;
    return !hasPosition(a) && !hasPosition(b);  // both without GPS: the same unknown place
  }

  // role: pic, pac or gcs
  function crewKey(flight, role) {
    if (flight[role + '_user']) return 'user ' + flight[role + '_user'].id;
    return flight[role] ? 'name ' + flight[role].toLowerCase() : '';
  }

  function isSameCrew(day, flight) {
    const fits = role => {
      const key = crewKey(flight, role);
      return !day.crew[role] || !key || day.crew[role] === key;
    };
    return crewKey(flight, 'pic') === day.crew.pic && fits('pac') && fits('gcs');
  }

  function canShareDay(flight) {
    if (!flight.date_ok) return false;
    return !flight.manual_id || (flight.record_kind !== 'daily' && flight.takeoff_place_id != null);
  }

  // Only flights with the same key can share a day row
  const dayKey = flight => [
    flight.manual_id ? 'paper' : 'log',
    flight.drone_id ?? flight.aircraft,
    dayOf(flight),
    !!flight.simulation?.detected,
    !!flight.date_estimated,
  ].join('|');

  function newDay(flight) {
    const crew = {pic: crewKey(flight, 'pic'), pac: crewKey(flight, 'pac'), gcs: crewKey(flight, 'gcs')};
    return {flights: [flight], crew};
  }

  function addToDay(day, flight) {
    day.flights.push(flight);
    for (const role of ['pac', 'gcs']) day.crew[role] ||= crewKey(flight, role);
  }

  // ---- The totals of a day

  function addTotals(day) {
    const {flights} = day;
    const last = flights[flights.length - 1];
    const sum = field => flights.reduce((total, flight) => total + (flight[field] || 0), 0);
    const texts = field => [...new Set(flights.map(flight => flight[field]).filter(Boolean))];
    Object.assign(day, {
      id: flights[0].record_key,
      duration_s: sum('duration_s'),
      distance_m: flights.some(flight => flight.distance_m != null) ? sum('distance_m') : null,
      landing_utc: last.landing_utc,
      landing_lat: last.landing_lat,
      landing_lon: last.landing_lon,
      landing_place: last.landing_place,
      landing_place_id: last.landing_place_id,
      landing_place_short: last.landing_place_short,
      goals: texts('goal'),
      comments: texts('comment'),
    });
  }

  // The day rows of the flights, newest first; also a flight on its own is a "day" with one flight
  function group(flights) {
    const days = [];
    const daysByKey = new Map();
    for (const flight of [...flights].sort(inOrder)) {
      const key = dayKey(flight);
      if (!daysByKey.has(key)) daysByKey.set(key, []);
      const candidates = canShareDay(flight) ? daysByKey.get(key) : [];
      const day = candidates.find(({flights: [first], crew}) =>
        canShareDay(first) && isSamePlace(first, flight) && isSameCrew({crew}, flight));
      if (day) {
        addToDay(day, flight);
        continue;
      }
      const added = newDay(flight);
      days.push(added);
      daysByKey.get(key).push(added);
    }
    days.forEach(addTotals);
    return days.sort((a, b) => inOrder(b.flights[0], a.flights[0]));
  }

  // The same for logs without flights: one row per aircraft and day. Logs without a date stay on their own.
  function groupLogs(logs) {
    const days = [];
    const byStart = (a, b) => (a.start_utc || '').localeCompare(b.start_utc || '') || a.id - b.id;
    for (const log of [...logs].sort(byStart)) {
      const date = window.flightFilters.day(log);
      const key = date ? `${log.aircraft_names || ''}|${date}` : null;
      const day = key && days.find(other => other.key === key);
      if (day) day.logs.push(log);
      else days.push({key, logs: [log], id: 'nologday:' + log.id});
    }
    return days;
  }

  return {byName, dayOf, group, groupLogs};
})();
