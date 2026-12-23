function projectOptions(selected) {
  return '<option value="">No project</option>' + data.projects.filter(p => !p.archived || p.id === selected).map(p =>
    `<option value="${p.id}"${p.id === selected ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
}
function openAddAircraft() {
  if (!$('uid').value && data?.next_serial) $('uid').value = data.next_serial;
  if (!$('newManager').value && me && !me.is_external) { $('newManager').value = me.display_name; $('newManager').dataset.pid = me.id; }
  $('addAircraftError').textContent = '';
  $('addAircraftDialog').showModal();
  $('name').focus();
}
async function addDrone(ev) {
  ev.preventDefault();
  const name = $('name').value.trim();
  const unique_id = $('uid').value.trim();
  if (!name) return;
  const project = $('newProject').value;
  const body = {name, unique_id, default_project_id: project ? +project : null,
    status: $('newStatus').value, manager: $('newManager').value, current_user: $('newCurrentUser').value,
    manager_id: $('newManager').dataset.pid ? +$('newManager').dataset.pid : null,
    comments: $('newComments').value};
  try {
    const r = await fetch('/api/admin/drones', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
    if (!r.ok) { $('addAircraftError').textContent = (await r.json()).error || 'Could not add aircraft'; return; }
    $('addAircraftError').textContent = '';
    $('add').reset();
    $('newManager').dataset.pid = '';
    $('addAircraftDialog').close();
    await load();
  } catch (error) { $('addAircraftError').textContent = 'Could not add aircraft: ' + error.message; }
}
