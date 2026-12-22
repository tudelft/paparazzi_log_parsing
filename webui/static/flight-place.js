// Where the flight took off and landed, for the Overview; the texts about its location for Edit flight.
// From flight-*.js: D.
window.FlightPlace = (() => {
  const HELP = 'Where this flight took off and landed in the logbook, on the location pages and for the weather. '
    + 'Empty: from GPS, or without GPS the project\'s default location. The GPS track, distance and charts stay as '
    + 'logged; a local position without GPS (motion capture, simulation) is drawn from the centre of this location, '
    + 'without rotation.';
  // A location set on the flight replaces the GPS one; without GPS the project's default location applies
  const CHOSEN_TIP = {
    flight: 'Location set by hand (Edit flight)',
    project: 'No GPS: the default location of the project',
  };
  const OTHER_END = {takeoff: 'landing', landing: 'takeoff'};

  // The location the flight has when none is set on it
  function defaultText() {
    if (D.entry.location_gps) return 'From GPS';
    const ofProject = D.location?.project_place;
    return ofProject ? `Project default: ${ofProject.name}` : 'None (no GPS)';
  }

  const coordinates = (lat, lon, digits) => `${lat.toFixed(digits)}, ${lon.toFixed(digits)}`;

  // The coordinates and altitude, on hover over the name
  function tipAttribute(end) {
    const {location} = D.entry[end] || {};
    if (location) {
      const altitude = location.alt_m != null ? ` · ${location.alt_m} m` : '';
      return ` title="${esc(coordinates(location.lat, location.lon, 6) + altitude)}"`;
    }
    const lat = D.entry[end + '_lat'];
    return lat != null ? ` title="${coordinates(lat, D.entry[end + '_lon'], 6)}"` : '';
  }

  function nameHtml(end, tip) {
    const name = D.entry[end + '_place'];
    const id = D.entry[end + '_place_id'];
    return id != null ? `<a href="/locations/${id}"${tip}>${esc(name)}</a>` : `<span${tip}>${esc(name)}</span>`;
  }

  function placeHtml(end) {
    const hasName = !!D.entry[end + '_place'];
    const chosenTip = CHOSEN_TIP[D.entry.location_source];
    if (chosenTip) return `<span class="chosen-place" title="${chosenTip}">${hasName ? nameHtml(end, '') : ''}</span>`;
    if (hasName) return nameHtml(end, tipAttribute(end));
    const lat = D.entry[end + '_lat'];
    return lat != null ? coordinates(lat, D.entry[end + '_lon'], 5) : '';
  }

  // end: 'takeoff' or 'landing'
  function html(end) {
    const inferred = D.entry[end + '_location_inferred']
      ? ` <span class="mute">(location inferred from ${OTHER_END[end]})</span>` : '';
    return placeHtml(end) + inferred;
  }

  return {HELP, defaultText, html};
})();
