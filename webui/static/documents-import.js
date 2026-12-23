let importToken = null;
function openImport() {
  importToken = null;
  $('importFile').value = '';
  ['importError', 'importStatus', 'importPreview'].forEach(id => { $(id).textContent = ''; });
  $('importCommit').hidden = true;
  $('importDialog').showModal();
}
async function importApi(url, options) {
  const r = await fetch(url, options);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.statusText);
  return d;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
async function previewImport() {
  importToken = null;
  ['importError', 'importStatus', 'importPreview'].forEach(id => { $(id).textContent = ''; });
  $('importCommit').hidden = true;
  const file = $('importFile').files[0];
  if (!file) { $('importError').textContent = 'Choose a ZIP first.'; return; }
  const body = new FormData();
  body.append('file', file);
  $('importStatus').textContent = 'Checking…';
  try {
    const d = await importApi('/api/admin/documents/import', {method: 'POST', body});
    importToken = d.token;
    const plan = `${d.added} new, ${d.replaced} to replace, ${d.skipped} unchanged`
      + (d.new_groups ? `, ${plural(d.new_groups, 'new group', 'new groups')}` : '');
    $('importStatus').textContent = d.errors ? `${plan}; ${d.errors} with errors.` : `${plan}.`;
    $('importCommit').hidden = !d.can_commit;
    const outcome = {add: 'New', replace: 'Replace', skip: 'Unchanged'};
    const cell = (text, cls = '') => `<td class="${cls}" title="${esc(text)}">${esc(text)}</td>`;
    $('importPreview').innerHTML = `<table><thead><tr><th class="c-line">Line</th><th class="c-title">Title</th><th>Group</th><th class="c-valid">Valid</th><th class="c-limits">Limits</th><th class="c-file">File</th><th class="c-out"></th></tr></thead><tbody>
      ${d.rows.map(r => {
        const valid = [r.valid_from, r.valid_until].some(Boolean) ? `${r.valid_from || '…'} – ${r.valid_until || '…'}` : '';
        const limits = [r.admin_only === true ? 'Administrators' : '', r.qualification, r.roles].filter(Boolean).join(' · ');
        const changes = r.outcome === 'replace' && r.changes.length ? ` (${r.changes.join(', ')})` : '';
        const removes = r.removes && r.removes.length ? ` · removes limit: ${r.removes.join(', ')}` : '';
        const result = r.error || outcome[r.outcome] + changes + removes + (r.warning ? ` · ${r.warning}` : '');
        return `<tr><td class="c-line">${r.line}</td><td title="${esc(r.description ? `${r.title}: ${r.description}` : r.title)}">${esc(r.title)}</td>
        <td title="${esc(r.group || 'General')}">${esc(r.group || 'General')}${r.new_group && !r.error ? ' <span class="chip">New</span>' : ''}</td>
        ${cell(valid, 'mono')}${cell(limits, 'c-limits')}<td class="mono c-file" title="${esc(r.path ? `${r.file} → ${r.path}` : r.file)}">${esc(r.file)}</td>
        <td title="${esc(result)}"${r.error ? ' class="dialog-error"' : removes ? ' class="warn"' : ''}>${esc(result)}</td></tr>`;
      }).join('')}</tbody></table>`;
  } catch (error) { $('importError').textContent = error.message; $('importStatus').textContent = ''; }
}
async function commitImport() {
  if (!importToken) { $('importError').textContent = 'Preview the ZIP first.'; return; }
  $('importError').textContent = '';
  $('importStatus').textContent = 'Importing…';
  $('importCommit').disabled = true;
  try {
    const d = await importApi('/api/admin/documents/import/commit', {method: 'POST',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({token: importToken})});
    $('importStatus').textContent = `Added ${d.added}, replaced ${d.replaced}, ${d.skipped} unchanged.`
      + (d.new_groups ? ` Added ${plural(d.new_groups, 'group', 'groups')}.` : '');
    $('importCommit').hidden = true;
    importToken = null;
    await load();
  } catch (error) {
    $('importError').textContent = error.message;
    $('importStatus').textContent = '';
  } finally {
    $('importCommit').disabled = false;
  }
}
