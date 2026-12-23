// Import CSV… in Manage ▾ (administrators): adds circles, and updates the places with the same name.
// From locations-state.js: $. From locations-page.js, once the page runs: LocationsPage. From the theme: esc.
window.LocationsImport = (() => {
  const ACTIONS = {create: 'New', update: 'Update', unchanged: 'Unchanged'};

  function show(message, error = '') {
    $('importPlacesMsg').textContent = message;
    $('importPlacesError').textContent = error;
  }

  // Another file has to be checked first
  function clearPreview() {
    $('importPlaces').hidden = true;
    $('placesPreview').innerHTML = '';
  }

  function open() {
    $('placesCsv').value = '';
    clearPreview();
    show('');
    $('importPlacesDialog').showModal();
  }

  function rowHtml({line, name, action, warning, indoor, shape}) {
    const warningHtml = warning ? `<br><span class="dialog-error">${esc(warning)}</span>` : '';
    const center = shape.center.map(degrees => degrees.toFixed(5)).join(', ');
    return `<tr>
      <td>${line}</td>
      <td>${esc(name)}</td>
      <td>${ACTIONS[action]}${warningHtml}</td>
      <td>${indoor ? 'Indoors' : 'Outdoors'}</td>
      <td class="mute">${center}, ${Math.round(shape.radius_m)} m</td>
    </tr>`;
  }

  function tableHtml(rows) {
    return `<table>
      <thead><tr><th>Row</th><th>Place</th><th>Action</th><th>Type</th><th>Circle</th></tr></thead>
      <tbody>${rows.map(rowHtml).join('')}</tbody>
    </table>`;
  }

  function offerImport({created, updated}) {
    const changes = created + updated;
    $('importPlaces').textContent = `Import ${changes} place${changes === 1 ? '' : 's'}`;
    $('importPlaces').hidden = !changes;
    show(changes ? '' : 'Nothing to change.');
  }

  async function showImported({created, updated, unchanged}) {
    $('importPlaces').hidden = true;
    show(`Added ${created}, updated ${updated}, unchanged ${unchanged}.`);
    $('placesCsv').value = '';
    await LocationsPage.load();
  }

  // Another file was chosen, or the dialog opened again, while this one was being checked
  const isOutdated = (file, isPreview) => isPreview && $('placesCsv').files[0] !== file;

  async function upload(file, isPreview) {
    const form = new FormData();
    form.append('file', file);
    if (isPreview) form.append('preview', '1');  // the server writes nothing
    const response = await fetch('/api/admin/places/import', {method: 'POST', body: form});
    const answer = await response.json().catch(() => ({}));
    if (isOutdated(file, isPreview)) return;
    if (!response.ok) {
      $('importPlacesError').textContent = answer.error || 'Import failed';
      $('importPlaces').hidden = true;
      return;
    }
    $('placesPreview').innerHTML = tableHtml(answer.rows);
    if (isPreview) offerImport(answer);
    else await showImported(answer);
  }

  async function send(isPreview) {
    const file = $('placesCsv').files[0];
    show('', file ? '' : 'Choose a CSV file first.');
    if (!file) return;
    try {
      await upload(file, isPreview);
    } catch (error) {
      if (isOutdated(file, isPreview)) return;
      $('importPlacesError').textContent = `Import failed: ${error.message}`;
    }
  }

  return {
    check: () => send(true),
    clearPreview,
    open,
    submit: () => send(false),
  };
})();
