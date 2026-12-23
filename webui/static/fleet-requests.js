// Pending aircraft requests: the requester's own, and those of projects this user manages (all for admins). Who
// may decide approves or rejects; the requester may withdraw.
function renderRequests() {
  const list = data.requests || [];
  $('requestsBox').hidden = !list.length;
  $('requestRows').innerHTML = list.map(r => `<tr>
    <td title="${esc(r.name)}">${esc(r.name)} <span class="badge pending" title="Waiting for a project manager or an administrator">Pending</span></td>
    <td title="${esc(r.project_name)}">${esc(r.project_name)}</td>
    <td title="Requested by ${esc(r.requested_by_name)} on ${esc(Times.date(r.created_at))}">${esc(r.requested_by_name)}</td>
    <td title="${esc(r.comments || '')}">${esc(r.comments || '')}</td>
    <td class="actions">${r.can_decide ? `<button type="button" onclick="approveRequest(${r.id})">Approve</button> <button type="button" class="sec" onclick="openReject(${r.id})">Reject…</button>`
      : r.requested_by === me.id ? `<button type="button" class="sec" onclick="withdrawRequest(${r.id})">Withdraw</button>` : ''}</td></tr>`).join('');
}
function openRequest() {
  $('requestForm').reset();
  $('requestError').textContent = '';
  $('reqProject').innerHTML = (data.request_projects || []).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  $('requestDialog').showModal();
  $('reqName').focus();
}
async function sendRequest(event) {
  event.preventDefault();
  const r = await fetch('/api/drone-requests', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({
    project_id: +$('reqProject').value, name: $('reqName').value, comments: $('reqComments').value})});
  if (!r.ok) { $('requestError').textContent = (await r.json().catch(() => ({}))).error || 'Could not send the request.'; return; }
  $('requestDialog').close();
  await load();
}
function approveRequest(id) {
  const r = (data.requests || []).find(x => x.id === id);
  if (r) actDialog('Approve request', `<p style="margin:0">Add <b>${esc(r.name)}</b> to the fleet in ${esc(r.project_name)}?</p>`, 'Approve',
    out => send('POST', `/api/drone-requests/${id}/approve`, null, out));
}
let rejecting = null;
function openReject(id) {
  const r = (data.requests || []).find(x => x.id === id);
  if (!r) return;
  rejecting = id;
  $('rejectWhat').textContent = `${r.name} for ${r.project_name}, requested by ${r.requested_by_name}.`;
  $('rejectReason').value = '';
  $('rejectDialog').showModal();
  $('rejectReason').focus();
}
async function rejectRequest(event) {
  event.preventDefault();
  $('rejectDialog').close();
  await send('DELETE', '/api/drone-requests/' + rejecting, {reason: $('rejectReason').value});
}
function withdrawRequest(id) {
  actDialog('Withdraw request', '<p style="margin:0">Withdraw this request?</p>', 'Withdraw', out => send('DELETE', '/api/drone-requests/' + id, null, out));
}
