// The profiles of the people (accounts/profiles.py): loading them, and what the table, Supervision and the download
// ask about one. A profile entry is {id, name, username, self, missing, projects, profile: {role, end_date, ...}}.
// From people-state.js: PeopleState, $. From people-page.js: PeoplePage. From the theme: Times.
window.PeopleProfiles = (() => {
  const state = PeopleState;
  const INDEFINITE = '9999';  // sorts after every end date
  const SOON_MONTHS = 3;
  let index = {profiles: null, byId: null};  // the profiles by person, made again when they are loaded again

  async function load() {
    try {
      const data = await state.request('/api/profiles');
      state.profiles = data.people;
      state.roleOrder = data.roles || [];
    } catch (error) {
      state.profiles = [];
    }
    $('supervisionSearch').value = state.urlParam('p_sq');
    $('supervisionEnded').checked = state.urlParam('p_ended') === '1';
    PeoplePage.render();
  }

  // ---- One person

  function profileOf(user) {
    if (index.profiles !== state.profiles) {
      index = {profiles: state.profiles, byId: new Map(state.profiles.map(entry => [entry.id, entry]))};
    }
    return index.byId.get(user.id);
  }

  // Role and department: of the profile when the viewer sees it, else from the directory (everyone gets those two)
  const roleOf = user => (profileOf(user)?.profile || user).role || '';
  const deptOf = user => (profileOf(user)?.profile || user).department || '';

  const supervisorName = supervisor => supervisor.name + (supervisor.id ? '' : ' (ext.)');
  const supervisorsText = profile => (profile?.supervisors || []).map(supervisorName).join(', ');

  // The value a profile column is sorted and searched by; '' without a profile
  function profileValue(column, user) {
    if (column === 'role') return roleOf(user);
    if (column === 'dept') return deptOf(user);
    const profile = profileOf(user)?.profile;
    if (!profile) return '';
    const values = {
      sup: supervisorsText(profile),
      end: profile.indefinite ? INDEFINITE : profile.end_date,
      number: profile.number,
      work: profile.work,
      confirmed: profile.updated_at,
    };
    return values[column] || '';
  }

  // ---- Order

  // Roles sort in the order of Profile options (dragged there), not alphabetically; unknown roles after, by name
  function roleRank(role) {
    const name = String(role || '').toLowerCase();
    const rank = state.roleOrder.findIndex(known => known.toLowerCase() === name);
    return rank < 0 ? state.roleOrder.length : rank;
  }

  const byRole = (a, b) => roleRank(a) - roleRank(b) || String(a || '').localeCompare(String(b || ''));

  // Within a role: the furthest expected end first (Indefinite furthest, no date last)
  const endKey = profile => profile?.indefinite ? INDEFINITE : profile?.end_date || '';
  const byEndDesc = (a, b) => endKey(b).localeCompare(endKey(a));

  // ---- Status

  const today = () => Times.today();

  function soonDay() {
    const date = new Date();
    date.setMonth(date.getMonth() + SOON_MONTHS);
    return Times.date(date);
  }

  // By the end date alone: 'ended', 'soon' or ''; also for profiles that miss other fields
  function endStatus({profile}) {
    if (!profile || profile.indefinite || !profile.end_date) return '';
    if (profile.end_date < today()) return 'ended';
    return profile.end_date <= soonDay() ? 'soon' : '';
  }

  function profileStatus(entry) {
    const {missing, profile} = entry;
    // An end date that passed counts as missing on the server; here that is 'ended'
    const missesOnlyPastEnd = missing.length === 1 && missing[0] === 'end_date' && profile?.end_date;
    return missing.length && !missesOnlyPastEnd ? 'missing' : endStatus(entry);
  }

  return {
    byEndDesc, byRole, deptOf, endStatus, load, profileOf, profileStatus, profileValue, roleOf, supervisorsText, today,
  };
})();
