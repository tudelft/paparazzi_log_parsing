// What the cells of a flight show: people, places, project, operator, category, pre-flight inspection and marks.
// Also used for a day row, whose values come from several flights.
// From the theme: esc, CATEGORY_LABELS, CATEGORY_SOURCE, OPERATOR_SOURCE, preflightStatus.
window.LogbookCells = (() => {
  // Why a location does not come from GPS
  const LOCATION_SOURCE = {
    flight: 'Location set by hand',
    project: 'No GPS: the default location of the project',
  };

  const link = (kind, id, name) => id != null ? `<a href="/${kind}/${id}">${esc(name)}</a>` : esc(name);

  // A value set on the flight is shown plainly, one that follows from something else is muted
  const valueHtml = (text, tip, isSetHere) =>
    `<span${isSetHere ? '' : ' class="mute"'} title="${esc(tip)}">${esc(text)}</span>`;

  const checkHtml = why => ` <span class="warn" title="${esc(why)}">(check)</span>`;

  // ---- Places

  function mapLink(place) {
    const {lat, lon} = place;
    const position = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    const name = place.short || place.name;
    return `<a ${name ? '' : 'class="mono" '}target="_blank" rel="noopener" title="${position}"
      href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}">${esc(name || position)}</a>`;
  }

  function placeHtml(place) {
    const name = place.short || place.name;
    if (place.id != null) return link('locations', place.id, name);
    if (place.lat != null) return mapLink(place);
    return name ? esc(name) : '<span class="mute" title="No GPS fix">no GPS</span>';
  }

  // item: the flight or day row that took off or landed there; end: 'takeoff' or 'landing'
  function place(flight, item, end) {
    const found = {
      lat: item[end + '_lat'],
      lon: item[end + '_lon'],
      name: item[end + '_place'],
      short: item[end + '_place_short'],
      id: item[end + '_place_id'],
    };
    const why = LOCATION_SOURCE[flight.location_source];
    const fullName = found.short ? found.name : '';
    const tip = [fullName, why].filter(Boolean).join(' · ');
    if (!tip) return placeHtml(found);
    return `<span${why ? ' class="chosen-place"' : ''} title="${esc(tip)}">${placeHtml(found)}</span>`;
  }

  // ---- People

  // role: pic, pac or gcs
  function person(flight, role) {
    const user = flight[role + '_user'];
    if (user) return link('people', user.id, user.display_name);
    return esc(flight[role]);
  }

  // The PIC, marked when they had no valid qualification for one of these flights; the tooltip says why. The sign goes
  // before the name: a narrow column cuts off the text after it.
  function pic(flights) {
    const name = person(flights[0], 'pic');
    const reasons = [...new Set(flights.map(flight => flight.pic_check).filter(Boolean))];
    if (!reasons.length) return name;
    return `<span title="${esc(reasons.join('\n'))}"><span class="warn">⚠</span> ${name}
      <span class="warn">(not qualified)</span></span>`;
  }

  // ---- Aircraft

  const NOT_REGISTERED = 'Flown outdoors with an aircraft that is not in the fleet list, so without a serial number';
  const MAYBE_OUTDOORS = 'Not in the fleet list. If it was flown outdoors, the aircraft needs a serial number';

  // The aircraft, marked like the PIC when it is not in the fleet list for one of these flights (row field
  // unregistered, see unregistered.py)
  function aircraft(flights) {
    const flight = flights.find(item => item.unregistered) || flights[0];
    const name = link('aircraft', flight.drone_id, flight.aircraft);
    if (!flight.unregistered) return `<span title="${esc(flight.aircraft_uid || '')}">${name}</span>`;
    const isOutdoor = flight.unregistered === 'outdoor';
    return `<span title="${isOutdoor ? NOT_REGISTERED : MAYBE_OUTDOORS}"><span class="warn">⚠</span> ${name}
      <span class="warn">(${isOutdoor ? 'not registered' : 'outdoors?'})</span></span>`;
  }

  // ---- Project, operator and category

  const project = item => link('projects', item.project_id, item.project_name || '');

  // A day row shows its most common project, and "+1" when its flights differ, with the split in the tooltip
  function projectOfDay(flights) {
    const counts = new Map();  // project id -> {flight, count}
    for (const flight of flights) {
      const key = flight.project_id ?? '';
      counts.set(key, {flight, count: (counts.get(key)?.count || 0) + 1});
    }
    const hasProject = item => item.flight.project_id != null;
    const ranked = [...counts.values()].sort((a, b) => hasProject(b) - hasProject(a) || b.count - a.count);
    const main = project(ranked[0].flight);
    if (ranked.length === 1) return main;
    const tip = ranked.map(({flight, count}) =>
      `${flight.project_name || 'No project'}: ${count} flight${count === 1 ? '' : 's'}`).join(' · ');
    return `${main} <span class="mute" title="${esc(tip)}">+${ranked.length - 1}</span>`;
  }

  // The operator registration the flight was flown under
  function operator(flight) {
    const check = flight.operator_check
      ? checkHtml('The PIC is crew of another operator: check the operator of this flight') : '';
    if (!flight.operator_name) return check;
    const registration = flight.operator_registration ? flight.operator_registration + ' · ' : '';
    const tip = registration + (OPERATOR_SOURCE[flight.operator_source] || '');
    return valueHtml(flight.operator_name, tip, flight.operator_source === 'flight') + check;
  }

  // Only the category; the authorisation and where the category came from are in the tooltip
  function category(flight) {
    const name = flight.category === 'national' ? 'National rules' : CATEGORY_LABELS[flight.category] || 'Unknown';
    const source = CATEGORY_SOURCE[flight.category_source] || 'no rule applies';
    const tip = [flight.authorisation_name, source].filter(Boolean).join(' · ');
    const check = flight.category_check ? checkHtml(flight.category_check) : '';
    return valueHtml(name, tip, flight.category_source === 'flight') + check;
  }

  // ---- Pre-flight inspection: ✓ when recorded, – when not needed (indoors, simulation)

  function preflightLook(status) {
    if (!status.ok) return ' class="warn"';
    return status.short === '–' ? ' class="mute"' : ' style="color:var(--ok)"';
  }

  // A day row counts the flights without one
  function preflight(flights) {
    const statuses = flights.map(preflightStatus);
    const [first] = statuses;
    if (flights.length === 1) {
      return `<span title="${esc(first.tip)}"${preflightLook(first)}>${esc(first.short)}</span>`;
    }
    const missing = statuses.filter(status => !status.ok).length;
    if (!missing) {
      return `<span style="color:var(--ok)"
        title="Recorded or not needed for all ${flights.length} flights">✓</span>`;
    }
    const text = missing === flights.length ? 'Not recorded' : `${missing} of ${flights.length} missing`;
    return `<span class="warn"
      title="${missing} of ${flights.length} flights have no recorded pre-flight inspection">${text}</span>`;
  }

  // ---- Marks after the aircraft

  const mark = (text, tip = '') => ` <span class="mute"${tip && ` title="${esc(tip)}"`}>(${text})</span>`;

  function positioningMark(flight) {
    if (!flight.optitrack) {
      return flight.indoor
        ? mark('indoor', 'Takeoff or landing is inside a named indoor place, or no good GPS fix') : '';
    }
    const system = flight.external_positioning;
    if (!system || system === 'OptiTrack') return mark('OptiTrack', 'OptiTrack or motion-capture pose in this log');
    return mark('motion capture', 'Motion capture / external navigation in this log: ' + system);
  }

  function verdictMark(flight) {
    if (flight.verdict === 'ground') return mark('ground', 'Probably not a real flight');
    if (flight.verdict === 'uncertain') return mark('?', 'Unsure whether this was a real flight');
    return '';
  }

  const marks = flight => (flight.simulation?.detected ? mark('Simulation') : '')
    + verdictMark(flight)
    + (flight.link_warning ? mark('link', 'Datalink: ' + flight.link_warning) : '')
    + positioningMark(flight);

  // ---- The date

  // For a flight or a log without a usable date. Who may set the date clicks the chip (see logbook-action-dialog.js).
  function dateUnknown(item) {
    const reason = 'log has no usable calendar date (often GPS week 0, shown as 1980)';
    if (!item.can_edit_date || item.manual_id) {
      return `<span class="badge date-unknown" title="This ${reason}">date unknown</span>`;
    }
    return `<button type="button" class="badge date-unknown" data-set-date="${esc(item.record_key)}"
      title="Click to set the date (this ${reason.replace(' (', ', ')}">date unknown</button>`;
  }

  return {
    aircraft, category, dateUnknown, link, marks, operator, person, pic, place, preflight, project, projectOfDay,
  };
})();
