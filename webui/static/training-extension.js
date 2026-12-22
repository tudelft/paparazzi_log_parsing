// Request extension.
// Request extension…: a later expected end date (and an optional note) for a current pass. The training decides
// whether it is sent at once, waits for an administrator, or waits for a new pass of the test.
let extensionNote = '', extendOnLoad = false;
const EXT_HOW = {
  direct: ['Saves your new end date and sends the access request.', 'Send request'],
  approval: ['An administrator approves it first; then your new end date is saved and the access request is sent.', 'Send for approval'],
  retake: ['Take the test again first. When you pass, your new end date is saved and the access request is sent.', 'Start test'],
};
function retakeNote() {
  const open = detail.extension_retake && !detail.practice && detail.extension && detail.extension.open;
  return open ? `<p class="mute retake-note">Access extension until ${esc(dayOnly(open.end_date))}: when you pass, the request is sent. <a href="#" onclick="withdrawExtension();return false">Cancel</a></p>` : '';
}
function openExtension() {
  const x = detail.extension, f = $('extForm');
  if (!x) return;
  f.end_date.min = nextDay([x.end_date, x.today].filter(Boolean).sort().pop());
  f.end_date.max = x.latest || '';
  f.end_date.value = f.note.value = '';
  $('extDateField').title = (x.latest ? `At most ${dayOnly(x.latest)} for your role. ` : '') + 'Also changes the expected end date in your profile.';
  $('extWhat').innerHTML = `${esc(detail.name)} · access until <strong>${esc(dayOnly(x.end_date) || '—')}</strong>`;
  [$('extHow').textContent, $('extOk').textContent] = EXT_HOW[x.mode];
  $('extError').textContent = '';
  $('extDialog').showModal();
  f.end_date.focus();
}
$('extForm').onsubmit = async event => {
  event.preventDefault();
  const f = $('extForm'), mode = detail.extension.mode, until = dayOnly(f.end_date.value);
  $('extError').textContent = '';
  try {
    await api(`/api/trainings/${detail.id}/extension`, {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({end_date: f.end_date.value, note: f.note.value})});
  } catch (e) { $('extError').textContent = e.message; return; }
  $('extDialog').close();
  extensionNote = mode === 'direct' ? `Access extension until ${until} requested: your end date is changed and the request is sent.`
    : '';  // approval: the Extension row says it waits; retake: the test opens with its own note
  lastResult = null;
  quizStep = 0;
  await loadDetail();
};
async function withdrawExtension() {
  const retake = detail.extension_retake;
  if (!await askConfirm(retake ? 'Cancel extension' : 'Withdraw extension',
    retake ? 'Cancel the access extension? The test closes again and your pass stays as it is.' : 'Withdraw your access extension request?',
    retake ? 'Cancel extension' : 'Withdraw', false)) return;
  try { await api(`/api/trainings/${detail.id}/extension`, {method: 'DELETE'}); }
  catch (e) { $('err').textContent = e.message; return; }
  extensionNote = '';
  quizStep = 0;
  await loadDetail();
}
