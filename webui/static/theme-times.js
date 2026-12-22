// Dates and times: stored times are UTC; pages show them in the browser's time zone, or in UTC when the
// Times switch in the name menu says so (localStorage logdbTimes = 'utc'). One formatter for every page:
//   Times.date(t)      2026-12-14         (the day in the zone in use: a flight's day, group by day, filters)
//   Times.dateTime(t)  2026-12-14 00:42   ({seconds: true} adds :SS; {label: true} adds " UTC" in UTC mode)
//   Times.time(t)      00:42              ({seconds: true} adds :SS)
//   Times.format(t, options, locale)      toLocaleString in the zone in use ("14 Dec 2026"); en-GB unless a locale is
//                                         given (undefined: the browser's); options.label adds " UTC" in UTC mode
//   Times.head('Date') "Date (local)" or "Date (UTC)": table headers say the zone in use
//   Times.today()      today's date in the zone in use
// A date without a time (YYYY-MM-DD: expiry dates, paper records without a time) is a calendar date and stays as it
// is. A time without a zone is UTC (the database's). Text that is not a date comes back as it is (or '' for none).
window.Times = (() => {
  const KEY = 'logdbTimes';
  let utc = false;
  try { utc = localStorage.getItem(KEY) === 'utc'; } catch (e) {}
  let browserZone = 'local';
  try { browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'; } catch (e) {}
  const zone = () => utc ? 'UTC' : browserZone;
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  function parse(t) {
    if (t instanceof Date) return isNaN(t) ? null : t;
    if (typeof t === 'number') return new Date(t);
    let s = String(t || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return null;
    s = s.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
    if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) s += 'Z';
    const d = new Date(s);
    return isNaN(d) ? null : d;
  }
  // The parts of a moment in the zone in use: {y, mo, d, h, mi, s} as zero-padded strings. One formatter for the
  // page (making an Intl.DateTimeFormat is slow, and lists format thousands of times while filtering).
  let formatter = null;
  function parts(d) {
    if (!formatter) {
      const o = {year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23'};
      if (utc || browserZone !== 'local') o.timeZone = zone();
      formatter = new Intl.DateTimeFormat('en-GB', o);
    }
    const p = {};
    for (const x of formatter.formatToParts(d)) p[x.type] = x.value;
    return {y: p.year, mo: p.month, d: p.day, h: p.hour === '24' ? '00' : p.hour, mi: p.minute, s: p.second};
  }
  const tag = opt => opt && opt.label && utc ? ' UTC' : '';
  let todayCache = null;
  const Times = {
    KEY,
    utc: () => utc,
    zone,
    browserZone: () => browserZone,
    label: () => utc ? 'UTC' : 'local',
    head: name => `${name} (${utc ? 'UTC' : 'local'})`,
    parse,
    date(t) {
      if (typeof t === 'string' && DAY.test(t.trim())) return t.trim();
      const d = parse(t);
      if (!d) return typeof t === 'string' ? t.slice(0, 10) : '';
      const p = parts(d);
      return `${p.y}-${p.mo}-${p.d}`;
    },
    dateTime(t, opt) {
      if (typeof t === 'string' && DAY.test(t.trim())) return t.trim();
      const d = parse(t);
      if (!d) return typeof t === 'string' ? t : '';
      const p = parts(d);
      return `${p.y}-${p.mo}-${p.d} ${p.h}:${p.mi}${opt && opt.seconds ? ':' + p.s : ''}${tag(opt)}`;
    },
    time(t, opt) {
      const d = parse(t);
      if (!d) return '';
      const p = parts(d);
      return `${p.h}:${p.mi}${opt && opt.seconds ? ':' + p.s : ''}${tag(opt)}`;
    },
    format(t, options, locale) {
      const calendar = typeof t === 'string' && DAY.test(t.trim());
      const d = calendar ? new Date(t.trim() + 'T12:00:00Z') : parse(t);
      if (!d) return '';
      const o = Object.assign({}, options);
      if (calendar) o.timeZone = 'UTC';
      else if (utc || browserZone !== 'local') o.timeZone = zone();
      delete o.label;
      return d.toLocaleString(arguments.length > 2 ? locale : 'en-GB', o) + (calendar ? '' : tag(options));
    },
    today() {  // read once a second at most: filters ask for it per row
      const now = Date.now();
      if (!todayCache || now - todayCache.at > 1000) todayCache = {at: now, day: Times.date(new Date(now))};
      return todayCache.day;
    },
    // Switch between local and UTC; the page reloads so everything shows the new zone.
    set(toUtc) {
      try { localStorage.setItem(KEY, toUtc ? 'utc' : 'local'); } catch (e) {}
      location.reload();
    },
  };
  return Times;
})();
