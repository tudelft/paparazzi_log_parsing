async function reparse(id) { await fetch(`/api/logs/${id}/reparse`, {method: 'POST'}); refresh(); }
// Within the retention period only administrators delete a log, with a reason that is kept (Audit log).
async function del(id, keptUntil) {
  const text = `Delete log ${id} and its parsed data? Flights from it disappear from the logbook.` + (keptUntil
    ? ` Its flights are kept until ${keptUntil} (retention period): hiding them in the Logbook keeps the record. To delete it anyway, give the reason; it is kept with a copy of the log's details.` : '');
  if (!await ask('Delete log', text, 'Delete log', true, !!keptUntil)) return;
  const r = await fetch('/api/logs/' + id, {method: 'DELETE', headers: {'Content-Type': 'application/json'},
    body: keptUntil ? JSON.stringify({reason: $('askReason').value.trim()}) : null});
  if (r.ok) expanded.delete(id);
  else $('status').textContent = (await r.json().catch(() => ({}))).error || 'Could not delete the log.';
  refresh();
}
async function reparseOutdated() {
  if (!await ask('Re-parse outdated', 'Re-parse every log parsed with an older parser version, and the failed ones?', 'Re-parse')) return;
  await fetch('/api/reparse-outdated', {method: 'POST'});
  refresh();
}
async function reparseUnknownDates() {
  if (!await ask('Re-parse unknown dates', 'Re-parse completed logs with unknown dates, even with the current parser version? Confirmed and estimated dates are left unchanged.', 'Re-parse')) return;
  const button = $('reparseUnknownDates');
  button.disabled = true;
  try {
    const r = await fetch('/api/reparse-unknown-dates', {method: 'POST'});
    const result = await r.json();
    if (!r.ok) throw new Error(result.error || 'Could not queue logs');
    ask('Re-parse unknown dates', `Queued ${result.queued.length} logs with unknown dates.`);
    refresh();
  } catch (error) {
    ask('Re-parse unknown dates', `Could not re-parse unknown dates: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}
