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
  const TODAY_KEPT_MS = 1000;
  const isUtc = readIsUtc();
  const browserZone = readBrowserZone();  // 'local' when the browser does not say

  const zone = () => isUtc ? 'UTC' : browserZone;
  const zoneLabel = () => isUtc ? 'UTC' : 'local';
  const isCalendarDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
  const utcSuffix = options => options && options.label && isUtc ? ' UTC' : '';

  function readIsUtc() {
    try {
      return localStorage.getItem(KEY) === 'utc';
    } catch (error) {
      return false;
    }
  }

  function readBrowserZone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
    } catch (error) {
      return 'local';
    }
  }

  // The Date of a stored time, a Date or milliseconds; null when it is none
  function parse(value) {
    if (value instanceof Date) return isNaN(value) ? null : value;
    if (typeof value === 'number') return new Date(value);
    let text = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text)) return null;
    text = text.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
    if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) text += 'Z';
    const date = new Date(text);
    return isNaN(date) ? null : date;
  }

  // Sets the zone in use, unless it is the browser's own and has no name
  function setZone(options) {
    if (isUtc || browserZone !== 'local') options.timeZone = zone();
    return options;
  }

  // One formatter for the page: making an Intl.DateTimeFormat is slow, and lists format thousands of times while
  // filtering
  let formatter = null;
  function getFormatter() {
    formatter ||= new Intl.DateTimeFormat('en-GB', setZone({
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }));
    return formatter;
  }

  // A moment in the zone in use as {day: 'YYYY-MM-DD', minutes: 'HH:MM', seconds: ':SS'}
  function parts(date) {
    const part = {};
    for (const {type, value} of getFormatter().formatToParts(date)) part[type] = value;
    const hour = part.hour === '24' ? '00' : part.hour;
    return {
      day: `${part.year}-${part.month}-${part.day}`,
      minutes: `${hour}:${part.minute}`,
      seconds: `:${part.second}`,
    };
  }

  function clockText(moment, options) {
    const seconds = options && options.seconds ? moment.seconds : '';
    return moment.minutes + seconds + utcSuffix(options);
  }

  function date(value) {
    if (isCalendarDate(value)) return value.trim();
    const moment = parse(value);
    if (moment) return parts(moment).day;
    return typeof value === 'string' ? value.slice(0, 10) : '';
  }

  function dateTime(value, options) {
    if (isCalendarDate(value)) return value.trim();
    const moment = parse(value);
    if (!moment) return typeof value === 'string' ? value : '';
    const shown = parts(moment);
    return `${shown.day} ${clockText(shown, options)}`;
  }

  function time(value, options) {
    const moment = parse(value);
    return moment ? clockText(parts(moment), options) : '';
  }

  // ...locales: a locale that is given but undefined means the browser's own
  function format(value, options, ...locales) {
    const locale = locales.length ? locales[0] : 'en-GB';
    const localeOptions = {...options};
    delete localeOptions.label;
    if (isCalendarDate(value)) {
      localeOptions.timeZone = 'UTC';
      return new Date(value.trim() + 'T12:00:00Z').toLocaleString(locale, localeOptions);
    }
    const moment = parse(value);
    if (!moment) return '';
    return moment.toLocaleString(locale, setZone(localeOptions)) + utcSuffix(options);
  }

  let lastToday = null;  // {at, day}: read once a second at most, filters ask for it per row
  function today() {
    const now = Date.now();
    if (!lastToday || now - lastToday.at > TODAY_KEPT_MS) lastToday = {at: now, day: date(new Date(now))};
    return lastToday.day;
  }

  // Switch between local and UTC; the page reloads so everything shows the new zone.
  function set(toUtc) {
    try {
      localStorage.setItem(KEY, toUtc ? 'utc' : 'local');
    } catch (error) {}
    location.reload();
  }

  return {
    KEY,
    utc: () => isUtc,
    zone,
    browserZone: () => browserZone,
    label: zoneLabel,
    head: name => `${name} (${zoneLabel()})`,
    parse,
    date,
    dateTime,
    time,
    format,
    today,
    set,
  };
})();
