// Links to the pages of other items, as HTML; a name that is not linked to an item stays plain text.
// From the theme: esc.
window.DetailLinks = (() => {
  // kind: 'people', 'aircraft', 'projects' or 'locations'
  const item = (kind, id, name) => id != null ? `<a href="/${kind}/${id}">${esc(name)}</a>` : esc(name);

  const aircraft = flight => item('aircraft', flight.drone_id, flight.aircraft || 'Unknown');

  // row: a flight or a log
  function project(row) {
    if (row.project_id == null) return '<span class="mute">No project</span>';
    return item('projects', row.project_id, row.project_name || '?');
  }

  // The short name when there is one, with the full name on hover; without a name the coordinates
  function place(name, shortName, id, lat, lon) {
    if (name && shortName) return `<span title="${esc(name)}">${item('locations', id, shortName)}</span>`;
    if (name) return item('locations', id, name);
    if (lat == null) return '';
    return `<span class="mute">${lat.toFixed(4)}, ${lon.toFixed(4)}</span>`;
  }

  // role: 'pic', 'pac' or 'gcs'
  function person(flight, role) {
    const user = flight[`${role}_user`];
    if (user) return item('people', user.id, user.display_name);
    if (!flight[role]) return '';
    return `${esc(flight[role])} <span class="mute" title="Not linked to a user">?</span>`;
  }

  return {aircraft, item, person, place, project};
})();
