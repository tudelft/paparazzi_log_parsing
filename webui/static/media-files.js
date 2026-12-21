// The videos and photos of a flight (GET /api/flights/<id>/media): their times on the flight's clock, the texts about
// them, and what the user chose to see. The other media-*.js scripts of the flight page build on this one.
//
// A `file` is one item of that answer. Its time is its own (metadata + offset). Two clocks are used, both in seconds:
// - UTC, as in start_utc;
// - flight time, as D.path[].time_s, the time slider and the charts.
//
// The choices are in the address, so "Link to this view" and Back keep them: ?video=12,34 (none: video=none; all:
// without it), ?vlayout=side, ?look=aircraft|north|free (360°), ?photos=0.
//
// From flight.html: D (the flight), rel() (flight time as text).
window.MediaFiles = (() => {
  const COLORS = ['#e36209', '#8250df', '#1a7f37', '#bf3989', '#0969da', '#9a6700'];  // per video (band, window edge)
  const LOOKS = {aircraft: 'With the aircraft', north: 'Fixed north', free: 'Free'};
  const URL_CHOICES = ['video', 'vlayout', 'look', 'photos'];

  let files = [];
  let flightStartUtc = NaN;  // the UTC time at which flight time is 0

  const utcSeconds = iso => iso ? Date.parse(iso) / 1000 : null;

  // ---- The files
  function load(list, flightStart) {
    files = list;
    flightStartUtc = flightStart;
  }
  const find = id => files.find(file => file.id === id);
  const isPhoto = file => file.kind === 'photo';
  const is360 = file => file.kind === 'video360';
  const isOnboard = file => file.origin === 'onboard';
  const isPlayable = file => file.playable && !isPhoto(file);
  const videos = () => files.filter(file => !isPhoto(file));
  const allPhotos = () => files.filter(isPhoto);
  const byFlightTime = (a, b) => flightTime(a) - flightTime(b);
  const photos = () => allPhotos().filter(file => flightTime(file) != null).sort(byFlightTime);  // those with a time
  const colorOf = file => COLORS[Math.max(0, videos().indexOf(file)) % COLORS.length];
  const viewUrl = file => `/api/attachments/${file.id}/view`;
  const thumbUrl = file => `/api/attachments/${file.id}/thumb`;
  const downloadUrl = file => `/api/attachments/${file.id}/download`;

  // ---- Times
  const toUtc = time => flightStartUtc + time;
  const toFlightTime = utc => utc - flightStartUtc;
  function flightTime(file) {  // when the file starts; null: unknown
    const start = utcSeconds(file.start_utc);
    return start == null || !Number.isFinite(flightStartUtc) ? null : toFlightTime(start);
  }
  const endTime = file => flightTime(file) + (file.duration_s || 0);
  function isDuringFlight(file) {
    const start = flightTime(file);
    return start != null && start <= D.path.at(-1)?.time_s && endTime(file) >= D.path[0]?.time_s;
  }

  // ---- Texts
  function utcText(utc) {  // a clock time with tenths of a second
    const date = new Date(Math.round(utc * 10) * 100);
    return `${Times.time(date.toISOString(), {seconds: true})}.${date.getUTCMilliseconds() / 100}`;
  }
  const flightTimeText = time => rel(time).replace(/\.\d$/, '');
  function lengthText(seconds) {  // "4:06", "1:04:06"
    if (!seconds) return '';
    const twoDigits = value => String(Math.floor(value)).padStart(2, '0');
    const minutes = Math.floor(seconds / 60);
    if (seconds < 3600) return `${minutes}:${twoDigits(seconds % 60)}`;
    return `${Math.floor(minutes / 60)}:${twoDigits(minutes % 60)}:${twoDigits(seconds % 60)}`;
  }
  function offsetText(seconds) {  // "+2 h", "−3.5 s"
    if (!seconds) return '';
    const size = Math.abs(seconds);
    const wholeHours = size >= 3600 && size % 3600 === 0;
    return (seconds > 0 ? '+' : '−') + (wholeHours ? `${size / 3600} h` : `${+size.toFixed(2)} s`);
  }
  const originText = file => isOnboard(file) ? 'Onboard' : 'Ground';
  function describe(file) {  // for a tooltip: origin, time and offset
    let time = 'no time in the file: Sync…';
    if (file.start_utc) {
      const offset = file.offset_s
        ? ` (offset ${offsetText(file.offset_s)}${file.by_sound ? ', by motor sound' : ''})` : '';
      time = `starts ${utcText(utcSeconds(file.start_utc))}${offset}`;
    }
    return [originText(file), is360(file) && '360°', time].filter(Boolean).join(' · ');
  }

  // ---- The choices in the address
  const choice = name => new URLSearchParams(location.search).get(name);
  function setChoice(name, value) {  // null: the default, not in the address
    const url = new URL(location.href);
    if (value == null) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
    history.replaceState(history.state, '', url);
  }
  function copyChoices(url) {
    for (const name of URL_CHOICES) {
      const value = choice(name);
      if (value == null) url.searchParams.delete(name);
      else url.searchParams.set(name, value);
    }
  }
  const photosOn = () => choice('photos') !== '0';
  const sideBySide = () => choice('vlayout') === 'side';
  function lookOf(file) {
    const look = choice('look');
    if (LOOKS[look]) return look;
    return isOnboard(file) ? 'aircraft' : 'free';
  }
  function chosenVideos() {
    const playable = videos().filter(isPlayable), chosen = choice('video');
    if (chosen == null) return playable;
    if (chosen === 'none') return [];
    const ids = chosen.split(',').map(Number);
    return playable.filter(file => ids.includes(file.id));
  }
  function setChosenVideos(ids) {
    const all = videos().filter(isPlayable).every(file => ids.includes(file.id));
    if (!ids.length) setChoice('video', 'none');
    else setChoice('video', all ? null : ids.join(','));
  }
  // The chosen videos running at a flight time, or starting within `ahead` seconds: onboard first, then by start.
  function runningVideos(time, ahead = 0) {
    const isRunning = file => {
      const start = flightTime(file);
      return start != null && time >= start - ahead && time <= endTime(file);
    };
    return chosenVideos().filter(isRunning)
      .sort((a, b) => isOnboard(b) - isOnboard(a) || byFlightTime(a, b));
  }

  return {
    LOOKS, load, find, videos, photos, allPhotos, isPhoto, is360, isOnboard, isPlayable, colorOf,
    viewUrl, thumbUrl, downloadUrl,
    utcSeconds, toUtc, toFlightTime, flightTime, endTime, isDuringFlight,
    utcText, flightTimeText, lengthText, offsetText, originText, describe,
    setChoice, copyChoices, photosOn, sideBySide, lookOf, chosenVideos, setChosenVideos, runningVideos,
  };
})();
