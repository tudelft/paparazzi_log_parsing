// An open flight or paper record: its map, actions, comment, recordings, linked paper records and files.
// From logbook-state.js: LogbookState. From logbook-format.js: LogbookFormat. From logbook-entry-menu.js:
// LogbookEntryMenu. Filled in after drawing: the map by logbook-mini-map.js, the files by logbook-row-files.js.
// From the theme: esc, logDownloadButtons. Also IndiflightOpen (indiflight.js) and MatlabExport (matlab.js).
window.LogbookDetail = (() => {
  const {dateTime, duration, logType} = LogbookFormat;
  // Whether this is a real flight: estimated by the parser, or set by hand on the flight page
  const VERDICT_LABEL = {flight: 'flight', uncertain: 'uncertain', ground: 'not a flight'};
  const DATE_ONLY_LENGTH = '2026-12-31'.length;

  // ---- Paper records

  // A logged flight that may be the same as this paper record
  function duplicateHtml(record, flight) {
    const ids = flight.flight_ids;
    const answer = (isSame, className, label) => `<button type="button" ${className}data-link="${record.manual_id}"
      data-flights="${ids.join(',')}" data-same="${isSame}">${label}</button>`;
    const answers = answer(1, '', 'Same flight') + ' ' + answer(0, 'class="sec" ', 'Not the same');
    return `<li>${esc(dateTime(flight.takeoff_utc))} · ${duration(flight.duration_s)} · ${esc(flight.aircraft)}
      <a href="/flight/${ids[0]}">open</a>
      ${record.can_edit_record ? answers : ''}</li>`;
  }

  function duplicatesHtml(record) {
    const flights = record.possible_duplicates || [];
    if (!flights.length) return '';
    return `<h4>Possible duplicate</h4>
      <p class="mute">Logged flights of this aircraft near this takeoff time. If one is the same flight, link it: it
        then counts once, as the log.</p>
      <ul>${flights.map(flight => duplicateHtml(record, flight)).join('')}</ul>`;
  }

  function takeoffNote(record) {
    if (record.takeoff_utc.length === DATE_ONLY_LENGTH) return 'Takeoff time not recorded.';
    return record.record_kind === 'daily' ? 'Takeoff is the first takeoff of the session.' : '';
  }

  const paperHtml = record => `<h4>Paper ${record.record_kind === 'daily' ? 'daily summary' : 'flight record'}</h4>
    <p>${record.flight_count} flight(s) · ${duration(record.duration_s)} total. ${takeoffNote(record)}</p>
    ${record.reference ? `<p>Reference: ${esc(record.reference)}</p>` : ''}
    ${record.comment ? `<p class="note">${esc(record.comment)}</p>` : ''}
    <div class="lb-files" data-paper="${record.manual_id}"></div>
    <p class="mute">No telemetry, flight path, distance or software version recorded.</p>
    ${duplicatesHtml(record)}
    <a class="btn" href="/historical/${record.manual_id}">
      ${record.can_edit_record ? 'View / edit paper record' : 'View paper record'}</a>`;

  // ---- Logged flights

  const factHtml = (label, content) => `<span class="k">${label}</span><span class="fact-row">${content}</span>`;

  // The recordings merged into this entry; the entry's ⋯ menu splits one off
  function recordingsHtml(flight) {
    const sources = flight.sources || [];
    if (sources.length < 2) return '';
    return factHtml('Recordings', sources.map(source => `<span class="fchip">${esc(logType(source.log_type))}
      <a href="/flight/${source.flight_id}" title="Open flight ${source.flight_id}">#${source.flight_id}</a></span>`)
      .join(''));
  }

  // They count once, as the log
  function paperRecordsHtml(flight) {
    const records = flight.linked_records || [];
    if (!records.length) return '';
    return factHtml('Paper record', records.map(record => `<span class="fchip">
      <a href="/historical/${record.id}">${esc(record.reference || 'Paper record ' + record.id)}</a></span>
      <span class="mute">${record.origin === 'auto' ? 'linked automatically' : 'linked by hand'}</span>`).join(''));
  }

  function conflictHtml(conflict) {
    const accepted = conflict.reviewed_by
      ? ` <span class="mute">(log value accepted by ${esc(conflict.reviewed_by)})</span>` : '';
    return `<li>${esc(conflict.field)}: log ${esc(conflict.log || '-')},
      ${esc(conflict.record)} ${esc(conflict.paper || '-')}${accepted}</li>`;
  }

  function conflictsHtml(flight) {
    const conflicts = flight.conflicts || [];
    if (!conflicts.length) return '';
    const isOpen = conflicts.some(conflict => !conflict.reviewed_by);
    return `<p class="warn">The paper record differs from the log; the log value is shown:</p>
      <ul>${conflicts.map(conflictHtml).join('')}</ul>
      ${isOpen ? '<p><a href="/review">Resolve on the review page</a></p>' : ''}`;
  }

  function classificationHtml(flight) {
    if (!flight.verdict_override) return '';
    const byParser = VERDICT_LABEL[flight.verdict_auto] || 'unknown';
    return `<p class="mute">Classified as ${VERDICT_LABEL[flight.verdict_override]} by hand (parser: ${byParser}).</p>`;
  }

  function flightHtml(flight) {
    const id = flight.flight_id;
    const chartsTitle = 'Path &amp; charts';
    return `<div class="flight-detail">
      <div class="map-wrap"><div class="minimap" data-fid="${id}" role="status"
          title="Click to open ${chartsTitle}">Loading path...</div>
        <a class="map-go" href="/flight/${id}#path">${chartsTitle} ↗</a></div>
      <div class="detail-info">
        <div class="actions"><a class="btn" href="/flight/${id}#path">📈 ${chartsTitle}</a>
          <a class="btn sec" href="/flight/${id}">Flight page</a>
          ${logDownloadButtons(flight.sources)}${IndiflightOpen.button(flight.sources)}
          ${MatlabExport.button(flight.sources)}${LogbookEntryMenu.html(flight)}</div>
        ${flight.comment ? `<div class="note clamp">${esc(flight.comment)}</div>` : ''}
        <div class="facts">${recordingsHtml(flight)}${paperRecordsHtml(flight)}
          <div class="lb-files" data-flights="${LogbookState.recordingIds(flight).join(',')}"></div></div>
        ${conflictsHtml(flight)}${classificationHtml(flight)}
      </div>
    </div>`;
  }

  const html = flight => flight.manual_id ? paperHtml(flight) : flightHtml(flight);

  // ---- A long comment shows its first 2 lines, with Show all / Show less

  function addShowAll(note) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'note-more';
    button.textContent = 'Show all ▾';
    button.onclick = () => {
      const isShort = note.classList.toggle('clamp');
      button.textContent = isShort ? 'Show all ▾' : 'Show less ▴';
    };
    note.after(button);
  }

  function shortenComments() {
    for (const note of document.querySelectorAll('.detail-info .note.clamp')) {
      const hasButton = note.nextElementSibling?.classList.contains('note-more');
      const isCutOff = note.scrollHeight > note.clientHeight + 2;
      if (!hasButton && isCutOff) addShowAll(note);
    }
  }

  return {html, shortenComments};
})();
