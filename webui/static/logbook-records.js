// Changing entries: hide, restore, same flight.
async function updateRecords(ids, changes, out = $('bulkMsg')) {
  try {
    const r = await fetch('/api/logbook/records', {method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({record_keys: ids, ...changes})});
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Could not save');
    return true;
  } catch (error) { out.textContent = error.message; return false; }
}
// Ticked entries are one flight (#35): logged recordings are joined; one ticked paper record is linked to them.
async function sameFlight() {
  const ids = [...selected], papers = ids.filter(id => id.startsWith('paper:')).map(id => +id.slice(6));
  const flightIds = ids.filter(id => id.startsWith('log:')).map(id => +id.slice(4));
  const entries = new Set(flights.filter(f => crewIds(f).some(id => selected.has(id))).map(f => f.record_key));
  if (papers.length > 1 || !flightIds.length || entries.size < 2) {
    $('bulkMsg').textContent = 'Tick two or more entries of one flight: logged flights and at most one paper record.'; return;
  }
  if (!confirm('Mark the ticked entries as one flight? It then counts once. This can be undone from the expanded entry.')) return;
  const [url, body] = papers.length ? ['/api/links', {record_id: papers[0], flight_ids: flightIds, same: true}]
    : ['/api/sources/links', {flight_ids: flightIds, same: true}];
  const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (!r.ok) { $('bulkMsg').textContent = (await r.json().catch(() => ({}))).error || 'Could not save.'; return; }
  if (papers.length && entries.size > 2)  // several logged entries plus a paper record: join the logs too
    await fetch('/api/sources/links', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({flight_ids: flightIds, same: true})});
  selected.clear();
  $('bulkMsg').textContent = 'Marked as one flight.';
  loadFlights();
}
async function setHidden(hidden) {
  const ids = [...selected];
  if (!ids.length) { $('bulkMsg').textContent = 'Tick the records you want to change.'; return; }
  if (!confirm(hidden
    ? 'Hide the selected entries from the logbook and totals? Source logs and attachments are kept. You can restore these entries using Hidden records only.'
    : 'Restore the selected entries to the logbook and totals?')) return;
  if (!await updateRecords(ids, {hidden})) return;
  selected.clear();
  $('bulkMsg').textContent = hidden ? 'Selected entries hidden.' : 'Selected entries restored.';
  loadFlights();
}
