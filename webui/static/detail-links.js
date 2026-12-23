// Links to the other item pages.
// Links to the other overview pages; names that are not linked to anything stay plain text.
const link = (kind, id, text) => id != null ? `<a href="/${kind}/${id}">${esc(text)}</a>` : esc(text);
const aircraftLink = f => link('aircraft', f.drone_id, f.aircraft || 'Unknown');
const projectLink = f => f.project_id != null ? link('projects', f.project_id, f.project_name || '?') : '<span class="mute">No project</span>';
const placeLink = (name, short, id, lat, lon) => name
  ? (short ? `<span title="${esc(name)}">${link('locations', id, short)}</span>` : link('locations', id, name))
  : lat != null ? `<span class="mute">${lat.toFixed(4)}, ${lon.toFixed(4)}</span>` : '';
const personLink = (f, role) => {
  const u = f[role + '_user'];
  if (u) return link('people', u.id, u.display_name);
  return f[role] ? `${esc(f[role])} <span class="mute" title="Not linked to a user">?</span>` : '';
};
