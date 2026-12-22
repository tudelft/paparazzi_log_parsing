// Edit training: the reading PDF and the pictures of the reading text. Uploading and removing act at once, without
// Save. A click on a picture's name puts its line ![](name) in the text at the cursor.
// From training-state.js: $. From training-confirm.js: TrainingConfirm. From training-details.js: TrainingDetails.
// From the theme: api, esc.
window.TrainingReadingFiles = (() => {
  let pictures = [];  // of the training in the form: {id, name}

  const url = path => `/api/admin/trainings/${TrainingDetails.trainingId()}/${path}`;

  // Runs a request; an error shows in the dialog
  async function attempt(run) {
    TrainingDetails.showError('');
    try {
      await run();
    } catch (error) {
      TrainingDetails.showError(error.message);
    }
  }

  // ---- The PDF

  function paintPdf({reading_file: hasPdf, reading_name: name}) {
    $('readingFileNote').textContent = hasPdf ? `Reading PDF: ${name || 'attached'}` : 'No reading PDF.';
    $('readingUpload').textContent = hasPdf ? 'Replace PDF' : 'Upload PDF';
    $('readingRemove').hidden = !hasPdf;
  }

  function setPdf(name) {
    const pdf = {reading_file: !!name, reading_name: name};
    TrainingDetails.updateTraining(pdf);
    paintPdf(pdf);
  }

  async function uploadPdf() {
    const input = $('readingFileInput');
    if (!input.files.length) return;
    const form = new FormData();
    form.append('file', input.files[0]);
    await attempt(async () => {
      const saved = await api(url('reading-file'), {method: 'POST', body: form});
      setPdf(saved.reading_name);
    });
    input.value = '';
  }

  async function removePdf() {
    if (!await TrainingConfirm.ask('Remove reading PDF',
      'Remove the reading PDF of this training? The reading text stays.', 'Remove PDF')) return;
    await attempt(async () => {
      await api(url('reading-file'), {method: 'DELETE'});
      setPdf(null);
    });
  }

  // ---- The pictures

  function pictureHtml({id, name}) {
    return `<span class="chip" title="Put ![](${esc(name)}) in the text"
        onclick="TrainingReadingFiles.insertPicture(${id})">
      <span>${esc(name)}</span><button type="button" title="Remove" aria-label="Remove ${esc(name)}"
        onclick="event.stopPropagation(); TrainingReadingFiles.removePicture(${id})">×</button></span>`;
  }

  function paintPictures() {
    $('readingPicNote').textContent = pictures.length
      ? 'Reading pictures (click a name to put it in the text):' : 'No reading pictures.';
    $('readingPics').innerHTML = pictures.map(pictureHtml).join(' ');
  }

  function setPictures(newPictures) {
    pictures = newPictures;
    TrainingDetails.updateTraining({pictures});
    paintPictures();
  }

  const nameOf = id => pictures.find(picture => picture.id === id).name;

  function insertPicture(id) {
    const field = $('detailsForm').elements.reading;
    const cursor = field.selectionStart ?? field.value.length;
    const before = field.value.slice(0, cursor);
    const lineBreak = before && !before.endsWith('\n') ? '\n' : '';
    field.value = `${before}${lineBreak}![](${nameOf(id)})\n${field.value.slice(cursor)}`;
    field.focus();
    TrainingDetails.setDirty(true);
  }

  async function uploadPictures() {
    const input = $('readingPicInput');
    if (!input.files.length) return;
    const form = new FormData();
    for (const file of input.files) form.append('image', file);
    await attempt(async () => {
      const saved = await api(url('pictures'), {method: 'POST', body: form});
      setPictures(saved.pictures);
    });
    input.value = '';
  }

  async function removePicture(id) {
    if (!await TrainingConfirm.ask('Remove picture',
      `Remove the reading picture ${nameOf(id)}? Lines in the text that show it say it is missing.`,
      'Remove picture')) return;
    try {
      await api(url(`pictures/${id}`), {method: 'DELETE'});
      setPictures(pictures.filter(picture => picture.id !== id));
    } catch (error) {
      TrainingDetails.showError(error.message);
    }
  }

  function fill(training) {
    pictures = training.pictures || [];
    paintPdf(training);
    paintPictures();
  }

  return {fill, insertPicture, removePdf, removePicture, uploadPdf, uploadPictures};
})();
