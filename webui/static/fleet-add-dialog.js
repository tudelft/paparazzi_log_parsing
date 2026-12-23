// The Add aircraft dialog (administrators).
// From fleet-state.js: FleetState, $. From fleet-page.js: FleetPage. From the theme: esc.
window.FleetAddDialog = (() => {
  const state = FleetState;

  // The projects to choose from, after each load
  function fillProjects() {
    const projects = state.data.projects.filter(project => !project.archived);
    const options = projects.map(project => `<option value="${project.id}">${esc(project.name)}</option>`);
    $('newProject').innerHTML = '<option value="">No project</option>' + options.join('');
  }

  // Suggests the next free serial and the user as manager; what was typed before stays
  function open() {
    const {data, me} = state;
    if (!$('uid').value && data.next_serial) $('uid').value = data.next_serial;
    if (!$('newManager').value && me && !me.is_external) {
      $('newManager').value = me.display_name;
      $('newManager').dataset.pid = me.id;
    }
    $('addAircraftError').textContent = '';
    $('addAircraftDialog').showModal();
    $('name').focus();
  }

  const numberOrNull = text => text ? Number(text) : null;

  const filledIn = () => ({
    name: $('name').value.trim(),
    unique_id: $('uid').value.trim(),
    default_project_id: numberOrNull($('newProject').value),
    status: $('newStatus').value,
    manager: $('newManager').value,
    current_user: $('newCurrentUser').value,
    manager_id: numberOrNull($('newManager').dataset.pid),
    comments: $('newComments').value,
  });

  function closeEmpty() {
    $('addAircraftError').textContent = '';
    $('add').reset();
    $('newManager').dataset.pid = '';
    $('addAircraftDialog').close();
  }

  async function submit(event) {
    event.preventDefault();
    const aircraft = filledIn();
    if (!aircraft.name) return;
    try {
      const response = await state.sendJson('POST', '/api/admin/drones', aircraft);
      if (!response.ok) {
        $('addAircraftError').textContent = (await response.json()).error || 'Could not add aircraft';
        return;
      }
      closeEmpty();
      await FleetPage.load();
    } catch (error) {
      $('addAircraftError').textContent = `Could not add aircraft: ${error.message}`;
    }
  }

  return {fillProjects, open, submit};
})();
