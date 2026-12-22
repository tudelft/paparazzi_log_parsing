// Who is in the People table: the people listed, the search, and what the table shows of their licences and sign-in.
// From people-state.js: PeopleState. From people-profiles.js: PeopleProfiles. From people-filters.js: PeopleFilters.
// From the theme: esc.
window.PeopleList = (() => {
  const state = PeopleState;
  const SEARCHED_FIELDS = ['role', 'dept', 'work', 'number'];  // of the profile, besides the projects

  // ---- Who

  // The people this viewer may open, plus (for a supervisor) the people they supervise who share no project
  function allUsers() {
    const listed = new Set(state.people.users.map(user => user.id));
    const supervised = state.profiles.filter(entry => !entry.self && !listed.has(entry.id));
    return [
      ...state.people.users,
      ...supervised.map(entry => ({
        id: entry.id, username: entry.username, display_name: entry.name, has_logs: true, aliases: [],
      })),
    ];
  }

  function isShown(user) {
    if (user.is_external && !PeopleFilters.isExternalShown()) return false;
    if (!PeopleFilters.isOnlyWithFlights()) return true;
    return user.has_logs || hasLicence(user) || user.id === state.personId;
  }

  // ---- The search

  const nameValues = user => [user.display_name, user.username, user.email, ...(user.aliases || [])];

  // Also the profile text the viewer may see. Not the supervisors: searching a supervisor's name should find them, not
  // everyone they supervise.
  const profileValues = user => [
    ...SEARCHED_FIELDS.map(field => PeopleProfiles.profileValue(field, user)),
    ...(PeopleProfiles.profileOf(user)?.projects || []).map(project => project.name),
  ];

  const cleaned = query => query.trim().toLocaleLowerCase();
  const contains = (values, text) => values.some(value => value && String(value).toLocaleLowerCase().includes(text));

  function matching(query) {
    const text = cleaned(query);
    const shown = allUsers().filter(isShown);
    if (!text) return shown;
    return shown.filter(user => contains(nameValues(user), text) || contains(profileValues(user), text));
  }

  // The search matches the person themself rather than only their profile; those come first
  function nameMatches(user, query) {
    const text = cleaned(query);
    return !!text && contains(nameValues(user), text);
  }

  // ---- Licences

  const approvedOf = user => (user.qualifications?.items || []).filter(item => item.status === 'approved');
  const hasLicence = user => approvedOf(user).length > 0;
  const currentQualifications = user => approvedOf(user).filter(item => !item.expired);

  function licenceChip(item) {
    if (!item.category) return '';
    const details = [
      item.type_description,
      item.number && `Number ${item.number}`,
      item.valid_from && `from ${item.valid_from.slice(0, 10)}`,
      item.valid_until && `until ${item.valid_until.slice(0, 10)}`,
    ].filter(Boolean).join(' · ');
    const title = details ? ` title="${esc(details)}"` : '';
    return `<span class="chip"${title}>${esc(item.category)}</span>`;
  }

  // ---- Sign-in (administrators)

  const usesSso = user => !!(user.has_sso || user.provider === 'saml');
  const hasLocalPassword = user => !!user.has_password && !user.password_ended;

  // "Admin · TU Delft SSO", "External", "No password", ...
  function signInText(user) {
    if (user.is_external) return 'External';
    if (!user.is_active) return 'Account disabled';
    const ways = [usesSso(user) && 'TU Delft SSO', hasLocalPassword(user) && 'Local'].filter(Boolean).join(' + ');
    const noWay = user.password_ended ? 'Password ended' : 'No password';
    return (user.is_admin ? 'Admin · ' : '') + (ways || noWay);
  }

  return {
    allUsers, currentQualifications, hasLocalPassword, licenceChip, matching, nameMatches, signInText, usesSso,
  };
})();
