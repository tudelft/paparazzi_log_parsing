// The rows of the approval queue, one per waiting item.
// From people-queue-state.js: PeopleQueueState. From people-queue-kinds.js: PeopleQueueKinds.
// From people-queue-panel.js: PeopleQueuePanel. From the theme: esc, Times.
// The buttons call PeopleQueue, PeopleQueueDecide and PeopleDialog.
window.PeopleQueueRows = (() => {
  const queue = PeopleQueueState;
  const kinds = PeopleQueueKinds;
  const DAY_MS = 864e5;

  // "Today 14:05", "Yesterday", "5 days ago", "3 Mar 2026"
  function whenText(time) {
    if (!time) return '';
    const midnight = day => new Date(day + 'T00:00:00Z');
    const days = Math.round((midnight(Times.today()) - midnight(Times.date(time))) / DAY_MS);
    if (days <= 0) return 'Today ' + Times.time(time);
    if (days === 1) return 'Yesterday';
    if (days < 30) return days + ' days ago';
    return Times.format(time, {day: 'numeric', month: 'short', year: 'numeric'});
  }

  // ---- The Details column

  function trainingDetails(item) {
    return [
      item.score && 'Score ' + item.score,
      item.briefed_by && 'briefed by ' + item.briefed_by,
      item.access_answer && 'Already has access: ' + (item.access_answer === 'yes' ? 'Yes' : 'No'),
      item.extension_end && 'access extension until ' + kinds.dayText(item.extension_end),
    ];
  }

  function certificateDetails(item) {
    return [
      item.number && 'No. ' + item.number,
      item.valid_until && 'until ' + item.valid_until,
      !item.has_evidence && item.evidence_label,
    ];
  }

  function detailsText(item) {
    const module = kinds.moduleOf(item.kind);
    if (module) return module.details(item);
    if (kinds.isExtension(item)) return [kinds.untilText(item), item.note].filter(Boolean).join(' · ');
    const details = kinds.isTraining(item) ? trainingDetails(item) : certificateDetails(item);
    return details.filter(Boolean).join(' · ');
  }

  function detailsHtml(item) {
    const error = queue.errors.get(item.id);
    if (error) return `<span class="aq-ell aq-err" title="${esc(error)}">${esc(error)}</span>`;
    const isSubmission = !kinds.moduleOf(item.kind) && !kinds.isExtension(item);
    if (isSubmission && !item.can_approve) {
      return `<span class="aq-ell aq-warn" title="${esc(item.blocked_reason)}">⚠ ${esc(item.blocked_reason)}</span>`;
    }
    const text = detailsText(item);
    return `<span class="aq-ell aq-small" title="${esc(text)}">${esc(text)}</span>`;
  }

  // ---- The other columns

  // The name, then role and supervisor in small grey; research / work in the tooltip
  function personHtml(item) {
    const {person, role, department, supervisors, work} = item;
    const small = [role, supervisors && 'sup. ' + supervisors].filter(Boolean).join(' · ');
    const title = [person, role, department, supervisors && 'Supervisor: ' + supervisors, work];
    return `<span class="aq-ell" title="${esc(title.filter(Boolean).join('\n'))}">`
      + `<span class="aq-person">${esc(person)}</span>`
      + (small ? ` <span class="aq-small">· ${esc(small)}</span>` : '')
      + '</span>';
  }

  function whatHtml(item) {
    const grant = kinds.grantOf(item);
    const title = [kinds.titleOf(item), grant && 'Grants: ' + grant, item.type_description].filter(Boolean).join('\n');
    const kind = kinds.kindOf(item);
    return `<span class="aq-ell aq-what" title="${esc(title)}">`
      + `<span class="aq-kind ${kind}">${kinds.labelOf(kind)}</span>${esc(kinds.titleOf(item))}`
      + (grant ? ` <span class="aq-small">→ grants ${esc(grant)}</span>` : '')
      + '</span>';
  }

  function checkboxHtml(item) {
    const checked = queue.selected.has(item.id) ? 'checked' : '';
    const disabled = item.can_approve ? '' : `disabled title="${esc(item.blocked_reason)}"`;
    return `<span><input type="checkbox" aria-label="Select ${esc(item.person)}" ${checked} ${disabled}
      onchange="PeopleQueue.select(${item.id}, this.checked)"></span>`;
  }

  function caretHtml(item) {
    const isOpen = queue.openId === item.id;
    return `<button type="button" class="aq-caret" aria-expanded="${isOpen}" aria-controls="aqOpen${item.id}"
      aria-label="${isOpen ? 'Close' : 'Open'} details"
      onclick="PeopleQueue.toggleOpen(${item.id})">${isOpen ? '▾' : '▸'}</button>`;
  }

  function actionsHtml(item) {
    if (item.served && !item.can_approve) {
      return `<a class="aq-link" href="${esc(item.href)}" title="${esc(item.blocked_reason)}">Open</a>`;
    }
    const edit = `PeopleDialog.select(${item.user_id}, 'qualifications')`;
    const first = item.can_approve
      ? `<button type="button" onclick="PeopleQueueDecide.approve([${item.id}])">Approve</button>`
      : `<button type="button" class="sec" onclick="${edit}">Edit</button>`;
    return first
      + `<button type="button" class="aq-reject" onclick="PeopleQueueDecide.reject(${item.id})">Reject</button>`;
  }

  function rowHtml(item, isTabStop) {
    const classes = (queue.selected.has(item.id) ? ' selected' : '') + (item.can_approve ? '' : ' blocked');
    const submitted = PeopleQueuePanel.exactTime(item.submitted_at);
    return `<div class="aq-row${classes}" role="listitem" tabindex="${isTabStop ? 0 : -1}" data-id="${item.id}">
        ${checkboxHtml(item)}
        ${caretHtml(item)}
        ${personHtml(item)}
        ${whatHtml(item)}
        ${detailsHtml(item)}
        <span class="aq-small" title="${esc(submitted)}">${esc(whenText(item.submitted_at))}</span>
        <span class="aq-acts">${actionsHtml(item)}</span>
      </div>${queue.openId === item.id ? PeopleQueuePanel.waitingHtml(item) : ''}`;
  }

  function headHtml(items) {
    const selectable = items.filter(item => item.can_approve);
    const isAllSelected = selectable.length && selectable.every(item => queue.selected.has(item.id));
    return `<div class="aq-row aq-head">
      <span><input type="checkbox" aria-label="Select all that can be approved" ${isAllSelected ? 'checked' : ''}
        ${selectable.length ? '' : 'disabled'} onchange="PeopleQueue.selectAll(this.checked)"></span>
      <span></span><span>Person</span><span>What</span><span>Details</span><span>Submitted</span><span></span></div>`;
  }

  function tableHtml(items) {
    const tabStopId = queue.focusId || items[0].id;
    return `<div class="aq" id="aqTable" role="list">
      ${headHtml(items)}
      ${items.map(item => rowHtml(item, item.id === tabStopId)).join('')}</div>`;
  }

  return {tableHtml, whenText};
})();
