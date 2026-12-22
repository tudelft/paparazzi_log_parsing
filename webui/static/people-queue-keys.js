$('approvalQueue').addEventListener('keydown', event => {
  const row = event.target.closest('.aq-row[data-id]');
  if (!row || event.target.matches('input[type=search], textarea, select') || event.altKey || event.ctrlKey || event.metaKey) return;
  const onRow = event.target === row, id = +row.dataset.id;
  const rows = [...document.querySelectorAll('#aqTable .aq-row[data-id]')], i = rows.indexOf(row);
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const to = rows[i + (key === 'ArrowDown' ? 1 : -1)];
    if (to) { event.preventDefault(); rows.forEach(r => { r.tabIndex = -1; }); to.tabIndex = 0; aqFocus = +to.dataset.id; to.focus(); }
  } else if (key === ' ' && onRow) {
    event.preventDefault();
    const s = pendingQualifications.find(x => x.id === id);
    if (s && s.can_approve) { aqToggle(id, !aqSelection.has(id)); aqFocusRow(); }
  } else if (key === 'Enter' && onRow) { event.preventDefault(); aqToggleOpen(id); }
  else if (key === 'a') { event.preventDefault(); aqApprove([id]); }
  else if (key === 'r') { event.preventDefault(); aqReject(id); }
});
$('approvalQueue').addEventListener('focusin', event => {
  const row = event.target.closest('.aq-row[data-id]');
  if (row) aqFocus = +row.dataset.id;
});
