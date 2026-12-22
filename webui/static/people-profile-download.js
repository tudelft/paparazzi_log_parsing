// Download profiles (CSV): the people in the table now (search and filters), with their profile fields.
// From people-state.js: PeopleState. From people-profiles.js: PeopleProfiles. From people-table.js: PeopleTable.
// From the theme: Times.
window.PeopleProfileDownload = (() => {
  // Heading and value of each column, from a profile entry (people-profiles.js) and its profile
  const COLUMNS = [
    ['Name', entry => entry.name],
    ['Username', entry => entry.username],
    ['Role', (entry, profile) => profile.role],
    ['Department', (entry, profile) => profile.department],
    ['Department group', (entry, profile) => profile.department_group],
    ['Research / work', (entry, profile) => profile.work],
    ['Supervisors', (entry, profile) => PeopleProfiles.supervisorsText(profile)],
    ['Expected end', (entry, profile) => profile.indefinite ? 'Indefinite' : profile.end_date],
    ['Number', (entry, profile) => profile.number],
    ['Projects', entry => entry.projects.map(project => project.name).join('; ')],
    ['Status', entry => PeopleProfiles.profileStatus(entry)],
    ['Last confirmed', (entry, profile) => Times.date(profile.updated_at)],
  ];

  function csvField(value) {
    const text = String(value ?? '');
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function download() {
    const columns = COLUMNS.filter(([heading]) => heading !== 'Number' || PeopleState.isAdmin());
    const entries = PeopleTable.rows().map(PeopleProfiles.profileOf).filter(Boolean);
    const lines = [
      columns.map(([heading]) => heading),
      ...entries.map(entry => columns.map(([, valueOf]) => csvField(valueOf(entry, entry.profile || {})))),
    ];
    const text = lines.map(fields => fields.join(',') + '\n').join('');
    PeopleState.downloadCsv(text, `profiles-${PeopleProfiles.today()}.csv`);
  }

  return {download};
})();
