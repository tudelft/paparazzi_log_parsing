function openImport() {
  $('placesCsv').value = ''; $('placesPreview').innerHTML = ''; $('importPlaces').hidden = true;
  $('importPlacesError').textContent = $('importPlacesMsg').textContent = '';
  $('importPlacesDialog').showModal();
}
// Check first (preview=1 writes nothing), then import the same file.
async function importPlaces(preview) {
  const f = $('placesCsv').files[0];
  $('importPlacesError').textContent = $('importPlacesMsg').textContent = '';
  if (!f) { $('importPlacesError').textContent = 'Choose a CSV file first.'; return; }
  const fd = new FormData();
  fd.append('file', f);
  if (preview) fd.append('preview', '1');
  try {
    const r = await fetch('/api/admin/places/import', {method: 'POST', body: fd});
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('importPlacesError').textContent = d.error || 'Import failed'; $('importPlaces').hidden = true; return; }
    const label = {create: 'New', update: 'Update', unchanged: 'Unchanged'};
    $('placesPreview').innerHTML = `<table><thead><tr><th>Row</th><th>Place</th><th>Action</th><th>Type</th><th>Circle</th></tr></thead><tbody>${d.rows.map(row => `<tr>
      <td>${row.line}</td><td>${esc(row.name)}</td><td>${label[row.action]}${row.warning ? `<br><span class="dialog-error">${esc(row.warning)}</span>` : ''}</td>
      <td>${row.indoor ? 'Indoors' : 'Outdoors'}</td><td class="mute">${row.shape.center.map(v => v.toFixed(5)).join(', ')}, ${Math.round(row.shape.radius_m)} m</td></tr>`).join('')}</tbody></table>`;
    const changes = d.created + d.updated;
    if (preview) {
      $('importPlaces').textContent = `Import ${changes} place${changes === 1 ? '' : 's'}`;
      $('importPlaces').hidden = !changes;
      $('importPlacesMsg').textContent = changes ? '' : 'Nothing to change.';
    } else {
      $('importPlaces').hidden = true;
      $('importPlacesMsg').textContent = `Added ${d.created}, updated ${d.updated}, unchanged ${d.unchanged}.`;
      $('placesCsv').value = '';
      await loadPlaces();
    }
  } catch (error) { $('importPlacesError').textContent = 'Import failed: ' + error.message; }
}
