// The keys of the waiting items: ↑ and ↓ move, space selects, Enter opens, A approves and R rejects.
// From people-state.js: $. From people-queue-state.js: PeopleQueueState. From people-queue.js: PeopleQueue.
// From people-queue-decide.js: PeopleQueueDecide.
(() => {
  const queue = PeopleQueueState;
  const idOf = row => Number(row.dataset.id);

  function focusOther(row, step) {
    const rows = [...document.querySelectorAll('#aqTable .aq-row[data-id]')];
    const target = rows[rows.indexOf(row) + step];
    if (!target) return false;
    rows.forEach(other => {
      other.tabIndex = -1;
    });
    target.tabIndex = 0;
    queue.focusId = idOf(target);
    target.focus();
    return true;
  }

  function toggleSelected(row) {
    const id = idOf(row);
    if (!queue.itemById(id)?.can_approve) return;
    PeopleQueue.select(id, !queue.selected.has(id));
    PeopleQueue.focusRow();
  }

  // Each gives false when it leaves the key to the browser
  const KEYS = {
    ArrowDown: row => focusOther(row, 1),
    ArrowUp: row => focusOther(row, -1),
    a: row => PeopleQueueDecide.approve([idOf(row)]),
    r: row => PeopleQueueDecide.reject(idOf(row)),
  };
  // Only on the row itself, not on its buttons and checkbox
  const ROW_KEYS = {
    ' ': toggleSelected,
    Enter: row => PeopleQueue.toggleOpen(idOf(row)),
  };

  $('approvalQueue').addEventListener('keydown', event => {
    const row = event.target.closest('.aq-row[data-id]');
    if (!row || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target.matches('input[type=search], textarea, select')) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const run = KEYS[key] || (event.target === row && ROW_KEYS[key]);
    if (run && run(row) !== false) event.preventDefault();
  });

  $('approvalQueue').addEventListener('focusin', event => {
    const row = event.target.closest('.aq-row[data-id]');
    if (row) queue.focusId = idOf(row);
  });
})();
