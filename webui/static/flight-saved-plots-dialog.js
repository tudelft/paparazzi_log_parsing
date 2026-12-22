// The dialogs of saved plots and sets: "Save plot…" of a chart, "Save all charts as a set…" (both also to change
// one) and "Manage…" (the list).
// From flight-*.js: flightId, Charts, SavedPlots.
window.SavedPlotsDialog = (() => {
  let content = {};  // what to save: {series} of a chart (its kind, if any, and its keys) or {charts} of a set
  let edited = null;  // the plot or set that is changed; null: a new one
  let isSet = false;

  // ---- Saving or changing one

  function openForm(name, isDefault, isMembersOnly) {
    const what = isSet ? 'set' : 'plot';
    $('plotTitle').textContent = edited ? `Edit saved ${what}` : `Save ${what}`;
    $('plotDefaultHint').textContent = isSet
      ? 'In place of the standard charts and the default plots. The default set before it is then only a choice.'
      : 'Without this it is only a choice in Saved plots.';
    $('plotReplaceRow').hidden = !isSet || !edited;
    $('plotReplace').checked = false;
    $('plotName').value = name;
    $('plotDefault').checked = isDefault;
    $('plotMembersOnly').checked = isMembersOnly;
    $('plotError').textContent = '';
    showLimits();
    $('plotDialog').showModal();
    $('plotName').focus();
  }

  function save(spec, name) {
    openNew({series: spec}, name.slice(0, $('plotName').maxLength));
  }

  const saveSet = () => openNew({charts: Charts.toSet()}, '');

  function openNew(toSave, name) {
    content = toSave;
    isSet = toSave.charts != null;
    edited = null;
    setTargets(SavedPlots.allTargets());
    openForm(name, false, false);
  }

  function edit(saved) {
    edited = saved;
    isSet = saved.charts != null;
    setTargets([saved]);
    openForm(saved.name, saved.is_default, saved.members_only);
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
      ? 'On these flights, people outside the project do not see this, nor its message values in other charts. '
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
    if (edited) {
      if (isSet && $('plotReplace').checked) body.charts = Charts.toSet();
      return request(urlOf(edited), 'PUT', body);
    }
    Object.assign(body, content, {project_id: Number(project) || null, drone_id: Number(drone) || null});
    return request(`/api/flights/${flightId}/${isSet ? 'plot-sets' : 'plots'}`, 'POST', body);
  }

  const urlOf = saved => `/api/${saved.charts ? 'flight-plot-sets' : 'flight-plots'}/${saved.id}`;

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

  function rowHtml(saved, i) {
    const count = saved.charts?.length;
    const notes = [
      count && `${count} chart${count === 1 ? '' : 's'}`,
      saved.label,
      saved.is_default && 'default',
      saved.members_only && 'project members only',
    ];
    return `<div class="plot-row"><div><b>${esc(saved.name)}</b><br>
      <span class="mute">${esc(notes.filter(Boolean).join(' · '))}</span></div>
      <button type="button" class="sec" data-edit="${i}">Edit</button>
      <button type="button" class="sec" data-delete="${i}">Delete</button></div>`;
  }

  const editable = () => [...SavedPlots.allSets(), ...SavedPlots.all()].filter(saved => saved.can_edit);

  function renderList() {
    const rows = editable().map((saved, i) => ({saved, html: rowHtml(saved, i)}));
    const part = (heading, found) => found.length ? `<h3>${heading}</h3>${found.map(({html}) => html).join('')}` : '';
    $('plotList').innerHTML = part('Sets', rows.filter(({saved}) => saved.charts))
      + part('Plots', rows.filter(({saved}) => !saved.charts))
      || '<p class="mute">Nothing saved yet. Use Save plot… above a chart, or Save all charts as a set…</p>';
  }

  function manage() {
    $('plotListError').textContent = '';
    renderList();
    $('plotListDialog').showModal();
  }

  async function remove(saved) {
    if (!confirm(`Delete the saved ${saved.charts ? 'set' : 'plot'} "${saved.name}" for everyone?`)) return;
    try {
      await api(urlOf(saved), {method: 'DELETE'});
      await SavedPlots.load();
      renderList();
    } catch (error) {
      $('plotListError').textContent = error.message;
    }
  }

  $('plotList').onclick = event => {
    const button = event.target.closest('[data-edit], [data-delete]');
    if (!button) return;
    const saved = editable()[Number(button.dataset.edit ?? button.dataset.delete)];
    if (button.dataset.edit) edit(saved);
    else remove(saved);
  };

  return {manage, save, saveSet};
})();
