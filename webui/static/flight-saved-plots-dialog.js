// The dialogs of saved plots: "Save plot…" of a chart (also to change one) and "Manage saved plots…" (the list).
// From flight-*.js: flightId, SavedPlots.
window.SavedPlotsDialog = (() => {
  let series = [];  // of the chart to save: its kind, if any, and its keys
  let edited = null;  // the plot that is changed; null: a new one

  // ---- Saving or changing one

  function openForm(name, isDefault, isMembersOnly) {
    $('plotTitle').textContent = edited ? 'Edit saved plot' : 'Save plot';
    $('plotName').value = name;
    $('plotDefault').checked = isDefault;
    $('plotMembersOnly').checked = isMembersOnly;
    $('plotError').textContent = '';
    showLimits();
    $('plotDialog').showModal();
    $('plotName').focus();
  }

  function save(spec, name) {
    series = spec;
    edited = null;
    setTargets(SavedPlots.allTargets());
    openForm(name.slice(0, $('plotName').maxLength), false, false);
  }

  function edit(plot) {
    edited = plot;
    setTargets([plot]);
    openForm(plot.name, plot.is_default, plot.members_only);
  }

  function setTargets(targets) {
    $('plotTarget').innerHTML = targets.map(targetHtml).join('');
    $('plotTarget').disabled = edited != null;
  }

  function targetHtml({project_id: projectId, drone_id: droneId, label}) {
    return `<option data-project="${projectId ?? ''}" data-drone="${droneId ?? ''}">${esc(label)}</option>`;
  }

  // Only a project has members
  function showLimits() {
    const hasProject = $('plotTarget').selectedOptions[0].dataset.project !== '';
    $('plotMembersOnly').disabled = !hasProject;
    if (!hasProject) $('plotMembersOnly').checked = false;
    $('plotMembersHint').textContent = hasProject
      ? 'On these flights, people outside the project do not see this plot, nor its message values in other charts. '
        + 'The raw log and MATLAB export still have them.'
      : 'Only for the flights of a project: an aircraft has no members.';
  }

  function send() {
    const {project, drone} = $('plotTarget').selectedOptions[0].dataset;
    const body = {
      name: $('plotName').value,
      is_default: $('plotDefault').checked,
      members_only: $('plotMembersOnly').checked,
    };
    if (edited) return request(`/api/flight-plots/${edited.id}`, 'PUT', body);
    Object.assign(body, {series, project_id: Number(project) || null, drone_id: Number(drone) || null});
    return request(`/api/flights/${flightId}/plots`, 'POST', body);
  }

  function request(url, method, body) {
    return api(url, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  }

  $('plotTarget').onchange = showLimits;
  $('plotForm').onsubmit = async event => {
    event.preventDefault();
    $('plotSave').disabled = true;
    try {
      await send();
      $('plotDialog').close();
      await SavedPlots.load();
      renderList();
    } catch (error) {
      $('plotError').textContent = error.message;
    } finally {
      $('plotSave').disabled = false;
    }
  };

  // ---- The list

  function rowHtml(plot) {
    const notes = [plot.label, plot.is_default && 'default', plot.members_only && 'project members only'];
    return `<div class="plot-row"><div><b>${esc(plot.name)}</b><br>
      <span class="mute">${esc(notes.filter(Boolean).join(' · '))}</span></div>
      <button type="button" class="sec" data-edit="${plot.id}">Edit</button>
      <button type="button" class="sec" data-delete="${plot.id}">Delete</button></div>`;
  }

  function renderList() {
    const editable = SavedPlots.all().filter(plot => plot.can_edit);
    $('plotList').innerHTML = editable.map(rowHtml).join('')
      || '<p class="mute">No saved plots yet. Use Save plot… above a chart.</p>';
  }

  function manage() {
    $('plotListError').textContent = '';
    renderList();
    $('plotListDialog').showModal();
  }

  async function remove(plot) {
    if (!confirm(`Delete the saved plot "${plot.name}" for everyone?`)) return;
    try {
      await api(`/api/flight-plots/${plot.id}`, {method: 'DELETE'});
      await SavedPlots.load();
      renderList();
    } catch (error) {
      $('plotListError').textContent = error.message;
    }
  }

  $('plotList').onclick = event => {
    const button = event.target.closest('[data-edit], [data-delete]');
    if (!button) return;
    const plot = SavedPlots.all().find(({id}) => id === Number(button.dataset.edit || button.dataset.delete));
    if (button.dataset.edit) edit(plot);
    else remove(plot);
  };

  return {manage, save};
})();
