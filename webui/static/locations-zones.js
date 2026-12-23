// Drone zones… in Manage ▾ (administrators): imports the government's file (ED-318 or ED-269 JSON, uas_zones.py),
// which replaces the zones in use.
// From locations-state.js: $. From uas_zones.js: UasZones. From the theme: esc, Times.
window.LocationsZones = (() => {
  const ZONES_URL = '/api/admin/uas-zones';

  const showError = text => {
    $('zonesError').textContent = text;
  };

  function inUseHtml(info) {
    if (!info) return 'No drone zones are imported yet.';
    const person = info.uploaded_by ? ` by ${esc(info.uploaded_by)}` : '';
    const imported = `imported ${esc(Times.date(info.uploaded_at))}${person}`;
    return `In use: <b>${esc(info.title)}</b> (${info.count} zones), ${imported}.`;
  }

  async function open() {
    const {info, isFailed} = await UasZones.load(true);
    $('zonesNow').innerHTML = isFailed ? '' : inUseHtml(info);
    $('zonesRemove').hidden = !info;
    $('zonesFile').value = '';
    showError(isFailed ? 'Could not read which drone zones are in use.' : '');
    $('zonesDialog').showModal();
  }

  // '' when the server took the file
  async function uploadError(file) {
    const form = new FormData();
    form.append('file', file);
    try {
      const response = await fetch(ZONES_URL, {method: 'POST', body: form});
      const answer = await response.json().catch(() => ({}));
      return response.ok ? '' : answer.error || 'Import failed';
    } catch (error) {
      return error.message || 'Import failed';
    }
  }

  async function submit() {
    const file = $('zonesFile').files[0];
    const error = file ? await uploadError(file) : 'Choose the zone file first.';
    if (error) showError(error);
    else location.reload();  // draws the new zones
  }

  async function remove() {
    const response = await fetch(ZONES_URL, {method: 'DELETE'});
    if (response.ok) location.reload();
    else showError('Could not remove the zones');
  }

  return {open, remove, submit};
})();
