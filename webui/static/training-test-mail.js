// Send test mail.
// Test access mail: the form's current To and text, sent as if the chosen person passed today.
async function openTestMail() {
  const f = $('testMailForm'), d = $('detailsForm');
  if (!people.length) people = await api('/api/people').catch(() => []);
  const keep = f.user_id.value;
  f.user_id.innerHTML = '<option value="">Choose a person…</option>' + people
    .map(p => `<option value="${p.id}">${esc(p.display_name)}${p.display_name !== p.username ? ' (' + esc(p.username) + ')' : ''}</option>`).join('');
  f.user_id.value = keep;
  $('testMailTo').textContent = d.access_mail_to.value.trim() ? '(' + d.access_mail_to.value.trim() + ')' : '(none set)';
  $('testMailCc').textContent = '(' + d.access_mail_cc_to.value.trim() + ')';
  $('testMailCcRow').hidden = !d.access_mail_cc_to.value.trim();
  $('testMailError').textContent = $('testMailMsg').textContent = '';
  syncTestMail();
  $('testMailDialog').showModal();
}
function syncTestMail() {
  const f = $('testMailForm');
  $('testMailFlow').hidden = f.send_to.value !== 'to';
  f.include_cc.disabled = f.send_to.value !== 'to';
}
$('testMailForm').addEventListener('change', syncTestMail);
$('testMailForm').onsubmit = async event => {
  event.preventDefault();
  const f = $('testMailForm'), d = $('detailsForm');
  $('testMailError').textContent = $('testMailMsg').textContent = '';
  try {
    const r = await api(`/api/admin/trainings/${editingId}/test-access-mail`, {method: 'POST',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({user_id: +f.user_id.value,
        send_to: f.send_to.value, include_cc: f.send_to.value === 'to' && f.include_cc.checked,
        access_mail_to: d.access_mail_to.value, access_mail_cc_to: d.access_mail_cc_to.value,
        access_mail_text: d.access_mail_text.value, extension: f.extension.checked})});
    $('testMailMsg').textContent = 'Queued to ' + r.to + (r.cc ? ', Cc ' + r.cc : '');
  } catch (e) { $('testMailError').textContent = e.message; }
};
