// Edit training: the details form.
// Edit training: the details form in one dialog; Save sends it only when something changed.
function openDetails() {
  if (detailsFor !== detail.id || !detailsDirty) fillDetails(detail);
  $('detailsTitle').textContent = 'Edit training ' + detail.name;
  $('detailsHost').append($('detailsForm'));
  $('detailsMsg').textContent = '';
  $('detailsDialog').showModal();
  $('detailsForm').name.focus();
}
$('detailsDialog').addEventListener('close', () => { $('park').append($('detailsForm')); if (detailsDirty) setDetailsDirty(false); detailsFor = 0; });
function setDetailsDirty(on) { detailsDirty = on; $('detailsDirty').hidden = !on; if (on) $('detailsMsg').textContent = ''; }
function fillTypes(select, current) {
  select.innerHTML = '<option value="">None</option>' + window.typeOptions(types, t =>
    `<option value="${t.id}"${t.id === current ? ' selected' : ''}>${esc(t.name)}</option>`);
}
// Validity only means something with a qualification: it sets that qualification's end date on each pass.
function syncValidity() {
  const f = $('detailsForm'), none = !f.type_id.value;
  f.valid_days.disabled = none;
  $('validityField').title = none ? 'Choose a qualification first: without one a pass never expires.'
    : 'Each pass grants the qualification for this many days. When it expires, the person can take the training again.';
}
// Details tab: the training's settings in one form; filled from the loaded training unless it has unsaved input.
function fillDetails(t) {
  const f = $('detailsForm');
  editingId = t.id;
  detailsFor = t.id;
  f.name.value = t.name || '';
  f.description.value = t.description || '';
  f.reading.value = t.reading || '';
  paintReadingFile(t);
  paintReadingPictures(t.pictures || []);
  fillTypes(f.type_id, t.type_id);
  f.valid_days.value = t.valid_days || '';
  syncValidity();
  f.pass_score.value = t.pass_score || '';
  f.question_count.value = t.question_count || '';
  f.shuffle_questions.checked = !!t.shuffle_questions;
  f.ask_briefed_by.checked = !!t.ask_briefed_by;
  f.needs_approval.checked = !!t.needs_approval;
  f.active.checked = t.active !== false;
  f.access_mail_to.value = t.access_mail_to || '';
  f.access_question.value = t.access_question_text || '';
  f.access_mail_text.value = t.access_mail_text || '';
  f.access_mail_cc.checked = !!t.access_mail_cc;
  f.access_mail_cc_to.value = t.access_mail_cc_to || '';
  f.access_extension.value = t.access_extension || 'off';
  $('extensionProfilesOff').hidden = t.profiles_enabled !== false;
  $('accessState').textContent = t.access_mail_to ? '· on' : '';
  $('accessMailOff').hidden = t.mail_enabled !== false;
  brieferIds = (t.briefers || []).map(b => b.id);
  $('trainingError').textContent = '';
  paintBrieferChips();
  syncBriefersField();
  setDetailsDirty(false);
  if (!people.length) api('/api/people').then(d => { people = d; paintBrieferChips(); }).catch(() => {});
}
$('detailsForm').addEventListener('input', event => { if (event.target.type !== 'file') setDetailsDirty(true); });
$('detailsForm').addEventListener('change', event => { if (event.target.type !== 'file') setDetailsDirty(true); });
$('detailsForm').onsubmit = async event => {
  event.preventDefault();
  const f = event.target;
  if (!detailsDirty) { $('detailsDialog').close(); return; }  // nothing changed: nothing is sent
  const body = {name: f.name.value, description: f.description.value, reading: f.reading.value,
    type_id: f.type_id.value ? +f.type_id.value : null,
    valid_days: f.type_id.value && f.valid_days.value ? +f.valid_days.value : null,
    pass_score: f.pass_score.value ? +f.pass_score.value : null,
    question_count: f.question_count.value ? +f.question_count.value : null,
    shuffle_questions: f.shuffle_questions.checked,
    ask_briefed_by: f.ask_briefed_by.checked,
    needs_approval: f.needs_approval.checked,
    briefers: f.ask_briefed_by.checked ? brieferIds : [],
    access_mail_to: f.access_mail_to.value, access_question: f.access_question.value,
    access_mail_text: f.access_mail_text.value, access_mail_cc: f.access_mail_cc.checked,
    access_mail_cc_to: f.access_mail_cc_to.value, access_extension: f.access_extension.value,
    active: f.active.checked};
  $('trainingError').textContent = '';
  try {
    await api('/api/admin/trainings/' + editingId, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    setDetailsDirty(false);
    $('detailsDialog').close();
    await load();
    await loadDetail();
  } catch (e) { $('trainingError').textContent = e.message; }
};
