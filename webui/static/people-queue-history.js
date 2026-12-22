// The Decided view of the approval queue: GET /api/admin/approval-history, a page at a time, newest decision first.
// From people-state.js: PeopleState, $. From people-queue-state.js: PeopleQueueState. From people-queue-kinds.js:
// PeopleQueueKinds. From people-queue-panel.js: PeopleQueuePanel. From people-queue-rows.js: PeopleQueueRows.
// From people-queue.js: PeopleQueue. From the theme: esc, Times, viewState.
window.PeopleQueueHistory = (() => {
  const queue = PeopleQueueState;
  const kinds = PeopleQueueKinds;
  const {exactTime} = PeopleQueuePanel;
  const OUTCOMES = {approved: 'Approved', rejected: 'Rejected'};
  let loaded = null;  // the answer, with the query and the waiting items it is of
  let lastRequest = 0;  // an answer that was overtaken by a later request is dropped

  const outcomeText = decision => OUTCOMES[decision.outcome] || 'Withdrawn';

  // Who decided it; automatic: a decision nobody took
  function deciderText(decision, automatic) {
    if (!decision.by) return automatic;
    return decision.by + (decision.by_approver ? ' (approver)' : '');
  }

  function whatText(decision) {
    const module = kinds.moduleOf(decision.kind);
    if (module) return module.what(decision);
    if (decision.kind === 'extension') return `${decision.what} · ${kinds.untilText(decision)}`;
    return decision.number ? `${decision.what} · ${decision.number}` : decision.what;
  }

  // ---- The panel of an opened decision

  function addExtension(decision, add) {
    add('Training', PeopleQueuePanel.trainingLink(decision, decision.what));
    add('New end date', esc(kinds.dayText(decision.end_date)));
    add('Previous end', esc(kinds.dayText(decision.previous_end)));
    add('Note', esc(decision.note));
  }

  function addTraining(decision, add) {
    const {trainingLink, accessAnswerText} = PeopleQueuePanel;
    add('Training', decision.training_id ? trainingLink(decision, decision.what) : esc(decision.what));
    add('Grants', esc(decision.category));
    add('Score', esc(decision.score));
    add('Briefed by', esc(decision.briefed_by));
    if (decision.access_answer) add('Access answer', accessAnswerText(decision.access_answer));
  }

  // Gives the preview of the evidence
  function addCertificate(decision, add) {
    add('Type', esc(decision.category));
    add('Number', esc(decision.number));
    const preview = PeopleQueuePanel.addEvidence(decision, add);
    add('Valid from', esc(decision.valid_from));
    add('Valid until', esc(decision.valid_until));
    return preview;
  }

  function outcomeDetails(decision) {
    if (decision.outcome !== 'approved') return outcomeText(decision);
    return 'Approved'
      + (decision.automatic ? ' (automatic)' : '')
      + (decision.replaced ? ', replaced later by a newer one' : '')
      + (decision.revoked_at ? `, revoked ${Times.date(decision.revoked_at)}: ${decision.revoke_reason}` : '');
  }

  function panelHtml(decision) {
    const {rows, add} = PeopleQueuePanel.newRows();
    const module = kinds.moduleOf(decision.kind);
    let preview = '';
    if (module) module.history(decision, add);
    else if (decision.kind === 'extension') addExtension(decision, add);
    else if (decision.kind === 'training') addTraining(decision, add);
    else preview = addCertificate(decision, add);
    add('Person', `<a href="/people/${decision.user_id}">${esc(decision.person)}</a>`);
    add(kinds.isRequested(decision.kind) ? 'Requested' : 'Submitted', esc(exactTime(decision.submitted_at)));
    add('Decided', `${esc(exactTime(decision.decided_at))} · ${esc(deciderText(decision, 'automatically'))}`);
    add('Outcome', esc(outcomeDetails(decision)));
    add(decision.rejection ? 'Reason' : 'Note', esc(decision.rejection || decision.reason));
    return PeopleQueuePanel.panelHtml(rows, {preview});
  }

  // ---- The rows

  function noteText(decision) {
    if (decision.rejection) return decision.rejection;
    if (decision.revoked_at) return `Revoked later: ${decision.revoke_reason}`;
    return decision.reason || (decision.replaced ? 'Replaced later by a newer one' : '');
  }

  function rowHtml(decision) {
    const {key, kind, outcome} = decision;
    const isOpen = queue.openKey === key;
    const asked = kinds.isRequested(kind) ? 'requested' : 'submitted';
    const times = `Decided ${exactTime(decision.decided_at)} · ${asked} ${exactTime(decision.submitted_at)}`;
    const what = whatText(decision);
    const decider = deciderText(decision, 'Automatic');
    const note = noteText(decision);
    const kindChip = `<span class="aq-kind ${kind}">${kinds.labelOf(kind) || 'Certificate'}</span>`;
    const noteClasses = decision.rejection ? 'aq-ell ' : 'aq-ell aq-small';
    return `<div class="ah-row" role="listitem" tabindex="0" data-key="${key}" aria-expanded="${isOpen}">
        <span class="aq-caret" aria-hidden="true">${isOpen ? '▾' : '▸'}</span>
        <span class="aq-small aq-ell" title="${esc(times)}">${esc(PeopleQueueRows.whenText(decision.decided_at))}</span>
        <span class="aq-ell aq-person" title="${esc(decision.person)}">${esc(decision.person)}</span>
        <span class="aq-ell" title="${esc(what)}">${kindChip}${esc(what)}</span>
        <span><span class="ah-out ${outcome}">${outcomeText(decision)}</span></span>
        <span class="aq-ell aq-small" title="${esc(decider)}">${esc(decider)}</span>
        <span class="${noteClasses}" title="${esc(note)}">${esc(note) || '<span class="mute">—</span>'}</span>
      </div>${isOpen ? panelHtml(decision) : ''}`;
  }

  function tableHtml(decisions) {
    return `<div class="ah" id="ahTable" role="list">
      <div class="ah-row ah-head"><span></span><span>Decided</span><span>Person</span><span>What</span>
        <span>Outcome</span><span>By</span><span>Reason / note</span></div>
      ${decisions.map(rowHtml).join('')}</div>`;
  }

  // ---- Loading and drawing

  // false when it failed, or when a later request took over
  async function load(query) {
    const request = ++lastRequest;
    const {pending} = PeopleState;
    try {
      const data = await PeopleState.request('/api/admin/approval-history?' + query);
      if (request !== lastRequest) return false;
      loaded = {...data, query, pending};
      return true;
    } catch (error) {
      $('approvalHistory').innerHTML = `<p class="dialog-error">${esc(error.message)}</p>`;
      return false;
    }
  }

  function showPage(page) {
    queue.page = page;
    queue.saveUrl(true);
    PeopleQueue.render();
  }

  function paint() {
    const {items, total, page_size: size} = loaded;
    const isFiltered = queue.query.trim() || queue.kind;
    const emptyText = isFiltered ? 'Nothing matches.' : 'Nothing was decided in this period.';
    $('aqCount').textContent = PeopleState.counted(total, 'decision');
    $('approvalHistory').innerHTML = items.length ? tableHtml(items) : `<p class="mute">${emptyText}</p>`;
    window.viewState.rowsPager($('ahPager'), queue.page, size, total, showPage, newSize => {
      queue.size = newSize;
      showPage(0);
    });
  }

  async function render() {
    $('ahPeriod').value = queue.period;
    const query = new URLSearchParams({
      kind: queue.kind, q: queue.query.trim(), period: queue.period, page: queue.page + 1, size: queue.size,
    }).toString();
    // Other waiting items: something was decided, or the page loaded its data again
    const isCurrent = loaded?.query === query && loaded.pending === PeopleState.pending;
    if (!isCurrent && !await load(query)) return;
    if (queue.isDecided) paint();
  }

  // ---- A row opens and closes with a click, Enter or space

  function toggle(row) {
    const {key} = row.dataset;
    queue.openKey = queue.openKey === key ? '' : key;
    queue.saveUrl(true);
    PeopleQueue.render();
  }

  $('approvalHistory').addEventListener('click', event => {
    const row = event.target.closest('[data-key]');
    if (row) toggle(row);
  });
  $('approvalHistory').addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest('[data-key]');
    if (!row) return;
    event.preventDefault();
    toggle(row);
  });

  return {render};
})();
