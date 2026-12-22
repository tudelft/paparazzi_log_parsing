// The small dialog of one action.
async function setLogDate(logId, value, out) {
  const r = await fetch('/api/logs/' + logId + '/date', {method: 'PUT', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({date_override: value || null})});
  if (!r.ok) { out.textContent = ((await r.json().catch(() => ({}))).error) || 'Could not save the date'; return false; }
  return true;
}
// One small dialog (the date of an undated log): fields, then Save runs the action and reloads the logbook.
function actDialog(title, what, fields, save, extra, saveLabel = 'Save') {
  $('actTitle').textContent = title;
  $('actSave').textContent = saveLabel;
  $('actWhat').textContent = what;
  $('actFields').innerHTML = fields;
  $('actError').textContent = '';
  $('actExtra').hidden = !extra;
  if (extra) {
    $('actExtra').textContent = extra[0];
    $('actExtra').onclick = async () => { if (await extra[1]($('actError'))) { $('actDialog').close(); loadFlights(); } };
  }
  $('actForm').onsubmit = async event => {
    event.preventDefault();
    $('actSave').disabled = true;
    try { if (await save($('actError'))) { $('actDialog').close(); loadFlights(); } }
    finally { $('actSave').disabled = false; }
  };
  $('actDialog').showModal();
  $('actFields').querySelector('select, input')?.focus();
}
const describe = list => list.length === 1
  ? `${list[0].aircraft || 'Entry'}, ${whenDay(list[0]) || 'date unknown'}${fmtHm(list[0].takeoff_utc) ? ' ' + fmtHm(list[0].takeoff_utc) : ''}`
  : `${list.length} flights of ${list[0].aircraft || 'this aircraft'} on ${whenDay(list[0])}`;
// "date unknown" chip of an undated log: set the date it was flown on
function setDateDialog(key) {
  const f = flights.find(x => x.record_key === key) || noFlightLogs.find(x => x.record_key === key);
  if (!f) return;
  actDialog('Set date', `${describe([f])} · this log has no usable calendar date`,
    `<label class="field">Date flown<input type="date" name="date" value="${esc(f.date_override || '')}" required></label>`,
    out => setLogDate(f.log_id, $('actFields').querySelector('[name=date]').value, out));
}
