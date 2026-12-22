const hasLicence = u => ((u.qualifications && u.qualifications.items) || []).some(item => item.status === 'approved');
// The rows: the people this viewer may open, plus (for a supervisor) the people they supervise who share no project.
function directoryUsers() {
  const ids = new Set(people.users.map(u => u.id));
  return [...people.users, ...profileList.filter(x => !x.self && !ids.has(x.id))
    .map(x => ({id: x.id, username: x.username, display_name: x.name, has_logs: true, aliases: []}))];
}
const currentQuals = u => ((u.qualifications && u.qualifications.items) || []).filter(q => q.status === 'approved' && !q.expired);
const shownPeople = () => directoryUsers().filter(u => (!u.is_external || $('showExternal').checked)
  && (!$('onlyWithFlights').checked || u.has_logs || hasLicence(u) || u.id === selectedPerson));
// "Active" when the account can sign in: TU Delft SSO linked (also a local account that later signed in with SSO)
// and/or a local password.
function activeAccountLabel(u) {
  if (!u.is_active || u.is_external) return '';
  const ways = [u.has_sso ? 'TU Delft SSO' : '', u.has_password && !u.password_ended ? 'Local' : ''].filter(Boolean);
  return ways.length ? 'Active · ' + ways.join(' + ') : '';
}
function qualBits(q) {
  if (!q) return '';
  const bit = (item) => {
    const {category: label, valid_from: start, valid_until: until, expired: dead} = item;
    if (!label) return '';
    const when = [item.type_description || '', item.number ? `Number ${item.number}` : '', start ? `from ${start.slice(0, 10)}` : '',
      until ? `until ${until.slice(0, 10)}` : ''].filter(Boolean).join(' · ');
    const attrs = `class="chip${dead ? ' warn' : ''}"${when ? ` title="${esc(when)}"` : ''}`;
    const labelText = `${esc(label)}${dead ? ' expired' : ''}`;
    return `<span ${attrs}>${labelText}</span>`;
  };
  return q.items.filter(item => item.status === 'approved' && !item.expired)
    .map(bit).join('');
}

function matchingPeople(query) {
  query = query.trim().toLocaleLowerCase();
  if (!query) return shownPeople();
  const hit = values => values.some(v => v && String(v).toLocaleLowerCase().includes(query));
  // Also the profile text the viewer may see: role, department, research / work, number and projects (not supervisors: searching a supervisor's name should find them, not everyone they supervise).
  return shownPeople().filter(u => hit(nameValues(u)) || hit([...['role', 'dept', 'work', 'number'].map(k => profileValue(k, u)),
    ...(profileOf(u)?.projects || []).map(p => p.name)]));
}
const nameValues = u => [u.display_name, u.username, u.email, ...(u.aliases || [])];
// Whether the search matches the person themself rather than only their profile; those come first.
function nameMatch(u, query) {
  query = query.trim().toLocaleLowerCase();
  return !!query && nameValues(u).some(v => v && v.toLocaleLowerCase().includes(query));
}

// "Admin · TU Delft SSO", "External", "No password" …: how the person signs in (administrators only).
function signInText(u) {
  if (u.is_external) return 'External';
  if (!u.is_active) return 'Account disabled';
  const ways = [u.has_sso || u.provider === 'saml' ? 'TU Delft SSO' : '', u.has_password && !u.password_ended ? 'Local' : ''].filter(Boolean);
  return [u.is_admin ? 'Admin' : '', ways.join(' + ') || (u.password_ended ? 'Password ended' : 'No password')].filter(Boolean).join(' · ');
}
