function openImport() {
  $('importAircraftError').textContent = $('importMsg').textContent = '';
  $('importAircraftDialog').showModal();
}
async function importCsv() {
  const f = $('csv').files[0];
  if (!f) { $('importMsg').textContent = 'Choose a CSV file first.'; return; }
  const fd = new FormData();
  fd.append('file', f);
  $('importMsg').textContent = 'Importing…';
  $('importAircraftError').textContent = '';
  try {
    const r = await fetch('/api/admin/drones/import', {method: 'POST', body: fd});
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('importAircraftError').textContent = d.error || 'Import failed'; $('importMsg').textContent = ''; return; }
    $('importAircraftError').textContent = (d.errors || []).join(' · ');
    $('importMsg').textContent = `Added ${d.created}, updated ${d.updated}` + (d.skipped ? `, skipped ${d.skipped}` : '');
    $('csv').value = '';
    await load();
  } catch (error) { $('importAircraftError').textContent = 'Import failed: ' + error.message; $('importMsg').textContent = ''; }
}
