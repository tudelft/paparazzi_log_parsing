// The flight filters as pages use them (window.flightFilters): which flights and logs are shown, and the filters as
// text and URL parameters. The event flightfilterschange on window tells that another choice was made.
// From theme-times.js: Times. From theme-filter-choice.js: FilterChoice. From theme-filter-panel.js, when called:
// FilterPanel.
window.flightFilters = (() => {
  const {PERIODS, OPERATORS, CATEGORIES} = FilterChoice;
  let lastBounds = null;  // {choice, today, bounds}

  // The first day of a period such as '30d', '3m' or '2y', up to and including today; null for all time
  function periodStart(period) {
    if (!period || period === 'all') return null;
    const start = new Date(Times.today() + 'T00:00:00Z');  // today in the zone in use; calendar arithmetic in UTC
    const count = parseInt(period, 10);
    const unit = period.slice(-1);
    if (unit === 'd') start.setUTCDate(start.getUTCDate() - count);
    else if (unit === 'm') start.setUTCMonth(start.getUTCMonth() - count);
    else start.setUTCFullYear(start.getUTCFullYear() - count);
    start.setUTCDate(start.getUTCDate() + 1);
    return start.toISOString().slice(0, 10);
  }

  // {from, to}: days, '' when open. Asked per flight while filtering: kept while the choice and today stay the same.
  function bounds() {
    const choice = FilterChoice.current;
    const today = Times.today();
    if (lastBounds?.choice !== choice || lastBounds.today !== today) {
      const isCustom = choice.period === 'custom';
      const value = isCustom ? {from: choice.from, to: choice.to} : {from: periodStart(choice.period) || '', to: ''};
      lastBounds = {choice, today, bounds: value};
    }
    return {...lastBounds.bounds};
  }

  function day(flight) {
    if (flight.date_ok && flight.takeoff_utc) return Times.date(flight.takeoff_utc);
    return (flight.date_override || '').slice(0, 10);
  }

  function includesDate(flight) {
    const {from, to} = bounds();
    const flightDay = day(flight);
    if (!flightDay) return FilterChoice.current.unknownDates;
    return (!from || flightDay >= from) && (!to || flightDay <= to);
  }

  // Only with any of the tags that are not out, none that is out; a tag hidden by default only when asked for
  function includesTags(flight) {
    const {tags} = FilterChoice.current;
    const names = isOut => tags.filter(tag => tag.out === isOut).map(tag => tag.name.toLowerCase());
    const wanted = names(false);
    const unwanted = names(true);
    const own = new Set((flight.tags || []).map(tag => tag.toLowerCase()));
    return (!wanted.length || wanted.some(tag => own.has(tag)))
      && !unwanted.some(tag => own.has(tag))
      && (flight.tags_hidden || []).every(tag => wanted.includes(tag.toLowerCase()));
  }

  function includesOperator(flight) {
    const {operator} = FilterChoice.current;
    return operator === 'all' || (operator === 'own') === (flight.operator_own !== false);
  }

  function includesCategory(flight) {
    const {category} = FilterChoice.current;
    if (category === 'all') return true;
    if (category === 'check') return !!flight.category_check;
    if (category === 'unknown') return !flight.category;
    return flight.category === category;
  }

  function includes(flight) {
    const {indoor, nonflights} = FilterChoice.current;
    const isNonFlight = flight.simulation?.detected || ['ground', 'uncertain'].includes(flight.verdict);
    return (indoor || !flight.indoor)
      && (nonflights || !isNonFlight)
      && includesOperator(flight)
      && includesCategory(flight)
      && includesTags(flight)
      && includesDate(flight);
  }

  // The logs of the flights shown, and (when shown) the parsed logs without any flight, by their own tags (#396) and
  // date
  function logs(allLogs, allFlights, shownFlights) {
    const idsOf = flights => new Set(flights.flatMap(flight => flight.log_ids || []));
    const shownIds = idsOf(shownFlights);
    const flightIds = idsOf(allFlights);

    function isShownWithoutFlight(log) {
      const hasNoFlight = log.status === 'done' && log.num_flights === 0 && !flightIds.has(log.id);
      return FilterChoice.current.nologs && hasNoFlight && includesTags(log)
        && includesDate({takeoff_utc: log.start_utc, date_ok: log.date_ok, date_override: log.date_override});
    }

    return allLogs.filter(log => shownIds.has(log.id) || isShownWithoutFlight(log));
  }

  // For requests to the server
  function params() {
    const {from, to} = bounds();
    const {indoor, nonflights, unknownDates, operator, category, tags} = FilterChoice.current;
    const names = isOut => tags.filter(tag => tag.out === isOut).map(tag => tag.name).join(',');
    return new URLSearchParams({
      from,
      to,
      indoor: indoor ? '1' : '0',
      nonflights: nonflights ? '1' : '0',
      unknown_dates: unknownDates ? '1' : '0',
      operator,
      category,
      tags: names(false),
      not_tags: names(true),
    });
  }

  function periodLabel() {
    const {period, from, to} = FilterChoice.current;
    return period === 'custom' ? `${from || 'Any date'} – ${to || 'Any date'}` : PERIODS[period];
  }

  function summary() {
    const {indoor, nonflights, nologs, unknownDates, operator, category, tags} = FilterChoice.current;
    const shown = isShown => isShown ? 'shown' : 'hidden';
    const texts = [
      periodLabel(),
      `Indoor/no-GPS ${shown(indoor)}`,
      `Non-flights ${shown(nonflights)}`,
      `Logs without flights ${shown(nologs)}`,
      `Unknown dates ${shown(unknownDates)}`,
    ];
    if (operator !== 'all') texts.push(OPERATORS[operator]);
    if (category !== 'all') texts.push(CATEGORIES[category]);
    if (tags.length) texts.push('Tags ' + tags.map(tag => (tag.out ? '⊘' : '✓') + tag.name).join(' '));
    return texts.join(' · ');
  }

  return {
    defaults: FilterChoice.defaults,
    get state() { return {...FilterChoice.current}; },
    // From the page's URL or history; false when the value is not a valid choice
    restore(value) {
      const isUsed = FilterChoice.use(value);
      if (isUsed) FilterPanel.paintButton();
      return isUsed;
    },
    periodStart, bounds, day, includesDate, includes, includesTags, logs, params, periodLabel, summary,
  };
})();
