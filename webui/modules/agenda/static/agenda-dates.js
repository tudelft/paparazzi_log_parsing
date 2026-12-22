// Dates and times of the Agenda page. A "local time" is the text YYYY-MM-DDTHH:MM, as the server sends it: wall-clock
// time in the agenda's time zone. A Date holds such a time as if it were in the browser's zone, only to count with it.
// Uses nothing of the page.
window.AgendaDates = (() => {
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const twoDigits = number => String(number).padStart(2, '0');

  // ---- Date to text

  const isoDate = date => `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
  const localTime = date => `${isoDate(date)}T${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
  const daysAfterMonday = date => (date.getDay() + 6) % 7;
  const weekday = date => WEEKDAYS[daysAfterMonday(date)];
  const dayAndMonth = date => `${date.getDate()} ${MONTHS[date.getMonth()]}`;

  // ---- Counting

  const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());

  function addDays(date, days) {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
  }

  function addHours(date, hours) {
    const result = new Date(date);
    result.setHours(result.getHours() + hours);
    return result;
  }

  const mondayOf = date => addDays(startOfDay(date), -daysAfterMonday(date));

  // ---- Parts of a local time

  const dayOf = time => time.slice(0, 10);
  const clockOf = time => time.slice(11);
  const hourOf = time => Number(time.slice(11, 13)) + time.slice(14, 16) / 60;  // 14:30 is 14.5
  const spaced = time => time.replace('T', ' ');

  // "Tue 7 Jan 10:00–12:00", with the end's date when that is another day
  function span(start, end) {
    const day = `${weekday(new Date(start))} ${Number(start.slice(8, 10))} ${MONTHS[start.slice(5, 7) - 1]}`;
    const until = dayOf(start) === dayOf(end) ? clockOf(end) : spaced(end);
    return `${day} ${clockOf(start)}–${until}`;
  }

  // "Tue 7 Jan 10:00"
  const moment = time => span(time, time).split('–')[0];

  // A moment (Date, milliseconds or UTC text) as a local time in a time zone
  function inZone(when, timeZone) {
    const format = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    const parts = Object.fromEntries(format.formatToParts(new Date(when)).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  }

  return {
    twoDigits,
    isoDate,
    localTime,
    weekday,
    dayAndMonth,
    startOfDay,
    addDays,
    addHours,
    mondayOf,
    dayOf,
    clockOf,
    hourOf,
    spaced,
    span,
    moment,
    inZone,
  };
})();
