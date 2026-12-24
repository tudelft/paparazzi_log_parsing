// The rows of the review (attachment-review.js): per file the flights it may go to and its HTML.
// From the theme: Times, esc.
window.AttachmentReviewRows = (() => {
  const MAX_NAMED = 3;  // takeoff times per aircraft and flight numbers in a choice

  // How a file matched its flight, as the server says it
  const HOW = {
    during: 'during the flight',
    overlaps: 'overlaps the flight',
    'before takeoff': 'before takeoff',
    'after landing': 'after landing',
  };

  // ---- What a file can be linked to

  // Short name of flights: per aircraft its takeoff times in local time, then the flight numbers, e.g.
  // "Nederdrone 15:05 + 15:30 (#11, #12)"; more than three times: "+ 2 more"
  function flightsText(flights) {
    const timesByAircraft = new Map();
    for (const flight of flights) {
      const name = flight.aircraft || 'Flight';
      if (!timesByAircraft.has(name)) timesByAircraft.set(name, []);
      timesByAircraft.get(name).push(Times.time(flight.takeoff_utc) || '?');
    }
    const parts = [...timesByAircraft].map(([name, times]) => {
      const more = times.length > MAX_NAMED ? ` + ${times.length - MAX_NAMED} more` : '';
      return `${name} ${times.slice(0, MAX_NAMED).join(' + ')}${more}`;
    });
    const numbers = flights.slice(0, MAX_NAMED).map(flight => '#' + flight.id).join(', ');
    return `${parts.join(', ')} (${numbers}${flights.length > MAX_NAMED ? ', …' : ''})`;
  }
  function dayText({date, flights}) {
    const day = new Date(date + 'T12:00:00Z').toLocaleDateString(undefined, {day: 'numeric', month: 'short'});
    return `All ${flights.length} flight${flights.length === 1 ? '' : 's'} on ${day}`;
  }

  // The closest match first; not uploading is always the last one
  function optionsOf({flights, flight, day}) {
    const options = [];
    if (flights) options.push({value: 'flights', text: flightsText(flights), targets: flights});
    if (flight) options.push({value: 'flight', text: flightsText([flight]), targets: [flight]});
    if (day) options.push({value: 'day', text: dayText(day), targets: day.flights});
    options.push({value: '', text: day ? 'Do not upload' : 'Not uploaded (no flight found)', targets: []});
    return options;
  }

  // The row of a file: its time (attachment-file-time.js), match (of the server's answer) and suggestions
  function rowOf(file, time, match, {categories, maxBytes}) {
    return {
      file,
      time,
      match,
      options: optionsOf(match),
      category: AttachmentCategory.suggest([file.name], categories),
      isRefused: !file.size || file.size > maxBytes,
    };
  }

  // ---- HTML

  function timeHtml({time, match, isRefused}) {
    const start = Times.format(time.start, {dateStyle: 'medium', timeStyle: 'short'}, undefined);
    const end = time.end ? ' – ' + Times.format(time.end, {timeStyle: 'short'}, undefined) : '';
    const how = match.how ? ` · ${esc(HOW[match.how])}` : '';
    const refused = isRefused ? ' · <strong>too large or empty</strong>' : '';
    return `${esc(start + end)} · ${esc(time.source)}${how}${refused}`;
  }
  const targetHtml = ({value, text, targets}) =>
    `<option value="${value}" title="${esc(targets.map(target => target.label).join('\n'))}">${esc(text)}</option>`;

  function html(row, index, categories) {
    const name = esc(row.file.name);
    const categoryHtml = category =>
      `<option${category === row.category ? ' selected' : ''}>${esc(category)}</option>`;
    return `<div class="af-row" data-row="${index}">
      <div class="af-row-info">
        <div class="af-row-name" title="${name}">${name}</div>
        <div class="mute af-row-time" title="${esc(row.time.source)}">${timeHtml(row)}<span data-failed></span></div>
      </div>
      <div class="af-row-pick">
        <select data-target="${index}" aria-label="Upload ${name} to">${row.options.map(targetHtml).join('')}</select>
        <select data-category="${index}" aria-label="Category of ${name}">
          <option value="">Uncategorised</option>${categories.map(categoryHtml).join('')}
        </select>
      </div>
      <button type="button" class="af-x" data-remove="${index}" aria-label="Remove ${name}" title="Remove">×</button>
    </div>`;
  }

  return {html, rowOf};
})();
