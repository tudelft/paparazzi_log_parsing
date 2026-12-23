// Drone zones (uas_zones.py): an administrator imports the government's ED-318 or ED-269 JSON file; it replaces the zones in use.
async function openZones() {
  const d = await UasZones.load(true);
  $('zonesNow').innerHTML = d.info ? `In use: <b>${esc(d.info.title)}</b> (${d.info.count} zones), imported ${esc(Times.date(d.info.uploaded_at))}${d.info.uploaded_by ? ' by ' + esc(d.info.uploaded_by) : ''}.`
    : 'No drone zones are imported yet.';
  $('zonesRemove').hidden = !d.info;
  $('zonesFile').value = ''; $('zonesError').textContent = '';
  $('zonesDialog').showModal();
}
async function importZones() {
  const f = $('zonesFile').files[0];
  if (!f) { $('zonesError').textContent = 'Choose the zone file first.'; return; }
  const fd = new FormData();
  fd.append('file', f);
  const r = await fetch('/api/admin/uas-zones', {method: 'POST', body: fd}).catch(e => ({ok: false, json: async () => ({error: e.message})}));
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { $('zonesError').textContent = d.error || 'Import failed'; return; }
  location.reload();  // draw the new zones
}
async function removeZones() {
  const r = await fetch('/api/admin/uas-zones', {method: 'DELETE'});
  if (!r.ok) { $('zonesError').textContent = 'Could not remove the zones'; return; }
  location.reload();
}
