// Edit training › Send test mail…: the access mail with the To and text of the form (also when not saved yet), as
// if the chosen person passed today.
// From training-state.js: TrainingState, $. From training-details.js: TrainingDetails. From the theme: api, esc.
window.TrainingTestMail = (() => {
  const state = TrainingState;
  const form = $('testMailForm');
  const fields = form.elements;
  const mail = $('detailsForm').elements;  // the mail as it is in Edit training

  function personHtml({id, display_name: name, username}) {
    return `<option value="${id}">${esc(name)}${name === username ? '' : ` (${esc(username)})`}</option>`;
  }

  function clearMessages() {
    $('testMailError').textContent = '';
    $('testMailMsg').textContent = '';
  }

  // The Cc only goes along with the real To addresses
  function showRecipients() {
    const isToReal = fields.send_to.value === 'to';
    $('testMailFlow').hidden = !isToReal;
    fields.include_cc.disabled = !isToReal;
  }

  async function open() {
    await state.loadPeople();
    const chosenId = fields.user_id.value;
    fields.user_id.innerHTML = `<option value="">Choose a person…</option>${state.people.map(personHtml).join('')}`;
    fields.user_id.value = chosenId;
    const to = mail.access_mail_to.value.trim();
    const cc = mail.access_mail_cc_to.value.trim();
    $('testMailTo').textContent = `(${to || 'none set'})`;
    $('testMailCc').textContent = `(${cc})`;
    $('testMailCcRow').hidden = !cc;
    clearMessages();
    showRecipients();
    $('testMailDialog').showModal();
  }

  function body() {
    return {
      user_id: Number(fields.user_id.value),
      send_to: fields.send_to.value,
      include_cc: fields.send_to.value === 'to' && fields.include_cc.checked,
      access_mail_to: mail.access_mail_to.value,
      access_mail_cc_to: mail.access_mail_cc_to.value,
      access_mail_text: mail.access_mail_text.value,
      extension: fields.extension.checked,
    };
  }

  async function send(event) {
    event.preventDefault();
    clearMessages();
    try {
      const url = `/api/admin/trainings/${TrainingDetails.trainingId()}/test-access-mail`;
      const {to, cc} = await api(url, state.jsonRequest('POST', body()));
      $('testMailMsg').textContent = `Queued to ${to}${cc ? `, Cc ${cc}` : ''}`;
    } catch (error) {
      $('testMailError').textContent = error.message;
    }
  }

  form.addEventListener('change', showRecipients);
  form.onsubmit = send;

  return {open};
})();
