// How the Training page writes dates. From the theme: Times.
window.TrainingDates = (() => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const DAYS_PER_MONTH = 30.4;
  const DAYS_PER_YEAR = 365.25;

  const exactTime = time => (time ? Times.dateTime(time, {seconds: true, label: true}) : '');

  // "11 Nov 2026"
  const day = time => (time ? Times.format(time, {day: 'numeric', month: 'short', year: 'numeric'}) : '');

  // The same for a date without a time ("2026-11-11")
  const dayOnly = date => (date ? day(date + 'T00:00') : '');

  // "5 days ago"
  function ago(time) {
    const days = Math.floor((Date.now() - new Date(time)) / DAY_MS);
    if (!(days >= 0)) return '';  // in the future, or not a time
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 60) return `${days} days ago`;
    if (days < 730) return `${Math.round(days / DAYS_PER_MONTH)} months ago`;
    return `${Math.round(days / DAYS_PER_YEAR)} years ago`;
  }

  // The date after this one, both as "2026-11-11"
  function nextDay(date) {
    const next = new Date(date + 'T00:00Z');
    next.setUTCDate(next.getUTCDate() + 1);
    return next.toISOString().slice(0, 10);
  }

  return {ago, day, dayOnly, exactTime, nextDay};
})();
