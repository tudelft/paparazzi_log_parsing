// Edit log: the project (administrators) and, for a log without a confirmed date, its calendar date. Only what changed
// is sent.
// From logs-state.js: LogsState, $. From logs-list.js: LogsList. From the theme: esc.
window.LogsEditDialog = (() => {
  const state = LogsState;

  const canEditDate = log => !!log.can_edit_date && (!log.date_ok || !!log.date_override || !!log.date_estimated);
  const canEdit = log => log.can_edit_project || canEditDate(log);

  function projectOptions(log) {
    const option = project => {
      const selected = project.id === log.project_id ? ' selected' : '';
      return `<option value="${project.id}"${selected}>${esc(project.name)}</option>`;
    };
    const choices = state.projects.filter(project => !project.archived || project.id === log.project_id);
    return '<option value="">No project</option>' + choices.map(option).join('');
  }

  async function send(url, body) {
    const response = await state.sendJson('PUT', url, body);
    if (!response.ok) throw new Error(await state.refusal(response, 'Could not save'));
  }

  async function sendChanges(log, project, date) {
    if (log.can_edit_project && String(log.project_id ?? '') !== project) {
      await send(`/api/logs/${log.id}/project`, {project_id: project ? Number(project) : null});
    }
    if (canEditDate(log) && (log.date_override || '') !== date) {
      await send(`/api/logs/${log.id}/date`, {date_override: date || null});
    }
  }

  async function save(log) {
    const {project, date} = $('editLogForm');
    try {
      await sendChanges(log, project.value, date.value);
    } catch (error) {
      $('editLogError').textContent = error.message;
      return;
    }
    $('editLogDialog').close();
    state.openLogs.add(log.id);
    LogsList.refresh();
  }

  // focus: 'date' starts in the date, when it can be changed
  function open(log, focus) {
    const form = $('editLogForm');
    $('editLogTitle').textContent = `Edit log ${log.id}`;
    $('editLogProjectRow').hidden = !log.can_edit_project;
    form.project.innerHTML = projectOptions(log);
    $('editLogDateRow').hidden = !canEditDate(log);
    form.date.value = log.date_override || '';
    $('editLogDateHint').textContent = 'Empty: no date entered by hand. The time of day from the log is kept.';
    $('editLogError').textContent = '';
    form.onsubmit = event => {
      event.preventDefault();
      save(log);
    };
    $('editLogDialog').showModal();
    const startsInDate = !log.can_edit_project || (focus === 'date' && canEditDate(log));
    (startsInDate ? form.date : form.project).focus();
  }

  return {canEdit, open};
})();
