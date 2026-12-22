// The Import profiles (CSV) dialog (administrators): choosing a file shows a preview, Import writes the profiles when
// no row has an error.
// From people-state.js: PeopleState, $. From people-profiles.js: PeopleProfiles. From the theme: esc.
window.PeopleProfileImport = (() => {
  const {counted} = PeopleState;
  const TEMPLATE = 'username,role,department,supervisors,end_date,number,work\n';
  const RESULTS = {new: 'new profile', update: 'filled in', unchanged: 'nothing to fill in'};

  function open() {
    $('profileImportFile').value = '';
    for (const id of ['profileImportError', 'profileImportStatus', 'profileImportPreview']) $(id).textContent = '';
    $('profileImportCommit').hidden = true;
    $('profileImportDialog').showModal();
  }

  const downloadTemplate = () => PeopleState.downloadCsv(TEMPLATE, 'profiles-template.csv');

  function outsideLimitsHtml(limits) {
    if (!limits) return '';
    const title = "Kept as an administrator's choice; the person is not asked to change it";
    return `<div><span class="chip warn" title="${title}">Outside the role's limits</span>
      <span class="mute">${esc(limits)}</span></div>`;
  }

  function rowHtml(row) {
    const result = row.error ? `<span class="chip warn">${esc(row.error)}</span>` : esc(RESULTS[row.status]);
    const missing = row.still_missing?.length
      ? `<div class="mute">still empty: ${esc(row.still_missing.join(', '))}</div>`
      : '';
    return `<tr>
      <td>${row.line}</td>
      <td title="${esc(row.username)}">${esc(row.name || row.username || '—')}</td>
      <td>${result}</td>
      <td>${esc((row.changes || []).join(', '))}${outsideLimitsHtml(row.outside_limits)}${missing}</td></tr>`;
  }

  function statusText({applied, changed, errors}) {
    if (applied) return `Imported: ${counted(changed, 'profile')} filled in.`;
    if (errors) return `${counted(errors, 'row')} with errors; fix the file and choose it again.`;
    return changed ? `${counted(changed, 'profile')} to fill in.` : 'Nothing to fill in.';
  }

  async function send(isImport) {
    const file = $('profileImportFile').files[0];
    $('profileImportError').textContent = '';
    if (!file) return;
    try {
      const body = {csv: await file.text(), apply: isImport};
      const data = await PeopleState.request('/api/admin/profiles/import', PeopleState.jsonRequest('POST', body));
      $('profileImportPreview').innerHTML = `<table class="profiles-table">
        <thead><tr><th>Line</th><th>Person</th><th>Result</th><th>Fills in</th></tr></thead>
        <tbody>${data.rows.map(rowHtml).join('')}</tbody></table>`;
      $('profileImportCommit').hidden = data.applied || data.errors > 0 || !data.changed;
      $('profileImportStatus').textContent = statusText(data);
      if (data.applied) PeopleProfiles.load();
    } catch (error) {
      $('profileImportError').textContent = error.message;
    }
  }

  return {commit: () => send(true), downloadTemplate, open, preview: () => send(false)};
})();
