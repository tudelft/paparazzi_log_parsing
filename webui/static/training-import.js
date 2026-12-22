// Manage ▾ › Import training: a JSON or ZIP file is checked first (preview), then imported.
// From training-state.js: TrainingState, $. From training-page.js: TrainingPage. From the theme: esc.
window.TrainingImport = (() => {
  const state = TrainingState;
  const showError = text => {
    $('importError').textContent = text;
  };

  function clearPreview() {
    $('importConfirm').hidden = true;
    $('importPreview').innerHTML = '';
    $('importMsg').textContent = '';
    showError('');
  }

  function open() {
    state.fillTypes($('importType'), null);
    $('importFile').value = '';
    $('importReplace').checked = false;
    clearPreview();
    $('importDialog').showModal();
  }

  // ---- What the file holds

  function readingText({reading_chars: length, reading_file: pdf}) {
    const parts = [length ? `${length} characters of text` : '', pdf ? `PDF ${pdf}` : ''];
    return parts.filter(Boolean).join(' · ') || 'None';
  }

  function previewHtml(found) {
    const rows = [
      ['Name', found.name, found.name],
      ['Action', found.action === 'replace' ? 'Replace existing' : 'Create'],
      ['Questions', `${found.question_count} · ${state.counted(found.image_count, 'image')}`],
      ['Reading', readingText(found)],
      ['Qualification', found.type_name || 'None'],
      ['Validity', found.valid_days ? `${found.valid_days} days` : '—'],
    ];
    const rowHtml = ([name, value, tip = '']) =>
      `<tr><th>${name}</th><td${tip && ` title="${esc(tip)}"`}>${esc(value)}</td></tr>`;
    const warning = found.warning ? `<tr><th></th><td class="dialog-error">${esc(found.warning)}</td></tr>` : '';
    return `<table><tbody>${rows.map(rowHtml).join('')}${warning}</tbody></table>`;
  }

  // ---- Check file and Import

  function formData(file, isPreview) {
    const data = new FormData();
    data.append('file', file);
    if ($('importType').value) data.append('type_id', $('importType').value);
    if ($('importReplace').checked) data.append('replace', '1');
    if (isPreview) data.append('preview', '1');
    return data;
  }

  function offerImport({action}) {
    $('importConfirm').textContent = action === 'replace' ? 'Replace questions' : 'Import training';
    $('importConfirm').hidden = false;
  }

  async function openImported({id, action}) {
    $('importConfirm').hidden = true;
    $('importMsg').textContent = action === 'replace' ? 'Questions replaced in place.' : 'Imported.';
    $('importFile').value = '';
    state.trainingId = id;
    state.saveUrl(true);
    $('importDialog').close();
    await TrainingPage.load();
    TrainingPage.show();
  }

  async function send(isPreview) {
    const file = $('importFile').files[0];
    showError('');
    $('importMsg').textContent = '';
    if (!file) {
      showError('Choose a JSON or ZIP file first.');
      return;
    }
    try {
      const response = await fetch('/api/admin/trainings/import', {method: 'POST', body: formData(file, isPreview)});
      const found = await response.json().catch(() => ({}));
      if (!response.ok) {
        showError(found.error || 'Import failed');
        $('importConfirm').hidden = true;
        return;
      }
      $('importPreview').innerHTML = previewHtml(found);
      if (isPreview) offerImport(found);
      else await openImported(found);
    } catch (error) {
      showError(`Import failed: ${error.message}`);
    }
  }

  return {check: () => send(true), clearPreview, open, run: () => send(false)};
})();
