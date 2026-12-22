// Change… of the ticked entries.
function fillBulkMenus() {
  const opts = '<option value="__keep__">Keep</option><option value="">From log / none</option>'
    + people.map(p => `<option value="${p.id}">${esc(p.display_name)}</option>`).join('');
  ['bulkPic', 'bulkPac', 'bulkGcs'].forEach(id => { if ($(id)) $(id).innerHTML = opts; });
  const addable = projects.filter(p => !p.archived && me && (me.is_admin || p.can_add));
  if ($('bulkProject')) {
    $('bulkProject').innerHTML = '<option value="__keep__">Keep</option><option value="">No project</option>'
      + addable.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  }
}
const logMode = () => pickedLogs().length > 0 && !pickedFlights().length;
function openBulk() {
  const n = pickedFlights().length, logs = pickedLogs().length;
  $('bulkWhat').textContent = logMode() ? `${logs} ticked ${logs === 1 ? 'log' : 'logs'} without flights: only the project applies.`
    : `${n} ticked ${n === 1 ? 'entry' : 'entries'}; fields left on Keep stay as they are.`;
  for (const id of ['bulkPic', 'bulkPac', 'bulkGcs', 'bulkPlace', 'bulkPreflight']) $(id).closest('label').style.display = logMode() ? 'none' : '';
  $('bulkError').textContent = '';
  ['bulkProject', 'bulkPic', 'bulkPac', 'bulkGcs', 'bulkPlace', 'bulkPreflight'].forEach(id => { $(id).value = '__keep__'; });
  $('bulkDialog').showModal();
  if (!placeChoices && !logMode()) fillPlaces();
}
// The locations this person may choose (all for administrators, else those of the Locations page), loaded once.
let placeChoices = null;
async function fillPlaces() {
  placeChoices = await fetch('/api/flights/location-choices').then(r => r.ok ? r.json() : {places: []}).then(d => d.places);
  const keep = $('bulkPlace').value;
  $('bulkPlace').innerHTML = '<option value="__keep__">Keep</option><option value="">From GPS / project default</option>'
    + placeChoices.map(p => `<option value="${p.id}">${esc(p.name)}${p.indoor ? ' (indoor)' : ''}</option>`).join('');
  $('bulkPlace').value = keep || '__keep__';
}
async function applyBulk() {
  if (logMode()) {  // a log's project (PUT /api/logs/<id>/project, administrators)
    if ($('bulkProject').value === '__keep__') { $('bulkError').textContent = 'Choose a project.'; return; }
    for (const l of pickedLogs()) {
      const r = await fetch(`/api/logs/${l.id}/project`, {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({project_id: $('bulkProject').value ? +$('bulkProject').value : null})});
      if (!r.ok) { $('bulkError').textContent = ((await r.json().catch(() => ({}))).error) || 'Could not save the project'; return; }
    }
    $('bulkDialog').close();
    $('bulkMsg').textContent = 'Saved.';
    loadFlights();
    return;
  }
  const ids = [...selected];
  if (!ids.length) { $('bulkError').textContent = 'Tick the flights you want to change.'; return; }
  const body = {};
  [['bulkPic', 'pic_user_id'], ['bulkPac', 'pac_user_id'], ['bulkGcs', 'gcs_user_id']].forEach(([id, key]) => {
    const v = $(id).value;
    if (v !== '__keep__') body[key] = v ? +v : null;
  });
  if ($('bulkPreflight').value !== '__keep__') body.preflight = $('bulkPreflight').value === '1';
  if ($('bulkPlace').value !== '__keep__') body.place_id = $('bulkPlace').value ? +$('bulkPlace').value : null;
  const projectV = $('bulkProject').value;
  const changeProject = projectV !== '__keep__';
  if (!Object.keys(body).length && !changeProject) {
    $('bulkError').textContent = 'Choose a project, PIC, PAC, GCS, location or pre-flight inspection.';
    return;
  }
  if (changeProject) {
    body.project_id = projectV ? +projectV : null;
  }
  if (!await updateRecords(ids, body, $('bulkError'))) return;
  $('bulkDialog').close();
  $('bulkMsg').textContent = 'Saved.';
  ['bulkProject', 'bulkPic', 'bulkPac', 'bulkGcs', 'bulkPlace', 'bulkPreflight'].forEach(id => { $(id).value = '__keep__'; });
  loadFlights();
}
// The project of entries (a row or a day): a paper record through the records API, a logged flight (all its
// recordings) through its own project route, as before. Stops at the first refusal and says why.
async function setProjects(list, value, out) {
  for (const f of list) {
    if (f.manual_id) {
      if (!await updateRecords([`paper:${f.manual_id}`], {project_id: +value}, out)) return false;
      continue;
    }
    for (const fid of [...new Set([f.flight_id, ...(f.sources || []).map(s => s.flight_id)])]) {
      const r = await fetch('/api/flights/' + fid + '/project', {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({project_id: value ? +value : null})});
      if (!r.ok) { out.textContent = ((await r.json().catch(() => ({}))).error) || 'Could not save the project'; return false; }
    }
  }
  return true;
}
