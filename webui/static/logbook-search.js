// The search box: the text of each entry and log that the words are looked up in.
// From logbook-state.js: LogbookState, $. From logbook-format.js: LogbookFormat. From logbook-files-filter.js:
// LogbookFilesFilter. From logbook-list.js: LogbookList. From the theme: categoryText.
window.LogbookSearch = (() => {
  const TYPING_PAUSE_MS = 150;  // redraw once typing pauses, not per keystroke
  const ROLES = ['pic', 'pac', 'gcs'];

  let texts = new WeakMap();  // flight -> its text, until the flights or their files load again
  let timer = 0;

  function forget() {
    texts = new WeakMap();
  }

  function flightText(flight) {
    const {dateTime, sources} = LogbookFormat;
    const motionCapture = 'optitrack motion capture ' + (flight.external_positioning || '');
    return [
      ...LogbookFilesFilter.namesOf(flight),
      ...LogbookState.recordingIds(flight).map(id => '#' + id),
      flight.takeoff_place, flight.takeoff_place_short,
      flight.landing_place, flight.landing_place_short,
      dateTime(flight.takeoff_utc), dateTime(flight.landing_utc),
      flight.date_ok ? '' : 'date unknown',
      flight.date_estimated ? 'estimated date' : '',
      flight.date_override,
      flight.aircraft, flight.aircraft_uid,
      flight.project_name,
      flight.operator_name, flight.operator_registration,
      categoryText(flight), flight.authorisation_name,
      sources([flight]),
      ...ROLES.map(role => flight[role]),
      flight.goal, flight.comment, flight.reference,
      ...(flight.tags || []),
      flight.indoor ? 'indoor' : '',
      flight.optitrack ? motionCapture : '',
      flight.takeoff_lat == null ? 'no gps' : '',
      ...ROLES.map(role => flight[role + '_user']?.display_name),
    ].join(' ').toLowerCase();
  }

  function textOf(flight) {
    if (!texts.has(flight)) texts.set(flight, flightText(flight));
    return texts.get(flight);
  }

  const logText = log => [
    log.name,
    log.aircraft_names,
    log.project_name,
    LogbookFormat.logType(log.log_type),
    'no flight',
    log.date_ok ? LogbookFormat.date(log.start_utc) : 'date unknown',
    log.date_override,
  ].join(' ').toLowerCase();

  // The tests for the words now in the search box: every word has to be in the text
  function matcher() {
    const query = $('q').value.trim().toLowerCase();
    const words = query ? query.split(/\s+/) : [];
    const hasAll = text => words.every(word => text.includes(word));
    return {
      flight: flight => !words.length || hasAll(textOf(flight)),
      log: log => !words.length || hasAll(logText(log)),
    };
  }

  $('q').oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      LogbookState.page = 0;
      LogbookState.saveUrl();
      LogbookList.render();
    }, TYPING_PAUSE_MS);
  };

  return {forget, matcher};
})();
