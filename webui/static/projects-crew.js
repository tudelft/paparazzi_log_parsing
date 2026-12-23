// The operator an external person flies for.
function openCrewOperator(id) {
  const u = users.find(x => x.id === id);
  if (!u) return;
  editDialog(`Operator of ${u.display_name || u.username}`, 'External crew: their flights count under this operator unless the flight, project or location says otherwise.',
    field('operator', 'Flies for', `<select name="operator"><option value="">Not set (check)</option>${operators.map(x =>
      `<option value="${x.id}"${x.id === u.operator_id ? ' selected' : ''}>${esc(operatorLabel(x))}</option>`).join('')}</select>`), async out => {
    const value = val('operator').value;
    if (String(u.operator_id ?? '') === value) return 0;
    return await call('PUT', `/api/admin/users/${u.id}/operator`, {operator_id: value ? +value : null}, out('operator')) ? 0 : 1;
  });
}
