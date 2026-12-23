// The Flying card of the Home page: your own flights as PIC or, with Only mine unticked, every flight you may see
// (your projects). The choice is saved for the account (flying_mine).
// From home-state.js: HomeState, $. From home-format.js: HomeFormat. From the theme: esc.
window.HomeFlying = (() => {
  const state = HomeState;
  const {hoursText, monthName, plural} = HomeFormat;

  function sinceText({last_day: lastDay, days_since: days}) {
    if (lastDay == null) return '–';
    return days === 0 ? 'Today' : plural(days, 'day');
  }

  const tileHtml = (value, label, hover = '') =>
    `<div class="tile"${hover && ` title="${hover}"`}><div class="v">${value}</div><div class="l">${label}</div></div>`;

  function tilesHtml(flying, isMine) {
    const pilots = flying.pilots_90d;
    const year = flying.months.at(-1).month.slice(0, 4);  // the server's year (UTC), of its counts
    const lastFlight = (isMine ? 'Last flight as PIC: ' : 'Last flight: ') + esc(flying.last_day);
    const pilotsHover = isMine ? '' : `${plural(pilots || 0, 'pilot')} (PIC) in the last 90 days`;
    const pilotsText = isMine || !pilots ? '' : ` · ${plural(pilots, 'pilot')}`;
    return `<div class="tiles">
      ${tileHtml(sinceText(flying), `since ${isMine ? 'your' : 'the'} last flight`,
        flying.last_day ? lastFlight : 'No flights yet')}
      ${tileHtml(flying.flights_90d, `flights in the last 90 days${pilotsText}`, pilotsHover)}
      ${tileHtml(flying.flights_year, `flights in ${year}`)}
      ${tileHtml(hoursText(flying.seconds_year), `flight time in ${year}`)}
    </div>`;
  }

  function barHtml({month, flights}, isLast, most) {
    const label = `${monthName(month)} ${month.slice(0, 4)}: ${plural(flights, 'flight')}`;
    const height = Math.round(100 * flights / most);
    return `<span class="${flights ? '' : 'zero'}${isLast ? ' now' : ''}" style="height:${height}%"
      title="${esc(label)}"></span>`;
  }

  function chartHtml({months}, isMine) {
    const most = Math.max(1, ...months.map(({flights}) => flights));
    const last = months.length - 1;
    const period = `${monthName(months[0].month)} – ${monthName(months[last].month)}`;
    return `<div class="spark">
      <div class="l"><span>Flights per month${isMine ? ' as PIC' : ''}</span><span>${period}</span></div>
      <div class="bars">${months.map((month, index) => barHtml(month, index === last, most)).join('')}</div></div>`;
  }

  function scopeText(isMine) {
    if (isMine) return 'as PIC';
    return state.data.user.is_admin ? 'all projects' : 'your projects';
  }

  function paint() {
    const {data} = state;
    const isMine = data.cards?.flying_mine !== false;
    const flying = isMine ? data.flying : data.all_flying;
    $('flyingMine').checked = isMine;
    $('flyingScope').textContent = scopeText(isMine);
    $('flying').innerHTML = tilesHtml(flying, isMine) + chartHtml(flying, isMine);
  }

  $('flyingMine').onchange = () => {
    if (!state.data) return;
    state.saveOption('flying_mine', $('flyingMine').checked);
    paint();
  };

  return {paint};
})();
