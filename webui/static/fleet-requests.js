// Pending requests for a new aircraft: the requester's own, and those of projects this user manages (all for
// administrators). Who may decide approves or rejects; the requester may withdraw.
// From fleet-state.js: FleetState, $. From fleet-page.js: FleetPage. From the theme: esc, Times, actDialog.
window.FleetRequests = (() => {
  const state = FleetState;
  const REQUESTS_URL = '/api/drone-requests';
  let rejectedId = null;  // the request in the Reject dialog

  const requestOf = id => (state.data.requests || []).find(request => request.id === id);

  // ---- The list

  function buttonsHtml({id, can_decide: mayDecide, requested_by: requesterId}) {
    if (mayDecide) {
      return `<button type="button" onclick="FleetRequests.approve(${id})">Approve</button>
        <button type="button" class="sec" onclick="FleetRequests.openReject(${id})">Reject…</button>`;
    }
    if (requesterId !== state.me.id) return '';
    return `<button type="button" class="sec" onclick="FleetRequests.withdraw(${id})">Withdraw</button>`;
  }

  function rowHtml(request) {
    const name = esc(request.name);
    const project = esc(request.project_name);
    const requester = esc(request.requested_by_name);
    const comments = esc(request.comments);
    return `<tr>
      <td title="${name}">${name}
        <span class="badge pending" title="Waiting for a project manager or an administrator">Pending</span></td>
      <td title="${project}">${project}</td>
      <td title="Requested by ${requester} on ${esc(Times.date(request.created_at))}">${requester}</td>
      <td title="${comments}">${comments}</td>
      <td class="actions">${buttonsHtml(request)}</td></tr>`;
  }

  function render() {
    const requests = state.data.requests || [];
    const isAllowed = (state.data.request_projects || []).length > 0;
    $('requestSection').hidden = !isAllowed;
    if (!isAllowed) $('requestDialog').close();
    $('requestsBox').hidden = !requests.length;
    $('requestRows').innerHTML = requests.map(rowHtml).join('');
  }

  // ---- Request aircraft

  function open() {
    const projects = state.data.request_projects || [];
    $('requestForm').reset();
    $('requestError').textContent = '';
    $('reqProject').innerHTML = projects.map(({id, name}) => `<option value="${id}">${esc(name)}</option>`).join('');
    $('requestDialog').showModal();
    $('reqName').focus();
  }

  async function submit(event) {
    event.preventDefault();
    const response = await state.sendJson('POST', REQUESTS_URL, {
      project_id: Number($('reqProject').value),
      name: $('reqName').value,
      comments: $('reqComments').value,
    });
    if (!response.ok) {
      $('requestError').textContent = await state.refusal(response, 'Could not send the request.');
      return;
    }
    $('requestDialog').close();
    await FleetPage.load();
  }

  // ---- Approve, reject, withdraw

  function approve(id) {
    const request = requestOf(id);
    if (!request) return;
    const question = `<p style="margin:0">Add <b>${esc(request.name)}</b> to the fleet in
      ${esc(request.project_name)}?</p>`;
    actDialog('Approve request', question, 'Approve',
      errorElement => state.sendAndReload('POST', `${REQUESTS_URL}/${id}/approve`, null, errorElement));
  }

  function openReject(id) {
    const request = requestOf(id);
    if (!request) return;
    rejectedId = id;
    $('rejectWhat').textContent =
      `${request.name} for ${request.project_name}, requested by ${request.requested_by_name}.`;
    $('rejectReason').value = '';
    $('rejectDialog').showModal();
    $('rejectReason').focus();
  }

  async function reject(event) {
    event.preventDefault();
    $('rejectDialog').close();
    await state.sendAndReload('DELETE', `${REQUESTS_URL}/${rejectedId}`, {reason: $('rejectReason').value});
  }

  function withdraw(id) {
    actDialog('Withdraw request', '<p style="margin:0">Withdraw this request?</p>', 'Withdraw',
      errorElement => state.sendAndReload('DELETE', `${REQUESTS_URL}/${id}`, null, errorElement));
  }

  return {approve, open, openReject, reject, render, submit, withdraw};
})();
