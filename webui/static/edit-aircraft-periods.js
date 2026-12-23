// The project history in the Edit aircraft dialog (administrators): one row per period.
window.EditAircraftPeriods = (() => {
  const $ = id => document.getElementById(id);

  function projectOptions(projects, selectedId) {
    const offered = projects.filter(project => !project.archived || project.id === selectedId);
    const options = offered.map(project =>
      `<option value="${project.id}"${project.id === selectedId ? ' selected' : ''}>${esc(project.name)}</option>`);
    return '<option value="">No project</option>' + options.join('');
  }

  const rowHtml = (period, projects) => `<div class="period">
    <select class="p-proj" aria-label="Project">${projectOptions(projects, period.project_id)}</select>
    <input type="date" class="p-from" value="${esc(period.start_date || '')}" aria-label="From"
      title="From — leave empty on the first period for all earlier flights">
    <input type="date" class="p-until" value="${esc(period.end_date || '')}" aria-label="Until"
      title="Until — leave empty if this is the current project">
    <button type="button" class="sec" title="Remove this period" aria-label="Remove this period"
      data-remove-period>×</button></div>`;

  // Without periods: its default project from the day it was bought
  function periodsOf(aircraft) {
    if ((aircraft.projects || []).length) return aircraft.projects;
    const boughtOn = (aircraft.bought_on || '').slice(0, 10);
    return [{project_id: aircraft.default_project_id, start_date: boughtOn, end_date: ''}];
  }

  function fieldHtml(aircraft, projects) {
    const periods = periodsOf(aircraft);
    return EditFrame.foldHtml('Project history', `· ${periods.length} period${periods.length === 1 ? '' : 's'}`, `
    <div class="field wide" data-field="periods">
    <span>From empty on the first period: all earlier flights; Until empty: current</span>
    <div class="periods" id="editPeriods">
      ${periods.map(period => rowHtml(period, projects)).join('')}</div>
    <div><button type="button" class="sec" id="addPeriod">Add period</button></div>
    <span class="field-error" data-error="periods"></span></div>`);
  }

  // Shows these periods instead, as given by read()
  function write(periods, projects) {
    $('editPeriods').innerHTML = periods.map(period => rowHtml(period, projects)).join('');
  }

  function attach(projects) {
    $('addPeriod').onclick = () => $('editPeriods').insertAdjacentHTML('beforeend', rowHtml({}, projects));
    $('editPeriods').onclick = event => {
      if (event.target.closest('[data-remove-period]')) event.target.closest('.period').remove();
    };
  }

  function readRow(row) {
    const project = row.querySelector('.p-proj').value;
    return {
      project_id: project ? Number(project) : null,
      start_date: row.querySelector('.p-from').value || null,
      end_date: row.querySelector('.p-until').value || null,
    };
  }

  // The periods as filled in, without empty rows
  const read = () => [...$('editPeriods').querySelectorAll('.period')].map(readRow)
    .filter(period => period.project_id || period.start_date || period.end_date);

  function focus() {
    EditFrame.unfoldAround($('editPeriods'));
    $('editPeriods')?.querySelector('select')?.focus();
  }

  return {attach, fieldHtml, focus, read, write};
})();
