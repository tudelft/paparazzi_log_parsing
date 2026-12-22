// Durations, distances, times and log types as text. Times are in the zone in use (of the browser, or UTC when chosen
// in the name menu); a date without a time stays as written.
// From theme-times.js: Times.
window.LogbookFormat = (() => {
  const TYPE_LABEL = {
    onboard_sd: 'SD',
    gcs: 'GCS',
    px4_ulog: 'PX4',
    ardupilot: 'ArduPilot',
    mavlink_tlog: 'tlog',
    betaflight: 'Betaflight',
    indiflight: 'INDIFlight',
    blackbox: 'Blackbox',
  };
  const TYPES_IN_ORDER = ['onboard_sd', 'px4_ulog', 'ardupilot', 'betaflight', 'indiflight', 'mavlink_tlog', 'gcs'];

  function duration(seconds) {
    if (seconds == null) return '';
    return `${Math.floor(seconds / 60)}m ${String(Math.round(seconds % 60)).padStart(2, '0')}s`;
  }

  function distance(meters) {
    if (meters == null) return '';
    if (meters < 1000) return `${Math.round(meters)} m`;
    return `${(meters / 1000).toFixed(meters >= 10000 ? 1 : 2)} km`;
  }

  const date = time => Times.date(time);
  const clock = time => Times.time(time);
  const dateTime = time => Times.dateTime(time, {seconds: true});

  const logType = type => TYPE_LABEL[type] || type;

  function paperSource(flights) {
    const kind = flights[0].record_kind === 'daily' ? 'Paper daily total' : 'Paper';
    const mayBeDouble = flights.some(flight => flight.possible_duplicates?.length);
    return kind + (mayBeDouble ? ' · possible duplicate' : '');
  }

  // Where the flights of a row come from: "SD + GCS + Paper · conflict"
  function sources(flights) {
    if (flights.some(flight => flight.manual_id)) return paperSource(flights);
    const hasType = type => flights.some(flight => (flight.sources || []).some(source => source.log_type === type));
    const hasPaper = flights.some(flight => flight.linked_records?.length);
    const hasConflict = flights.some(flight => flight.conflicts?.some(conflict => !conflict.reviewed_by));
    return TYPES_IN_ORDER.filter(hasType).map(logType).join(' + ')
      + (hasPaper ? ' + Paper' : '')
      + (hasConflict ? ' · conflict' : '');
  }

  return {clock, date, dateTime, distance, duration, logType, sources};
})();
