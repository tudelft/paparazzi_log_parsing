// Approving and rejecting in the approval queue. Approve hides the rows, shows Undo and is sent after a few seconds
// (at once when the page is left); Reject asks for an optional reason.
// From people-state.js: PeopleState, $. From people-queue-state.js: PeopleQueueState. From people-queue-kinds.js:
// PeopleQueueKinds. From people-queue.js: PeopleQueue. From people-page.js: PeoplePage.
window.PeopleQueueDecide = (() => {
  const queue = PeopleQueueState;
  const kinds = PeopleQueueKinds;
  const UNDO_MS = 5000;
  let sendTimer = null;
  let rejectingId = null;
  let undoableIds = [];  // those of the Undo on screen; the others of queue.held are being sent
  const sending = new Set();  // ids whose request is on its way
  let lastRefresh = 0;  // an answer that was overtaken by a later refresh is dropped: it may list older items

  // The whole page: the tab shows the number waiting as well
  function redraw() {
    PeoplePage.render();
    PeopleQueue.focusRow();
  }

  // Reads the people and the queue again after a decision (what still waits for its Undo stays hidden)
  async function refresh() {
    const refreshId = ++lastRefresh;
    try {
      const [people, pending] = await Promise.all([PeopleState.request('/api/admin/people'), queue.load()]);
      if (refreshId !== lastRefresh) return;
      Object.assign(PeopleState, {people, pending});
      PeopleState.showError('load', '');
    } catch (error) {
      if (refreshId !== lastRefresh) return;
      PeopleState.showError('load', error.message);
    }
    PeoplePage.render();
  }

  // ---- Approve

  // The first visible item after the last of ids, for the focus once those are gone
  function nextAfter(ids) {
    const items = queue.visible();
    const last = items.findIndex(item => item.id === ids[ids.length - 1]);
    return items.find((item, index) => index > last && !ids.includes(item.id));
  }

  function hold(id) {
    queue.held.set(id, queue.itemById(id));
    queue.selected.delete(id);
    queue.errors.delete(id);
  }

  function showToast(ids) {
    undoableIds = ids;
    const first = queue.held.get(ids[0]);
    $('aqToastText').textContent = ids.length === 1
      ? `Approved ${first.person} · ${kinds.titleOf(first)}`
      : `Approved ${ids.length}`;
    $('aqToast').hidden = false;
    clearTimeout(sendTimer);
    sendTimer = setTimeout(send, UNDO_MS);
  }

  function hideToast() {
    clearTimeout(sendTimer);
    $('aqToast').hidden = true;
  }

  function approve(wantedIds) {
    const ids = wantedIds.filter(id => queue.itemById(id)?.can_approve);
    if (!ids.length) return;
    if (queue.held.size) send();  // the previous ones, without waiting further
    const next = nextAfter(ids);
    ids.forEach(hold);
    queue.focusId = next ? next.id : 0;
    showToast(ids);
    redraw();
  }

  const approveSelected = () => approve([...queue.selected]);

  function undo() {
    hideToast();
    queue.focusId = undoableIds[0] || queue.focusId;
    undoableIds.forEach(id => queue.held.delete(id));
    redraw();
  }

  const postApproval = id => fetch(kinds.reviewUrl(queue.held.get(id)), {
    ...PeopleState.jsonRequest('POST', {action: 'approve'}),
    keepalive: true,  // also when the page is left
  });

  // true when it was approved; a failure keeps the row, with its error
  async function sendOne(id) {
    let isApproved = false;
    sending.add(id);
    try {
      const response = await postApproval(id);
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || 'Approval failed.');
      }
      queue.remove(id);
      isApproved = true;
    } catch (error) {
      queue.errors.set(id, error.message || 'Approval failed.');
    }
    sending.delete(id);
    queue.held.delete(id);
    return isApproved;
  }

  const isUnsent = id => queue.held.has(id) && !sending.has(id);

  async function send() {
    hideToast();
    const ids = [...queue.held.keys()].filter(isUnsent);
    if (!ids.length) return;
    let failedCount = 0;
    for (const id of ids) {
      // The page may be hidden, or another approval given, in the meantime: that sends the rest too
      if (isUnsent(id) && !await sendOne(id)) failedCount++;
    }
    finish(failedCount);
  }

  // Only once no waiting item has a failed approval any more
  function clearSolvedError() {
    if (!PeopleState.pending.some(item => queue.errors.has(item.id))) PeopleState.showError('approval', '');
  }

  function finish(failedCount) {
    if (failedCount) {
      PeopleState.showError('approval', `${PeopleState.counted(failedCount, 'approval')} failed; see the queue.`);
    } else {
      clearSolvedError();
    }
    refresh();
  }

  // The page is going away: all at once. When it was only hidden, the answers are handled as usual.
  async function sendLeaving() {
    hideToast();
    const ids = [...queue.held.keys()].filter(isUnsent);
    if (!ids.length) return;
    const results = await Promise.all(ids.map(sendOne));
    finish(results.filter(isApproved => !isApproved).length);
  }

  // ---- Reject

  function rejectText(item) {
    const module = kinds.moduleOf(item.kind);
    if (module) return module.reject(item);
    if (kinds.isExtension(item)) {
      return `${item.person} · access extension ${kinds.untilText(item)}.`
        + ' Their end date stays as it is; they can ask again.';
    }
    const what = kinds.isTraining(item) ? 'training pass' : item.category;
    return `${item.person} · ${what}. Evidence is kept; they can submit again.`;
  }

  function reject(id) {
    const item = queue.itemById(id);
    if (!item || (item.served && !item.can_approve)) return;  // decided elsewhere
    rejectingId = id;
    queue.focusId = id;
    $('aqRejectTitle').textContent = 'Reject · ' + kinds.titleOf(item);
    $('aqRejectWhat').textContent = rejectText(item);
    $('aqRejectReason').value = '';
    $('aqRejectError').textContent = '';
    $('aqRejectDialog').showModal();
    $('aqRejectReason').focus();
  }

  async function sendReject() {
    const id = rejectingId;
    const reason = $('aqRejectReason').value.trim();
    const body = reason ? {action: 'reject', reason} : {action: 'reject'};
    try {
      await PeopleState.request(kinds.reviewUrl(queue.itemById(id)), PeopleState.jsonRequest('POST', body));
    } catch (error) {
      $('aqRejectError').textContent = error.message;
      return;
    }
    $('aqRejectDialog').close();
    const items = queue.visible();
    const index = items.findIndex(item => item.id === id);
    const neighbour = items[index + 1] || items[index - 1];
    queue.focusId = neighbour ? neighbour.id : 0;
    queue.remove(id);
    queue.selected.delete(id);
    clearSolvedError();
    PeopleQueue.render();
    PeopleQueue.focusRow();
    refresh();
  }

  window.addEventListener('pagehide', sendLeaving);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') sendLeaving();
  });

  return {approve, approveSelected, reject, sendReject, undo};
})();
