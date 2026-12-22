// The Approval queue tab (administrators): what waits is decided in place (people-queue-decide.js), Decided shows the
// history (people-queue-history.js). This file draws the toolbar and the waiting items, and handles their controls.
// From people-state.js: $. From people-queue-state.js: PeopleQueueState. From people-queue-kinds.js: PeopleQueueKinds.
// From people-queue-rows.js: PeopleQueueRows. From people-queue-history.js: PeopleQueueHistory.
window.PeopleQueue = (() => {
  const queue = PeopleQueueState;
  const kinds = PeopleQueueKinds;
  // The search redraws once typing pauses; the history is searched on the server
  const SEARCH_PAUSE_MS = 150;
  const HISTORY_SEARCH_PAUSE_MS = 300;
  let searchTimer = null;

  // ---- The toolbar

  function viewButton(isDecided, label) {
    return `<button type="button" aria-pressed="${queue.isDecided === isDecided}"
      onclick="PeopleQueue.setDecided(${isDecided})">${label}</button>`;
  }

  function kindButton(kind, label) {
    return `<button type="button" aria-pressed="${queue.kind === kind}"
      onclick="PeopleQueue.setKind('${kind}')">${label}</button>`;
  }

  // The kinds that have something waiting, with their number
  function waitingKindButtons(waiting) {
    const count = kind => waiting.filter(item => kinds.kindOf(item) === kind).length;
    return kinds.all()
      .filter(({kind, isAlwaysShown}) => isAlwaysShown || count(kind) || queue.kind === kind)
      .map(({kind, plural}) => kindButton(kind, `${plural} ${count(kind)}`));
  }

  // The kinds the server lists have no history
  const decidedKindButtons = () => kinds.all()
    .filter(({isServed}) => !isServed)
    .map(({kind, plural}) => kindButton(kind, plural));

  function paintToolbar(waiting) {
    const {isDecided} = queue;
    $('aqViews').innerHTML = viewButton(false, 'Waiting' + (waiting.length ? ' ' + waiting.length : ''))
      + viewButton(true, 'Decided');
    $('approvalQueue').hidden = isDecided;
    $('approvalHistory').hidden = !isDecided;
    $('ahPeriodWrap').hidden = !isDecided;
    $('aqKinds').innerHTML = kindButton('', 'All')
      + (isDecided ? decidedKindButtons() : waitingKindButtons(waiting)).join('');
    if ($('aqSearch').value !== queue.query) $('aqSearch').value = queue.query;
  }

  // Approve selected, and the hint with the keys
  function paintSelection(count, hasKeys) {
    $('aqSelected').textContent = count ? count + ' selected' : '';
    $('aqApproveSelected').hidden = !count;
    $('aqKeys').hidden = !hasKeys;
  }

  // ---- The waiting items

  function render() {
    const waiting = queue.waiting();
    paintToolbar(waiting);
    if (queue.isDecided) {
      paintSelection(0, false);
      PeopleQueueHistory.render();
      return;
    }
    const items = queue.visible();
    for (const id of [...queue.selected]) {
      if (!items.some(item => item.id === id && item.can_approve)) queue.selected.delete(id);
    }
    $('ahPager').innerHTML = '';
    $('aqCount').textContent = '';
    paintSelection(queue.selected.size, items.length > 0);
    const emptyText = waiting.length ? 'Nothing matches.' : 'Nothing is waiting for approval.';
    $('approvalQueue').innerHTML = items.length ? PeopleQueueRows.tableHtml(items) : `<p class="mute">${emptyText}</p>`;
  }

  function focusRow() {
    document.querySelector(`#aqTable .aq-row[data-id="${queue.focusId}"]`)?.focus();
  }

  function toggleOpen(id) {
    queue.openId = queue.openId === id ? 0 : id;
    queue.focusId = id;
    queue.saveUrl(true);
    render();
    focusRow();
  }

  function select(id, isSelected) {
    if (isSelected) queue.selected.add(id);
    else queue.selected.delete(id);
    queue.focusId = id;
    render();
  }

  function selectAll(isSelected) {
    queue.selected.clear();
    if (isSelected) queue.visible().filter(item => item.can_approve).forEach(item => queue.selected.add(item.id));
    render();
  }

  // ---- Other items: a next step in the URL, from the first page of Decided

  function showOthers(change) {
    Object.assign(queue, {page: 0, openKey: ''}, change);
    queue.saveUrl(true);
    render();
  }

  const setKind = kind => showOthers({kind});
  const setPeriod = period => showOthers({period});

  function setDecided(isDecided) {
    const kind = isDecided && kinds.isServed(queue.kind) ? '' : queue.kind;
    showOthers({isDecided, kind, openId: 0});
  }

  function search(text) {
    queue.query = text;
    queue.page = 0;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      queue.saveUrl(false);
      render();
    }, queue.isDecided ? HISTORY_SEARCH_PAUSE_MS : SEARCH_PAUSE_MS);
  }

  return {focusRow, render, search, select, selectAll, setDecided, setKind, setPeriod, toggleOpen};
})();
