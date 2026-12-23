function matches(d, q, status) {
  const mine = $('mineOnly').checked;
  if (mine && !(me && d.manager_id === me.id)) return false;
  if ((d.status || '') === 'Discard' && !$('showDiscarded').checked && status !== 'Discard') return false;
  if (!mine && !d.log_count && !d.record_count && $('onlyWithLogs').checked) return false;
  if (status && (d.status || '') !== status) return false;
  if (!q) return true;
  const blob = [d.name, d.unique_id, d.manager, d.current_user, d.status,
    d.inventory_project, d.default_project_name, d.comments,
    ...(d.projects || []).map(p => [p.project_name, p.start_date, p.end_date].join(' ')),
    ...(d.aliases || [])].join(' ').toLowerCase();
  return blob.includes(q);
}
