// The Flight time chart.
const pad2 = n => String(n).padStart(2, '0');
const isoDay = d => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
// The day (in the zone in use) of t, as midnight UTC so the bucket arithmetic below stays in UTC.
const dayOf = t => new Date(Times.date(t) + 'T00:00:00Z');

// Start of the bucket (day, Monday of the week, first of the month or year) that contains day d.
function bucketStart(d, step) {
  if (step === 'day') return d;
  if (step === 'week') return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 864e5);
  if (step === 'month') return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  return new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
}
function nextBucket(d, step) {
  if (step === 'day') return new Date(d.getTime() + 864e5);
  if (step === 'week') return new Date(d.getTime() + 7 * 864e5);
  if (step === 'month') return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  return new Date(Date.UTC(d.getUTCFullYear() + 1, 0, 1));
}
// The year is only shown on the first label and when it changes.
function bucketLabel(d, step, prev) {
  const y = d.getUTCFullYear();
  if (step === 'year') return String(y);
  const full = step === 'month' ? isoDay(d).slice(0, 7) : isoDay(d);
  return prev && prev.getUTCFullYear() === y ? full.slice(5) : full;
}

function renderChart(list) {
  const step = $('step').value;
  const today = dayOf(Times.today());
  const dated = list.map(f => ({...f, day: window.flightFilters.day(f)})).filter(f => f.day);
  const days = dated.map(f => f.day).sort();
  const bounds = window.flightFilters.bounds();
  const start = bounds.from ? dayOf(bounds.from) : days.length ? dayOf(days[0]) : today;
  const end = bounds.to ? dayOf(bounds.to)
    : days.length && days[days.length - 1] > isoDay(today) ? dayOf(days[days.length - 1]) : today;
  const buckets = [];
  for (let d = bucketStart(start, step); d <= end; d = nextBucket(d, step))
    buckets.push({key: isoDay(d), date: d, seconds: 0, flights: 0});
  const index = new Map(buckets.map((b, i) => [b.key, i]));
  const startDay = isoDay(start);
  let seconds = 0, flights = 0;
  for (const f of dated) {
    const day = f.day;
    if (day < startDay) continue;
    const i = index.get(isoDay(bucketStart(dayOf(day), step)));
    if (i == null) continue;
    buckets[i].seconds += f.duration_s || 0;
    buckets[i].flights += f.flight_count || 1;
    seconds += f.duration_s || 0;
    flights += f.flight_count || 1;
  }
  const max = Math.max(0, ...buckets.map(b => b.seconds));
  const dense = buckets.length > 60;
  $('months').className = 'months' + (dense ? ' dense' : '');
  $('monthAxis').className = 'monthAxis' + (dense ? ' dense' : '');
  $('chart').style.minWidth = `${buckets.length * (dense ? 3 : 17)}px`;
  const name = b => step === 'day' ? b.key : step === 'week' ? `Week of ${b.key}` : step === 'month' ? b.key.slice(0, 7) : b.key.slice(0, 4);
  $('months').innerHTML = buckets.map(b =>
    `<div class="m${b.seconds ? '' : ' empty'}" title="${name(b)}: ${fmtHours(b.seconds)}, ${b.flights} flight${b.flights === 1 ? '' : 's'}"><i style="height:${max ? Math.max(1, 100 * b.seconds / max) : 0}%"></i></div>`).join('');
  const every = Math.max(1, Math.ceil(buckets.length / 12));
  $('monthAxis').innerHTML = buckets.map((b, i) =>
    `<span>${i % every === 0 ? bucketLabel(b.date, step, i ? buckets[i - every].date : null) : ''}</span>`).join('');
  const undated = list.length - dated.length;
  $('rangeSum').textContent = `${fmtHours(seconds)} in ${flights} flight${flights === 1 ? '' : 's'} in this period`
    + (undated ? ` (${undated} without a valid date not shown)` : '');
}
