// Import profiles from a CSV (admins): a preview first, then Import writes them when no row has an error.
function openProfileImport() {
  $('profileImportFile').value = '';
  ['profileImportError', 'profileImportStatus', 'profileImportPreview'].forEach(id => { $(id).textContent = ''; });
  $('profileImportCommit').hidden = true;
  $('profileImportDialog').showModal();
}
function profileTemplate() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['username,role,department,supervisors,end_date,number,work\n'], {type: 'text/csv'}));
  a.download = 'profiles-template.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function previewProfileImport(apply = false) {
  const file = $('profileImportFile').files[0];
  $('profileImportError').textContent = '';
  if (!file) return;
  try {
    const d = await adminApi('/api/admin/profiles/import', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({csv: await file.text(), apply})});
    const label = {new: 'new profile', update: 'filled in', unchanged: 'nothing to fill in'};
    $('profileImportPreview').innerHTML = `<table class="profiles-table"><thead><tr><th>Line</th><th>Person</th><th>Result</th>
      <th>Fills in</th></tr></thead><tbody>${d.rows.map(r => `<tr><td>${r.line}</td>
      <td title="${esc(r.username)}">${esc(r.name || r.username || '—')}</td>
      <td>${r.error ? `<span class="chip warn">${esc(r.error)}</span>` : esc(label[r.status])}</td>
      <td>${esc((r.changes || []).join(', '))}${r.outside_limits
        ? `<div><span class="chip warn" title="Kept as an administrator's choice; the person is not asked to change it">Outside the role's limits</span> <span class="mute">${esc(r.outside_limits)}</span></div>` : ''}${(r.still_missing || []).length
        ? `<div class="mute">still empty: ${esc(r.still_missing.join(', '))}</div>` : ''}</td></tr>`).join('')}</tbody></table>`;
    $('profileImportCommit').hidden = d.applied || d.errors > 0 || !d.changed;
    $('profileImportStatus').textContent = d.applied ? `Imported: ${d.changed} profile${d.changed === 1 ? '' : 's'} filled in.`
      : d.errors ? `${d.errors} row${d.errors === 1 ? '' : 's'} with errors; fix the file and choose it again.`
      : d.changed ? `${d.changed} profile${d.changed === 1 ? '' : 's'} to fill in.` : 'Nothing to fill in.';
    if (d.applied) loadProfileList();
  } catch (error) { $('profileImportError').textContent = error.message; }
}
