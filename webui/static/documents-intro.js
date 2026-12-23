$('intro').onclick = () => { if (admin() && !getSelection().toString()) editIntro(); };
function editIntro() {
  $('introForm').intro.value = data.intro || '';
  $('introError').textContent = '';
  $('introDialog').showModal();
  $('introForm').intro.focus();
}
$('introForm').onsubmit = async e => {
  e.preventDefault();
  if ($('introForm').intro.value === (data.intro || '')) { $('introDialog').close(); return; }  // nothing changed
  if (await send('/api/admin/documents/intro', 'PUT', {intro: $('introForm').intro.value}, 'introError')) $('introDialog').close();
};
