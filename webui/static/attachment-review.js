// Review of files dropped on the general Upload that are not logs (upload.js): they are matched to flights by the time
// they were made. Each row proposes flights (or nothing) and a category to check first. After the upload an
// 'attachmentsuploaded' event lets the file managers of the page read their list again. From the theme: esc.
window.AttachmentReview = (() => {
  const {byId} = AttachmentBase;
  const {state} = AttachmentSending;
  let rows = [];  // of attachment-review-rows.js; a card has its index in data-row

  const DIALOG_HTML = `<dialog class="entry-dialog af-dialog af-wide" id="afReview" aria-labelledby="afReviewTitle">
  <div class="dialog-header">
    <h2 id="afReviewTitle">Upload files</h2>
    <button type="button" id="afReviewClose" aria-label="Close Upload files">Close</button>
  </div>
  <p class="mute af-note">Matched to your flights by the time each file was made. Check the flight per file; nothing is
    uploaded before you press Upload.</p>
  <div id="afReviewList" class="af-review"></div>
  <label class="field">Description (optional, for all these files)<textarea id="afReviewDescription"
    maxlength="1000" rows="1"></textarea></label>
  <progress id="afReviewProgress" hidden max="100" value="0" aria-label="File upload progress"></progress>
  <p id="afReviewStatus" class="af-status" role="status" aria-live="polite"></p>
  <div class="af-actions">
    <details class="af-help">
      <summary class="mute">Help</summary>
      <p>The time comes from the photo (EXIF) or video (start and length), else from a date and time in the file name,
        else from the file's date, which copying can change. Times without a time zone are taken in this browser's time
        zone. A file matches the flight it overlaps, else the nearest flight up to 1 hour before takeoff or after
        landing; a video over several flights goes to all of them. Only flights you may add files to are offered.</p>
      <p><strong>Sharing:</strong> everyone with access to any linked flight / log can download the file.</p>
    </details>
    <span class="af-buttons">
      <button type="button" id="afReviewCancel" hidden>Cancel upload</button>
      <button type="button" id="afReviewUpload" disabled>Upload</button>
      <button type="button" id="afReviewDone" hidden>Done</button>
    </span>
  </div>
</dialog>`;

  const filesText = count => `${count} file${count === 1 ? '' : 's'}`;

  // ---- The dialog

  function prepare() {
    if (byId('afReview')) return;
    document.body.insertAdjacentHTML('beforeend', DIALOG_HTML);
    const dialog = byId('afReview');
    byId('afReviewClose').onclick = () => {
      if (!state.isBusy) dialog.close();
    };
    dialog.addEventListener('cancel', event => {
      if (state.isBusy) event.preventDefault();
    });
    byId('afReviewUpload').onclick = uploadAll;
    byId('afReviewCancel').onclick = AttachmentSending.cancel;
    byId('afReviewDone').onclick = () => dialog.close();
  }

  async function matchFiles(files) {
    const times = [];
    for (const file of files) times.push(await AttachmentFileTime.read(file));
    const asked = times.map(({start, end}) => end ? {start, end} : start);
    const answer = await AttachmentBase.sendJson('POST', '/api/attachments/match', {times: asked});
    const options = {categories: answer.categories || [], maxBytes: answer.max_bytes};
    const newRows = files.map((file, i) =>
      AttachmentReviewRows.rowOf(file, times[i], answer.matches[i] || {}, options));
    return {newRows, categories: options.categories};
  }

  function reset(files) {
    rows = [];
    byId('afReviewList').replaceChildren();
    byId('afReviewTitle').textContent = `Upload ${filesText(files.length)}`;
    byId('afReviewDescription').value = '';
    byId('afReviewUpload').disabled = true;
    byId('afReviewStatus').textContent = '';
    state.isFinished = false;
    state.isCancelled = false;
  }

  // Files that come while the dialog is open (a second drop, or logs that are parsed now) are added to its list
  async function open(files) {
    prepare();
    if (!byId('afReview').open) {
      reset(files);
      byId('afReview').showModal();
    }
    const usedRows = rows;
    const note = document.createElement('p');  // in the place of the new rows
    note.className = 'mute';
    note.textContent = 'Reading when the files were made…';
    byId('afReviewList').append(note);
    try {
      const {newRows, categories} = await matchFiles(files);
      if (rows === usedRows) addRows(newRows, categories, note);  // else closed and opened again meanwhile
    } catch (error) {
      note.className = 'dialog-error';
      note.textContent = error.message;
    }
  }

  function addRows(newRows, categories, note) {
    for (const row of newRows) {
      const index = rows.push(row) - 1;
      note.insertAdjacentHTML('beforebegin', AttachmentReviewRows.html(row, index, categories));
      prepareCard(note.previousElementSibling, row);
    }
    note.remove();
    update();
  }
  function prepareCard(card, row) {
    const select = targetSelect(card);
    select.value = row.isRefused ? '' : row.options[0].value;
    select.disabled = row.isRefused;
    select.onchange = update;
    card.querySelector('[data-remove]').onclick = () => {
      if (state.isBusy) return;
      card.remove();
      update();
    };
  }

  const cardsLeft = () => [...byId('afReviewList').querySelectorAll('.af-row:not(.af-done)')];
  const targetSelect = card => card.querySelector('[data-target]');
  const categorySelect = card => card.querySelector('[data-category]');

  function titleText(count) {
    if (count) return `Upload ${filesText(count)}`;
    return state.isFinished ? 'Files uploaded' : 'Upload files';
  }
  // The title, and which buttons show and work now
  function update() {
    const {isBusy, isFinished} = state;
    const cards = cardsLeft();
    const count = cards.filter(card => targetSelect(card).value).length;
    const list = byId('afReviewList');
    list.querySelector('.af-none')?.remove();
    if (!list.children.length) list.innerHTML = '<p class="mute af-none">No files left.</p>';
    byId('afReviewTitle').textContent = titleText(cards.length);
    byId('afReviewUpload').textContent = count ? `Upload ${filesText(count)}` : 'Upload';
    byId('afReviewUpload').disabled = isBusy || !count;
    byId('afReviewUpload').hidden = isBusy || (isFinished && !count);
    byId('afReviewCancel').hidden = !isBusy;
    byId('afReviewDone').hidden = isBusy || !isFinished || count > 0;
  }

  // ---- Uploading

  function setBusy(isBusy) {
    state.isBusy = isBusy;
    byId('afReviewClose').disabled = isBusy;
    byId('afReviewProgress').hidden = !isBusy;
    update();
  }

  // Sends the file of a card and gives what came of it: 'saved', 'linked', 'failed' or 'stopped'
  async function uploadCard(card, metadata) {
    const status = byId('afReviewStatus'), progress = byId('afReviewProgress');
    const {file, options} = rows[+card.dataset.row];
    const {targets} = options.find(option => option.value === targetSelect(card).value);
    const failedText = card.querySelector('[data-failed]');
    failedText.textContent = '';
    progress.value = 0;
    status.textContent = `Uploading ${file.name}…`;
    try {
      const answer = await AttachmentSending.send(file, targets, metadata, {progress, status});
      card.classList.add('af-done');
      targetSelect(card).disabled = true;
      categorySelect(card).disabled = true;
      return answer.duplicate ? 'linked' : 'saved';
    } catch (error) {
      if (error.cancelled) return 'stopped';
      failedText.textContent = ` · failed: ${error.message}`;
      return 'failed';
    }
  }

  async function uploadAll() {
    const description = byId('afReviewDescription').value;
    const jobs = cardsLeft().filter(card => targetSelect(card).value)
      .map(card => ({card, metadata: {category: categorySelect(card).value, description}}));
    const counts = {saved: 0, linked: 0, failed: 0, stopped: 0};
    state.isCancelled = false;
    setBusy(true);
    for (const {card, metadata} of jobs) {
      const result = state.isCancelled ? 'stopped' : await uploadCard(card, metadata);
      counts[result]++;
    }
    state.isFinished = true;
    setBusy(false);
    byId('afReviewStatus').textContent = [
      AttachmentSending.savedText(counts.saved, counts.linked),
      counts.failed && `${counts.failed} failed.`,
      counts.stopped && AttachmentSending.cancelledText(counts.stopped),
    ].filter(Boolean).join(' ');
    document.dispatchEvent(new CustomEvent('attachmentsuploaded'));
  }

  return {open};
})();
