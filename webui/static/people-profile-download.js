// Download profiles (CSV): the people in the table now (search and filters), with their profile fields.
function downloadProfiles() {
  const admin = !!me.is_admin;
  const head = ['Name', 'Username', 'Role', 'Department', 'Department group', 'Research / work', 'Supervisors', 'Expected end', ...(admin ? ['Number'] : []), 'Projects', 'Status', 'Last confirmed'];
  const csv = v => /[",\n]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? '');
  const lines = lastDirectoryRows.map(profileOf).filter(Boolean).map(x => { const p = x.profile || {};
    return [x.name, x.username, p.role, p.department, p.department_group, p.work, supervisorText(p), p.indefinite ? 'Indefinite' : p.end_date,
      ...(admin ? [p.number] : []), x.projects.map(pr => pr.name).join('; '), profileStatus(x), Times.date(p.updated_at)].map(csv).join(','); });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([[head.join(','), ...lines].join('\n') + '\n'], {type: 'text/csv'}));
  a.download = `profiles-${today()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
