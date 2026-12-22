let picFlights = null, picError = '';
async function loadPicFlights() {
  try {
    const r = await fetch('/api/people-pic-flights');
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    picFlights = d.flights;
    picError = '';
  } catch (error) {
    picFlights = null;
    picError = `Could not load PIC totals: ${error.message}`;
  }
  renderFlightViews();
}
function renderFlightViews() {
  renderDirectory();
  if (!$('supervisionSection').hidden) renderSupervision();
}
// PIC totals per person within the shared flight filters: count, seconds and the last day.
// Kept while the PIC flights, the flight filters and today stay the same (the search redraws per keystroke).
let picTotalsCache = null;
function picTotals() {
  const key = JSON.stringify(window.flightFilters.state) + Times.today();
  if (picTotalsCache?.flights === picFlights && picTotalsCache.key === key) return picTotalsCache.totals;
  const totals = new Map();
  for (const f of picFlights || []) {
    if (!window.flightFilters.includes(f)) continue;
    const t = totals.get(f.user_id) || {count: 0, seconds: 0, last: ''};
    t.count += f.flight_count || 1;
    t.seconds += f.duration_s || 0;
    const day = window.flightFilters.day(f);
    if (day > t.last) t.last = day;
    totals.set(f.user_id, t);
  }
  picTotalsCache = {flights: picFlights, key, totals};
  return totals;
}
