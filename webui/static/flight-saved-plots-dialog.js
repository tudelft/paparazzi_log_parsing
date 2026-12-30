// The dialogs of saved plots and sets: "Save plot…" of a chart, "Save all charts as a set…" (both also to change
// one) and "Manage…" (the list).
// From flight-*.js: flightId, Charts, SavedPlots, Series, SeriesFilter.
window.SavedPlotsDialog = (() => {
  // What to save. {charts} of a set. Of a chart: {series}, its kind, if any, and its keys; {allSeries}, also those
  // without values in this flight, to replace a plot with. {}: only the name and default change.
  let content = {};
  let edited = null;  // the plot or set that is changed; null: a new one
  let isSet = false;

  // ---- Saving or changing one

  function openForm(name, isDefault) {
    const what = isSet ? 'set' : 'plot';
    $('plotTitle').textContent = edited && !content.series ? `Edit saved ${what}` : `Save ${what}`;
    $('plotSave').textContent = edited && content.series ? 'Replace' : 'Save';
    $('plotDefaultHint').textContent = isSet
      ? 'In place of the standard charts and the default plots. The default set before it is then only a choice.'
      : 'Without this it is only a choice in Saved plots.';
    $('plotReplaceRow').hidden = !isSet || !edited;
    $('plotReplace').checked = false;
    $('plotName').value = name;
    $('plotDefault').checked = isDefault;
    $('plotError').textContent = '';
    $('plotFilters').textContent = content.series ? filtersText() : '';
    $('plotFilters').hidden = !$('plotFilters').textContent;
    $('plotRemoved').textContent = edited && content.series ? removedText() : '';
    $('plotRemoved').hidden = !$('plotRemoved').textContent;
    if (!$('plotDialog').open) $('plotDialog').showModal();
    $('plotName').focus();
  }

  // savedId: the saved plot that the chart was opened from, which it then replaces
  function save({series, allSeries, savedId}, name) {
    const plots = SavedPlots.all().filter(plot => plot.can_edit);
    const optionHtml = plot => `<option value="${plot.id}">Replace ${esc(plot.name)} (${esc(plot.label)})</option>`;
    openNew({series, allSeries}, name.slice(0, $('plotName').maxLength));
    $('plotAsRow').hidden = !plots.length;
    $('plotAs').innerHTML = `<option value="">A new plot</option>${plots.map(optionHtml).join('')}`;
    $('plotAs').onchange = () => chooseReplaced(plots, name);
    if (!plots.some(plot => plot.id === savedId)) return;
    $('plotAs').value = savedId;
    chooseReplaced(plots, name);
  }

  function chooseReplaced(plots, name) {
    edited = plots.find(plot => plot.id === Number($('plotAs').value)) || null;
    setTargets(edited ? [edited] : SavedPlots.allTargets());
    openForm(edited?.name ?? name.slice(0, $('plotName').maxLength), edited?.is_default ?? false);
  }

  function filtersText() {
    const filtered = Series.split(content.series).keys.map(key => Series.all[key]).filter(series => series?.filter);
    const texts = filtered.map(({label, filter}) => `${label} · ${SeriesFilter.longText(filter)}`);
    return texts.length ? `Saved with it: ${texts.join(', ')}` : '';
  }

  // A chart opened without the lines that this log lacks would drop them from the plot
  function removedText() {
    const keys = Series.split(content.allSeries).keys.map(SeriesFilter.baseOf);
    const {keys: old, names} = Series.split(edited.series);
    const removed = old.filter(key => !keys.includes(SeriesFilter.baseOf(key)))
      .map(key => names[key] || Series.all[key]?.label || SeriesFilter.baseOf(key).replace('msg:', ''));
    return removed.length ? `No longer in the plot: ${removed.join(', ')}` : '';
  }

  const saveSet = () => openNew({charts: Charts.toSet()}, '');

  function openNew(toSave, name) {
    content = toSave;
    isSet = toSave.charts != null;
    edited = null;
    $('plotAsRow').hidden = true;
    setTargets(SavedPlots.allTargets());
    openForm(name, false);
  }

  function edit(saved) {
    edited = saved;
    content = {};
    $('plotAsRow').hidden = true;
    isSet = saved.charts != null;
    setTargets([saved]);
    openForm(saved.name, saved.is_default);
  }

  function setTargets(targets) {
    $('plotTarget').innerHTML = targets.map(targetHtml).join('');
    $('plotTarget').disabled = edited != null;
  }

  function targetHtml({project_id: projectId, drone_id: droneId, label}) {
    return `<option data-project="${projectId ?? ''}" data-drone="${droneId ?? ''}">${esc(label)}</option>`;
  }

  function send() {
    const {project, drone} = $('plotTarget').selectedOptions[0].dataset;
    const body = {
      name: $('plotName').value,
      is_default: $('plotDefault').checked,
    };
    if (edited) {
      if (isSet && $('plotReplace').checked) body.charts = Charts.toSet();
      if (content.series) body.series = content.allSeries;
      return request(urlOf(edited), 'PUT', body);
    }
    const {series, charts} = content;
    Object.assign(body, {series, charts, project_id: Number(project) || null, drone_id: Number(drone) || null});
    return request(`/api/flights/${flightId}/${isSet ? 'plot-sets' : 'plots'}`, 'POST', body);
  }

  const urlOf = saved => `/api/${saved.charts ? 'flight-plot-sets' : 'flight-plots'}/${saved.id}`;

  function request(url, method, body) {
    return api(url, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  }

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
