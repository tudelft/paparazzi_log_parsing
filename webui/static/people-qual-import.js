let qualImportToken = null;
async function previewQualImport() {
  $('qualImportError').textContent = '';
  $('qualImportStatus').textContent = '';
  $('qualImportCommit').hidden = true;
  $('qualImportPreview').innerHTML = '';
  qualImportToken = null;
  const file = $('qualImportFile').files[0];
  if (!file) { $('qualImportError').textContent = 'Choose a ZIP or CSV first.'; return; }
  const body = new FormData();
  body.append('file', file);
  try {
    const data = await adminApi('/api/admin/qualifications/import', {method: 'POST', body});
    qualImportToken = data.token;
    const plan = `${data.current} current, ${data.archived} archive, ${data.skipped} already recorded`
      + (data.new_people ? `, ${data.new_people} new ${data.new_people === 1 ? 'person' : 'people'}` : '')
      + (data.new_types ? `, ${data.new_types} new ${data.new_types === 1 ? 'type' : 'types'}` : '');
    $('qualImportStatus').textContent = data.errors ? `${plan}; ${data.errors} with errors.` : `${plan}.`;
    $('qualImportCommit').hidden = !data.can_commit;
    $('qualImportPreview').innerHTML = `<table><thead><tr><th>Line</th><th>Person</th><th>Type</th><th>From</th><th>Until</th><th>File</th><th></th></tr></thead><tbody>
      ${(data.rows || []).map(row => `<tr>
        <td>${row.line}</td>
        <td>${esc(row.person_name || row.person)}${row.new_person && !row.error ? ' <span class="chip">New user</span>' : ''}</td>
        <td>${esc(row.category || row.type)}${row.new_type && !row.error ? ' <span class="chip">New type</span>' : ''}</td>
        <td class="mono">${esc(row.valid_from || '')}</td>
        <td class="mono">${esc(row.valid_until || '')}</td>
        <td class="mono">${esc(row.file || '')}</td>
        <td>${row.error ? `<span class="dialog-error">${esc(row.error)}</span>`
          : esc({current: 'Current', archive: 'Archive', skip: 'Skip', person: 'Person only'}[row.outcome] + (row.warning ? ` · ${row.warning}` : ''))}</td>
      </tr>`).join('')}</tbody></table>`;
  } catch (error) { $('qualImportError').textContent = error.message; }
}

async function commitQualImport() {
  if (!qualImportToken) { $('qualImportError').textContent = 'Preview the ZIP first.'; return; }
  $('qualImportError').textContent = '';
  $('qualImportStatus').textContent = 'Importing…';
  $('qualImportCommit').disabled = true;
  try {
    const data = await adminApi('/api/admin/qualifications/import/commit', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({token: qualImportToken})});
    $('qualImportStatus').textContent =
      `Imported ${data.current} current and ${data.archived} archived; ${data.skipped} already recorded.`
      + (data.new_people ? ` Added ${data.new_people} new ${data.new_people === 1 ? 'person' : 'people'}.` : '')
      + (data.new_types ? ` Added ${data.new_types} new ${data.new_types === 1 ? 'type' : 'types'}.` : '');
    $('qualImportCommit').hidden = true;
    qualImportToken = null;
    await load();
  } catch (error) {
    $('qualImportError').textContent = error.message;
    $('qualImportStatus').textContent = '';
  } finally {
    $('qualImportCommit').disabled = false;
  }
}
