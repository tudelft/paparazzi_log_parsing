// How the cards of the Home page write numbers, times and days, and the row of their lists. From the theme: Times.
window.HomeFormat = (() => {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAY_MS = 864e5;
  const SOON_DAYS = 60;  // a validity that ends within this time is orange

  const plural = (count, word, many) => `${count} ${count === 1 ? word : many || word + 's'}`;

  const twoDigits = number => String(number).padStart(2, '0');

  // "45 min" or "3 h 05"
  function hoursText(seconds) {
    const minutes = Math.round((seconds || 0) / 60);
    if (minutes < 60) return `${minutes} min`;
    return `${Math.floor(minutes / 60)} h ${twoDigits(minutes % 60)}`;
  }

  // "4:07", from an hour as hoursText
  function durationText(seconds) {
    const whole = Math.round(seconds || 0);
    if (whole >= 3600) return hoursText(whole);
    return `${Math.floor(whole / 60)}:${twoDigits(whole % 60)}`;
  }

  // Of "2026-03-01" or "2026-03"
  const monthName = day => MONTHS[Number(day.slice(5, 7)) - 1];
  const thisYear = () => Times.today().slice(0, 4);

  // "1 Mar" of "2026-03-01"
  const dayAndMonth = day => `${Number(day.slice(8, 10))} ${monthName(day)}`;

  // "1 Mar", with the year when that is not this year; '' without a time
  function shortDay(time) {
    const day = time ? Times.date(time) : '';
    if (!day) return '';
    const year = day.slice(0, 4);
    return dayAndMonth(day) + (year === thisYear() ? '' : ' ' + year);
  }

  const noonOf = day => Date.parse(day.slice(0, 10) + 'T12:00:00Z');
  const daysUntil = day => Math.round((noonOf(day) - noonOf(Times.today())) / DAY_MS);

  // Until when something is valid
  function untilHtml(day) {
    if (!day) return 'no expiry';
    const days = daysUntil(day);
    if (days < 0) return `<span class="bad">expired ${shortDay(day)}</span>`;
    if (days <= SOON_DAYS) return `<span class="soon">until ${shortDay(day)}</span>`;
    return `until ${shortDay(day)}`;
  }

  // The day of a booking, as a small calendar page
  function dateBox(time) {
    const date = new Date(time.slice(0, 10) + 'T12:00:00');
    return `<span class="date"><small>${DAYS[date.getDay()]}</small><b>${date.getDate()}</b></span>`;
  }

  // One row of a list card; main, detail and end are HTML
  function rowHtml(main, detail, end) {
    const detailHtml = detail ? `<div class="d ellipsis">${detail}</div>` : '';
    const endHtml = end ? `<span class="end-val">${end}</span>` : '';
    return `<li><span class="grow"><div class="ellipsis">${main}</div>${detailHtml}</span>${endHtml}</li>`;
  }

  return {
    DAY_MS, SOON_DAYS, dateBox, dayAndMonth, daysUntil, durationText, hoursText, monthName, plural, rowHtml, shortDay,
    thisYear, untilHtml,
  };
})();
