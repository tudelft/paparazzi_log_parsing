// The Flight time chart on the Overview: a bar per day, week, month or year.
// From detail-state.js: DetailState, $. From detail-format.js: DetailFormat. From the theme: flightFilters, Times.
//
// A day is the text YYYY-MM-DD in the time zone in use; as a Date it is midnight UTC of that day, so the arithmetic
// stays in UTC.
window.DetailChart = (() => {
  const {counted, hours} = DetailFormat;
  const DAY_MS = 24 * 3600 * 1000;
  const DENSE_FROM = 60;  // with more bars they are drawn narrower
  const MAX_LABELS = 12;
  const LABEL_PX = 72;  // the room for a label with its year
  const MAX_BAR_PX = 64;  // max-width of a bar in detail.html

  const twoDigits = number => String(number).padStart(2, '0');
  const dayText = date =>
    `${date.getUTCFullYear()}-${twoDigits(date.getUTCMonth() + 1)}-${twoDigits(date.getUTCDate())}`;
  const dateOf = day => new Date(`${Times.date(day)}T00:00:00Z`);
  const utcDate = (year, month, day) => new Date(Date.UTC(year, month, day));

  // Per step: start(date) of the bar that has the date, next(start) of the one after it, name(start) in the tooltip
  const STEPS = {
    day: {
      start: date => date,
      next: date => new Date(date.getTime() + DAY_MS),
      name: dayText,
    },
    week: {  // from Monday
      start: date => new Date(date.getTime() - (date.getUTCDay() + 6) % 7 * DAY_MS),
      next: date => new Date(date.getTime() + 7 * DAY_MS),
      name: date => `Week of ${dayText(date)}`,
    },
    month: {
      start: date => utcDate(date.getUTCFullYear(), date.getUTCMonth(), 1),
      next: date => utcDate(date.getUTCFullYear(), date.getUTCMonth() + 1, 1),
      name: date => dayText(date).slice(0, 7),
    },
    year: {
      start: date => utcDate(date.getUTCFullYear(), 0, 1),
      next: date => utcDate(date.getUTCFullYear() + 1, 0, 1),
      name: date => dayText(date).slice(0, 4),
    },
  };

  // The first and last day of the chart: of the flight filters, else from the first flight until today
  function rangeOf(days) {
    const bounds = window.flightFilters.bounds();
    const today = dateOf(Times.today());
    const [firstDay] = days;
    const lastDay = days[days.length - 1];
    const lastFlown = lastDay > dayText(today) ? dateOf(lastDay) : today;
    const firstFlown = firstDay ? dateOf(firstDay) : today;
    return {
      from: bounds.from ? dateOf(bounds.from) : firstFlown,
      to: bounds.to ? dateOf(bounds.to) : lastFlown,
    };
  }

  function emptyBars({from, to}, step) {
    const bars = [];
    for (let start = step.start(from); start <= to; start = step.next(start)) {
      bars.push({start, seconds: 0, flights: 0});
    }
    return bars;
  }

  // Adds the flights to their bars. A flight before the range is left out, also when its bar is shown.
  function fill(bars, datedFlights, firstDay, step) {
    const barOf = new Map(bars.map(bar => [dayText(bar.start), bar]));
    for (const {flight, day} of datedFlights) {
      const bar = day < firstDay ? null : barOf.get(dayText(step.start(dateOf(day))));
      if (!bar) continue;
      bar.seconds += flight.duration_s || 0;
      bar.flights += flight.flight_count || 1;
    }
  }

  // The year only on the first label and when it changes
  function labelOf(bar, previous, stepName) {
    const year = bar.start.getUTCFullYear();
    if (stepName === 'year') return String(year);
    const text = stepName === 'month' ? STEPS.month.name(bar.start) : dayText(bar.start);
    return previous && previous.start.getUTCFullYear() === year ? text.slice(5) : text;
  }

  function barsHtml(bars, step) {
    const longest = Math.max(0, ...bars.map(bar => bar.seconds));
    return bars.map(bar => {
      const height = longest ? Math.max(1, 100 * bar.seconds / longest) : 0;
      const title = `${step.name(bar.start)}: ${hours(bar.seconds)}, ${counted(bar.flights, 'flight')}`;
      return `<div class="m${bar.seconds ? '' : ' empty'}" title="${title}"><i style="height:${height}%"></i></div>`;
    }).join('');
  }

  // As many labels as fit in the width; none that would be cut off at the right edge
  function axisHtml(bars, stepName, widthPx) {
    const barPx = Math.min(MAX_BAR_PX, widthPx / bars.length);
    const maxLabels = Math.min(MAX_LABELS, Math.max(1, Math.floor(barPx * bars.length / LABEL_PX)));
    const every = Math.max(1, Math.ceil(bars.length / maxLabels));
    return bars.map((bar, index) => {
      const fits = index === 0 || index * barPx + LABEL_PX <= widthPx;
      const label = fits && index % every === 0 ? labelOf(bar, bars[index - every], stepName) : '';
      return `<span>${label}</span>`;
    }).join('');
  }

  function sumText(bars, undatedCount) {
    const seconds = bars.reduce((total, bar) => total + bar.seconds, 0);
    const flights = bars.reduce((total, bar) => total + bar.flights, 0);
    const undated = undatedCount ? ` (${undatedCount} without a valid date not shown)` : '';
    return `${hours(seconds)} in ${counted(flights, 'flight')} in this period${undated}`;
  }

  // The labels depend on the width, which changes with the window and when the tab is opened
  let drawAxis = () => {};
  new ResizeObserver(() => drawAxis()).observe($('chart'));

  function draw(flights) {
    const stepName = $('step').value;
    const step = STEPS[stepName];
    const dated = flights.map(flight => ({flight, day: window.flightFilters.day(flight)})).filter(({day}) => day);
    const range = rangeOf(dated.map(({day}) => day).sort());
    const bars = emptyBars(range, step);
    fill(bars, dated, dayText(range.from), step);

    const isDense = bars.length > DENSE_FROM;
    $('months').className = isDense ? 'months dense' : 'months';
    $('monthAxis').className = isDense ? 'monthAxis dense' : 'monthAxis';
    $('months').innerHTML = barsHtml(bars, step);
    drawAxis = () => { $('monthAxis').innerHTML = axisHtml(bars, stepName, $('chart').clientWidth); };
    drawAxis();
    $('rangeSum').textContent = sumText(bars, flights.length - dated.length);
  }

  return {draw};
})();
