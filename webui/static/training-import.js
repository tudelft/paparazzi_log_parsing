// Import training.
function clearImportPreview() {
  $('importConfirm').hidden = true;
  $('importPreview').innerHTML = '';
  $('importMsg').textContent = '';
  $('importError').textContent = '';
}
function openImport() {
  fillTypes($('importType'), null);
  $('importFile').value = '';
  $('importReplace').checked = false;
  clearImportPreview();
  $('importDialog').showModal();
}
async function importTraining(preview) {
  const f = $('importFile').files[0];
  $('importError').textContent = $('importMsg').textContent = '';
  if (!f) { $('importError').textContent = 'Choose a JSON or ZIP file first.'; return; }
  const fd = new FormData();
  fd.append('file', f);
  if ($('importType').value) fd.append('type_id', $('importType').value);
  if ($('importReplace').checked) fd.append('replace', '1');
  if (preview) fd.append('preview', '1');
  try {
    const r = await fetch('/api/admin/trainings/import', {method: 'POST', body: fd});
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      $('importError').textContent = d.error || 'Import failed';
      $('importConfirm').hidden = true;
      return;
    }
    $('importPreview').innerHTML = `<table><tbody>
      <tr><th>Name</th><td title="${esc(d.name)}">${esc(d.name)}</td></tr>
      <tr><th>Action</th><td>${d.action === 'replace' ? 'Replace existing' : 'Create'}</td></tr>
      <tr><th>Questions</th><td>${d.question_count} · ${d.image_count} image${d.image_count === 1 ? '' : 's'}</td></tr>
      <tr><th>Reading</th><td>${[d.reading_chars ? d.reading_chars + ' characters of text' : '', d.reading_file ? 'PDF ' + esc(d.reading_file) : ''].filter(Boolean).join(' · ') || 'None'}</td></tr>
      <tr><th>Qualification</th><td>${esc(d.type_name || 'None')}</td></tr>
      <tr><th>Validity</th><td>${d.valid_days ? d.valid_days + ' days' : '—'}</td></tr>
      ${d.warning ? `<tr><th></th><td class="dialog-error">${esc(d.warning)}</td></tr>` : ''}
    </tbody></table>`;
    if (preview) {
      $('importConfirm').textContent = d.action === 'replace' ? 'Replace questions' : 'Import training';
      $('importConfirm').hidden = false;
      $('importMsg').textContent = '';
    } else {
      $('importConfirm').hidden = true;
      $('importMsg').textContent = d.action === 'replace' ? 'Questions replaced in place.' : 'Imported.';
      $('importFile').value = '';
      selected = d.id;
      window.viewState.save(true);
      $('importDialog').close();
      await load();
      show();
    }
  } catch (e) { $('importError').textContent = 'Import failed: ' + e.message; }
}
