// Edit training: the reading PDF and pictures.
// Edit dialog: the reading PDF of a saved training is uploaded, replaced or removed at once.
function paintReadingFile(t) {
  $('readingFileField').hidden = !editingId;
  $('readingFileNote').textContent = t.reading_file ? 'Reading PDF: ' + (t.reading_name || 'attached') : 'No reading PDF.';
  $('readingUpload').textContent = t.reading_file ? 'Replace PDF' : 'Upload PDF';
  $('readingRemove').hidden = !t.reading_file;
}
async function uploadReadingFile() {
  const file = $('readingFileInput').files[0];
  if (!file) return;
  const form = new FormData();
  form.append('file', file);
  $('trainingError').textContent = '';
  try {
    const d = await api('/api/admin/trainings/' + editingId + '/reading-file', {method: 'POST', body: form});
    if (detail && detail.id === editingId) Object.assign(detail, {reading_file: true, reading_name: d.reading_name});
    paintReadingFile({reading_file: true, reading_name: d.reading_name});
  } catch (e) { $('trainingError').textContent = e.message; }
  $('readingFileInput').value = '';
}
async function removeReadingFile() {
  if (!await askConfirm('Remove reading PDF', 'Remove the reading PDF of this training? The reading text stays.', 'Remove PDF')) return;
  $('trainingError').textContent = '';
  try {
    await api('/api/admin/trainings/' + editingId + '/reading-file', {method: 'DELETE'});
    if (detail && detail.id === editingId) Object.assign(detail, {reading_file: false, reading_name: null});
    paintReadingFile({});
  } catch (e) { $('trainingError').textContent = e.message; }
}
// Edit dialog: pictures for the reading text (![caption](name)); uploading or removing acts at once. A click on a
// name puts its picture line into the text at the cursor.
function paintReadingPictures(pics) {
  $('readingPicField').hidden = !editingId;
  $('readingPicNote').textContent = pics.length ? 'Reading pictures (click a name to put it in the text):' : 'No reading pictures.';
  $('readingPics').innerHTML = pics.map(p => `<span class="chip" title="Put ![](${esc(p.name)}) in the text" onclick="insertPicture('${esc(p.name)}')">
    <span>${esc(p.name)}</span><button type="button" title="Remove" aria-label="Remove ${esc(p.name)}" onclick="event.stopPropagation(); removeReadingPicture(${p.id}, '${esc(p.name)}')">×</button></span>`).join(' ');
}
function insertPicture(name) {
  const t = $('detailsForm').reading, at = t.selectionStart ?? t.value.length;
  const before = t.value.slice(0, at), line = `![](${name})`;
  t.value = before + (before && !before.endsWith('\n') ? '\n' : '') + line + '\n' + t.value.slice(at);
  t.focus();
  setDetailsDirty(true);
}
async function uploadReadingPictures() {
  const files = [...$('readingPicInput').files];
  if (!files.length) return;
  const form = new FormData();
  files.forEach(f => form.append('image', f));
  $('trainingError').textContent = '';
  try {
    const d = await api('/api/admin/trainings/' + editingId + '/pictures', {method: 'POST', body: form});
    if (detail && detail.id === editingId) detail.pictures = d.pictures;
    paintReadingPictures(d.pictures);
  } catch (e) { $('trainingError').textContent = e.message; }
  $('readingPicInput').value = '';
}
async function removeReadingPicture(id, name) {
  if (!await askConfirm('Remove picture', `Remove the reading picture ${name}? Lines in the text that show it say it is missing.`, 'Remove picture')) return;
  try {
    await api(`/api/admin/trainings/${editingId}/pictures/${id}`, {method: 'DELETE'});
    const pics = ((detail && detail.pictures) || []).filter(p => p.id !== id);
    if (detail && detail.id === editingId) detail.pictures = pics;
    paintReadingPictures(pics);
  } catch (e) { $('trainingError').textContent = e.message; }
}
