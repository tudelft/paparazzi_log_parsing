// Approve: hide the rows, show Undo, send when the toast ends. A new approval sends the previous batch first.
function aqApprove(ids) {
  ids = ids.filter(id => pendingQualifications.some(s => s.id === id && s.can_approve));
  if (!ids.length) return;
  if (aqHeld.size) aqSend();
  const items = aqVisible(), next = items.find((s, i) => i > items.findIndex(x => x.id === ids[ids.length - 1]) && !ids.includes(s.id));
  for (const id of ids) { aqHeld.set(id, pendingQualifications.find(s => s.id === id)); aqSelection.delete(id); aqErrors.delete(id); }
  aqFocus = next ? next.id : 0;
  const one = aqHeld.get(ids[0]);
  $('aqToastText').textContent = ids.length === 1 ? `Approved ${one.person} · ${aqWhat(one)}` : `Approved ${ids.length}`;
  $('aqToast').hidden = false;
  clearTimeout(aqTimer);
  aqTimer = setTimeout(aqSend, 5000);
  render();  // also the tab count
  aqFocusRow();
}
function aqUndo() {
  clearTimeout(aqTimer);
  aqFocus = [...aqHeld.keys()][0] || aqFocus;
  aqHeld.clear();
  $('aqToast').hidden = true;
  render();
  aqFocusRow();
}
async function aqSend(leaving = false) {
  clearTimeout(aqTimer);
  $('aqToast').hidden = true;
  const batch = [...aqHeld.keys()];
  if (!batch.length) return;
  const post = id => fetch(aqReviewUrl(aqHeld.get(id)), {method: 'POST', keepalive: true,
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({action: 'approve'})});
  if (leaving) { batch.forEach(post); aqHeld.clear(); return; }  // the page is going away: fire them all
  let failed = 0;
  for (const id of batch) {  // one after the other; a failure keeps that row with its error
    try {
      const r = await post(id);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Approval failed.');
      pendingQualifications = pendingQualifications.filter(s => s.id !== id);
    } catch (e) { failed++; aqErrors.set(id, e.message || 'Approval failed.'); }
    aqHeld.delete(id);
  }
  if (failed) $('err').textContent = `${failed} approval${failed === 1 ? '' : 's'} failed; see the queue.`;
  aqRefresh();
}
// Re-read the people list and the queue after a decision (approvals still waiting for their Undo stay hidden).
async function aqRefresh() {
  try {
    const [list, queue] = await Promise.all([adminApi('/api/admin/people'), aqLoad()]);
    people = list;
    pendingQualifications = queue;
  } catch (e) { $('err').textContent = e.message; }
  render();
}
window.addEventListener('pagehide', () => aqSend(true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') aqSend(true); });
function aqReject(id) {
  const s = pendingQualifications.find(x => x.id === id);
  if (!s || (s.served && !s.can_approve)) return;  // decided elsewhere
  aqRejecting = id; aqFocus = id;
  $('aqRejectTitle').textContent = 'Reject · ' + aqWhat(s);
  $('aqRejectWhat').textContent = aqModule(s) ? aqModule(s).reject(s)
    : aqIsExtension(s) ? `${s.person} · access extension ${aqUntil(s)}. Their end date stays as it is; they can ask again.`
    : `${s.person} · ${aqIsTraining(s) ? 'training pass' : s.category}. Evidence is kept; they can submit again.`;
  $('aqRejectReason').value = '';
  $('aqRejectError').textContent = '';
  $('aqRejectDialog').showModal();
  $('aqRejectReason').focus();
}
async function aqRejectSend() {
  const id = aqRejecting, reason = $('aqRejectReason').value.trim();
  const s = pendingQualifications.find(x => x.id === id);
  try {
    await adminApi(aqReviewUrl(s), {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(reason ? {action: 'reject', reason} : {action: 'reject'})});
  } catch (e) { $('aqRejectError').textContent = e.message; return; }
  $('aqRejectDialog').close();
  const items = aqVisible(), i = items.findIndex(s => s.id === id);
  aqFocus = (items[i + 1] || items[i - 1] || {}).id || 0;
  pendingQualifications = pendingQualifications.filter(s => s.id !== id);
  aqSelection.delete(id);
  renderQueue();
  aqFocusRow();
  aqRefresh();
}
