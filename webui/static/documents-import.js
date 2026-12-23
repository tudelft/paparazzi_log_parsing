// Manage ▾ → Import ZIP… (administrators): many documents at once, first a preview, then the import.
// From documents-state.js: $. From documents-page.js, once the page runs: DocumentsPage. From the theme: esc.
window.DocumentsImport = (() => {
  const API = '/api/admin/documents/import';

  let previewToken = null;  // of the previewed ZIP, to import that one
  let latestPreview = 0;  // only its answer counts
  let isImporting = false;

  async function request(url, options) {
    const response = await fetch(url, options);
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || response.statusText);
    return answer;
  }

  const countOf = (count, one, many) => `${count} ${count === 1 ? one : many}`;

  function reset() {
    latestPreview += 1;
    previewToken = null;
    for (const id of ['importError', 'importStatus', 'importPreview']) $(id).textContent = '';
    $('importCommit').hidden = true;
  }

  // Opened again while it imports: it still shows that
  function open() {
    if (!isImporting) {
      $('importFile').value = '';
      reset();
    }
    $('importDialog').showModal();
  }

  // Another ZIP needs its own preview
  $('importFile').onchange = reset;

  // One import at a time, and no other ZIP meanwhile
  function setImporting(isOn) {
    isImporting = isOn;
    for (const id of ['importFile', 'importCheck', 'importCommit']) $(id).disabled = isOn;
  }

  function showError(error) {
    $('importError').textContent = error.message;
    $('importStatus').textContent = '';
  }

  // ---- The preview

  const HEAD = `<tr>
    <th class="c-line">Line</th>
    <th class="c-title">Title</th>
    <th>Group</th>
    <th class="c-valid">Valid</th>
    <th class="c-limits">Limits</th>
    <th class="c-file">File</th>
    <th class="c-out"></th>
  </tr>`;
  const OUTCOMES = {add: 'New', replace: 'Replace', skip: 'Unchanged'};

  function validText({valid_from: from, valid_until: until}) {
    return from || until ? `${from || '…'} – ${until || '…'}` : '';
  }

  function limitsText(row) {
    return [row.admin_only === true ? 'Administrators' : '', row.qualification, row.roles].filter(Boolean).join(' · ');
  }

  const hasRemovedLimits = row => !!row.removes?.length;

  function outcomeText(row) {
    if (row.error) return row.error;
    const hasChanges = row.outcome === 'replace' && row.changes.length;
    const changes = hasChanges ? ` (${row.changes.join(', ')})` : '';
    const removed = hasRemovedLimits(row) ? ` · removes limit: ${row.removes.join(', ')}` : '';
    const warning = row.warning ? ` · ${row.warning}` : '';
    return OUTCOMES[row.outcome] + changes + removed + warning;
  }

  function outcomeClass(row) {
    if (row.error) return ' class="dialog-error"';
    return hasRemovedLimits(row) ? ' class="warn"' : '';
  }

  function rowHtml(row) {
    const group = esc(row.group || 'General');
    const newGroup = row.new_group && !row.error ? ' <span class="chip">New</span>' : '';
    const valid = esc(validText(row));
    const limits = esc(limitsText(row));
    const outcome = esc(outcomeText(row));
    const titleTip = row.description ? `${row.title}: ${row.description}` : row.title;
    const fileTip = row.path ? `${row.file} → ${row.path}` : row.file;
    return `<tr>
      <td class="c-line">${row.line}</td>
      <td title="${esc(titleTip)}">${esc(row.title)}</td>
      <td title="${group}">${group}${newGroup}</td>
      <td class="mono" title="${valid}">${valid}</td>
      <td class="c-limits" title="${limits}">${limits}</td>
      <td class="mono c-file" title="${esc(fileTip)}">${esc(row.file)}</td>
      <td title="${outcome}"${outcomeClass(row)}>${outcome}</td>
    </tr>`;
  }

  function planText({added, replaced, skipped, new_groups: newGroups, errors}) {
    const groups = newGroups ? `, ${countOf(newGroups, 'new group', 'new groups')}` : '';
    const plan = `${added} new, ${replaced} to replace, ${skipped} unchanged${groups}`;
    return errors ? `${plan}; ${errors} with errors.` : `${plan}.`;
  }

  function showPlan(plan) {
    previewToken = plan.token;
    $('importStatus').textContent = planText(plan);
    $('importCommit').hidden = !plan.can_commit;
    const rowsHtml = plan.rows.map(rowHtml).join('');
    $('importPreview').innerHTML = `<table><thead>${HEAD}</thead><tbody>${rowsHtml}</tbody></table>`;
  }

  async function preview() {
    reset();
    const [file] = $('importFile').files;
    if (!file) {
      $('importError').textContent = 'Choose a ZIP first.';
      return;
    }
    const body = new FormData();
    body.append('file', file);
    $('importStatus').textContent = 'Checking…';
    const thisPreview = latestPreview;
    try {
      const plan = await request(API, {method: 'POST', body});
      if (thisPreview === latestPreview) showPlan(plan);
    } catch (error) {
      if (thisPreview === latestPreview) showError(error);
    }
  }

  // ---- The import

  function resultText({added, replaced, skipped, new_groups: newGroups}) {
    const groups = newGroups ? ` Added ${countOf(newGroups, 'group', 'groups')}.` : '';
    return `Added ${added}, replaced ${replaced}, ${skipped} unchanged.${groups}`;
  }

  async function commit() {
    if (!previewToken) {
      $('importError').textContent = 'Preview the ZIP first.';
      return;
    }
    $('importError').textContent = '';
    $('importStatus').textContent = 'Importing…';
    setImporting(true);
    try {
      const result = await request(`${API}/commit`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({token: previewToken}),
      });
      $('importStatus').textContent = resultText(result);
      $('importCommit').hidden = true;
      previewToken = null;
      await DocumentsPage.load();
    } catch (error) {
      showError(error);
    } finally {
      setImporting(false);
    }
  }

  return {commit, open, preview};
})();
