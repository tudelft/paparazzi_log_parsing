// Edit log: the project (admins) and, for a log without a confirmed date, its calendar date; only changes are sent.
const logDetails = new Map();
function openEditLog(id, focus) {
  const l = logDetails.get(id);
  if (!l) return;
  const f = $('editLogForm'), dateRow = !!(l.can_edit_date && (!l.date_ok || l.date_override || l.date_estimated));
  $('editLogTitle').textContent = 'Edit log ' + id;
  $('editLogProjectRow').hidden = !l.can_edit_project;
  f.project.innerHTML = '<option value="">No project</option>' + projects.filter(p => !p.archived || p.id === l.project_id).map(p => `<option value="${p.id}"${p.id === l.project_id ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  $('editLogDateRow').hidden = !dateRow;
  f.date.value = l.date_override || '';
  $('editLogDateHint').textContent = 'Empty: no date entered by hand. The time of day from the log is kept.';
  $('editLogError').textContent = '';
  f.onsubmit = async event => {
    event.preventDefault();
    const send = async (url, body) => {
      const r = await fetch(url, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not save');
    };
    try {
      if (l.can_edit_project && String(l.project_id ?? '') !== f.project.value)
        await send('/api/logs/' + id + '/project', {project_id: f.project.value ? +f.project.value : null});
      if (dateRow && (l.date_override || '') !== f.date.value)
        await send('/api/logs/' + id + '/date', {date_override: f.date.value || null});
    } catch (error) { $('editLogError').textContent = error.message; return; }
    $('editLogDialog').close();
    expanded.add(id);
    refresh();
  };
  $('editLogDialog').showModal();
  ((focus === 'date' && dateRow) || !l.can_edit_project ? f.date : f.project).focus();
}
document.addEventListener('click', e => {
  const v = e.target.closest('[data-edit-log]');
  if (v && !e.target.closest('a, button')) { e.stopPropagation(); openEditLog(+v.dataset.editLog, v.dataset.editField); }
});
