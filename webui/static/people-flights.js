// The flights of the people as PIC, within the shared flight filters: the Flights, Hours and Last flight columns.
// From people-state.js: PeopleState, $. From people-table.js: PeopleTable. From people-supervision.js:
// PeopleSupervision. From the theme: Times, flightFilters.
window.PeopleFlights = (() => {
  const pic = {
    flights: null,  // GET /api/people-pic-flights; null: not loaded
    error: '',
  };
  let cache = null;  // the totals, with the flights and the filters they are of

  async function load() {
    try {
      const response = await fetch('/api/people-pic-flights');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      pic.flights = data.flights;
      pic.error = '';
    } catch (error) {
      pic.flights = null;
      pic.error = `Could not load PIC totals: ${error.message}`;
    }
    render();
  }

  function render() {
    PeopleTable.render();
    if (!$('supervisionSection').hidden) PeopleSupervision.render();
  }

  // {count, seconds, last (day)} per person id
  function addUp() {
    const totals = new Map();
    for (const flight of pic.flights || []) {
      if (!window.flightFilters.includes(flight)) continue;
      const total = totals.get(flight.user_id) || {count: 0, seconds: 0, last: ''};
      total.count += flight.flight_count || 1;
      total.seconds += flight.duration_s || 0;
      const day = window.flightFilters.day(flight);
      if (day > total.last) total.last = day;
      totals.set(flight.user_id, total);
    }
    return totals;
  }

  // Kept while the flights, the flight filters and today stay the same (the search redraws per keystroke)
  function totals() {
    const key = JSON.stringify(window.flightFilters.state) + Times.today();
    if (cache?.flights !== pic.flights || cache.key !== key) cache = {flights: pic.flights, key, totals: addUp()};
    return cache.totals;
  }

  window.addEventListener('flightfilterschange', render);

  return Object.assign(pic, {load, totals});
})();
