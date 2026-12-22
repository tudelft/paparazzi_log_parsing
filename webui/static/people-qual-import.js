// The Import qualifications (ZIP) dialog (administrators): Preview shows what the manifest would do, Import and
// approve does it.
// From people-state.js: PeopleState, $. From people-page.js: PeoplePage. From the theme: esc.
window.PeopleQualImport = (() => {
  const {counted} = PeopleState;
  const OUTCOMES = {current: 'Current', archive: 'Archive', skip: 'Skip', person: 'Person only'};
  let token = null;  // of the previewed file; null: none that can be imported

  const showError = text => {
    $('qualImportError').textContent = text;
  };
  const showStatus = text => {
    $('qualImportStatus').textContent = text;
  };

  // ---- Preview

  function outcomeHtml(row) {
    if (row.error) return `<span class="dialog-error">${esc(row.error)}</span>`;
    return esc(OUTCOMES[row.outcome] + (row.warning ? ` · ${row.warning}` : ''));
  }

  function rowHtml(row) {
    const newPerson = row.new_person && !row.error ? ' <span class="chip">New user</span>' : '';
    const newType = row.new_type && !row.error ? ' <span class="chip">New type</span>' : '';
    return `<tr>
        <td>${row.line}</td>
        <td>${esc(row.person_name || row.person)}${newPerson}</td>
        <td>${esc(row.category || row.type)}${newType}</td>
        <td class="mono">${esc(row.valid_from || '')}</td>
        <td class="mono">${esc(row.valid_until || '')}</td>
        <td class="mono">${esc(row.file || '')}</td>
        <td>${outcomeHtml(row)}</td>
      </tr>`;
  }

  function planText(data) {
    const parts = [`${data.current} current`, `${data.archived} archive`, `${data.skipped} already recorded`];
    if (data.new_people) parts.push(counted(data.new_people, 'new person', 'new people'));
    if (data.new_types) parts.push(counted(data.new_types, 'new type'));
    return parts.join(', ') + (data.errors ? `; ${data.errors} with errors.` : '.');
  }

  function clearPreview() {
    token = null;
    showError('');
    showStatus('');
    $('qualImportCommit').hidden = true;
    $('qualImportPreview').innerHTML = '';
  }

  async function preview() {
    clearPreview();
    const file = $('qualImportFile').files[0];
    if (!file) {
      showError('Choose a ZIP or CSV first.');
      return;
    }
    const body = new FormData();
    body.append('file', file);
    try {
      const data = await PeopleState.request('/api/admin/qualifications/import', {method: 'POST', body});
      token = data.token;
      showStatus(planText(data));
      $('qualImportCommit').hidden = !data.can_commit;
      $('qualImportPreview').innerHTML = `<table>
        <thead><tr><th>Line</th><th>Person</th><th>Type</th>
          <th>From</th><th>Until</th><th>File</th><th></th></tr></thead>
        <tbody>${(data.rows || []).map(rowHtml).join('')}</tbody></table>`;
    } catch (error) {
      showError(error.message);
    }
  }

  // ---- Import

  function resultText(data) {
    const people = data.new_people ? ` Added ${counted(data.new_people, 'new person', 'new people')}.` : '';
    const types = data.new_types ? ` Added ${counted(data.new_types, 'new type')}.` : '';
    return `Imported ${data.current} current and ${data.archived} archived; ${data.skipped} already recorded.`
      + people + types;
  }

  async function commit() {
    if (!token) {
      showError('Preview the ZIP first.');
      return;
    }
    showError('');
    showStatus('Importing…');
    $('qualImportCommit').disabled = true;
    try {
      const url = '/api/admin/qualifications/import/commit';
      showStatus(resultText(await PeopleState.request(url, PeopleState.jsonRequest('POST', {token}))));
      $('qualImportCommit').hidden = true;
      token = null;
      await PeoplePage.load();
    } catch (error) {
      showError(error.message);
      showStatus('');
    } finally {
      $('qualImportCommit').disabled = false;
    }
  }

  return {commit, open: () => $('qualImportDialog').showModal(), preview};
})();
