// Import CSV… in Manage ▾ (administrators): adds aircraft and updates those with a known serial.
// From fleet-state.js: $. From fleet-page.js: FleetPage.
window.FleetImportDialog = (() => {
  function show(message, error = '') {
    $('importMsg').textContent = message;
    $('importAircraftError').textContent = error;
  }

  function open() {
    show('');
    $('importAircraftDialog').showModal();
  }

  function showResult({created, updated, skipped, errors}) {
    const skippedText = skipped ? `, skipped ${skipped}` : '';
    show(`Added ${created}, updated ${updated}${skippedText}`, (errors || []).join(' · '));
  }

  async function upload(file) {
    const form = new FormData();
    form.append('file', file);
    const response = await fetch('/api/admin/drones/import', {method: 'POST', body: form});
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) {
      show('', answer.error || 'Import failed');
      return;
    }
    showResult(answer);
    $('csv').value = '';
    await FleetPage.load();
  }

  async function submit() {
    const file = $('csv').files[0];
    if (!file) {
      $('importMsg').textContent = 'Choose a CSV file first.';  // an earlier error stays
      return;
    }
    show('Importing…');
    try {
      await upload(file);
    } catch (error) {
      show('', `Import failed: ${error.message}`);
    }
  }

  return {open, submit};
})();
