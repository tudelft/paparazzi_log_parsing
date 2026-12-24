// Sends one file at a time to the server, for the Upload dialog (attachment-upload.js) and the review
// (attachment-review.js), which share the state below. From the theme: ChunkedUpload, KeepAwake.
window.AttachmentSending = (() => {
  const MAX_METADATA = 7000;  // characters, sent in a header

  // isFinished: after a run with nothing left to send, "Done" replaces "Upload"
  const state = {isBusy: false, isCancelled: false, isFinished: false};
  let request = null;  // the running one: an XMLHttpRequest or a ChunkedUpload

  const cancelledError = () => Object.assign(Error('Cancelled.'), {cancelled: true});

  // Stops the running request; the caller then sends no further file
  function cancel() {
    state.isCancelled = true;
    if (request) request.abort();
  }

  function answerOf(xhr) {
    let data;
    try {
      data = JSON.parse(xhr.responseText);
    } catch (error) {
      throw Error(`Server returned HTTP ${xhr.status}; check proxy upload limits/timeouts.`);
    }
    if (xhr.status < 200 || xhr.status >= 300) throw Error(data.error || `HTTP ${xhr.status}`);
    return data;
  }

  // The file itself, or with an upload id the pieces sent before
  function save(file, metadata, uploadId, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.addEventListener('loadend', KeepAwake.hold());
      xhr.open('POST', '/api/attachments');
      xhr.setRequestHeader('X-Attachment-Metadata', metadata);
      if (uploadId) xhr.setRequestHeader('X-Attachment-Upload', uploadId);
      else xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = event => {
        if (event.lengthComputable) onProgress(event.loaded, event.total);
      };
      xhr.onerror = () =>
        reject(Error('Network error. Upload may have completed; refresh the file list before retrying.'));
      xhr.onabort = () => reject(cancelledError());
      xhr.onload = () => {
        try {
          resolve(answerOf(xhr));
        } catch (error) {
          reject(error);
        }
      };
      xhr.onloadend = () => {
        if (request === xhr) request = null;
      };
      request = xhr;
      xhr.send(uploadId ? null : file);
    });
  }

  async function sendPieces(file, onProgress, onWait) {
    const sending = ChunkedUpload.send(file, {onprogress: onProgress, onwait: onWait});
    request = sending;
    try {
      return await sending.promise;
    } finally {
      if (request === sending) request = null;
    }
  }

  // Sends a file with its metadata {category, description} and links it to the targets, showing how far it is in the
  // elements `progress` and `status`. A file larger than ChunkedUpload.THRESHOLD is first sent in pieces (resumed after
  // a lost connection) and then saved by its upload id; a smaller one goes in one request.
  async function send(file, targets, {category, description}, {progress, status}) {
    const metadata = encodeURIComponent(JSON.stringify({
      filename: file.name,
      description: description || '',
      category: category || null,
      targets: targets.map(AttachmentTargets.idOnly),
    }));
    if (metadata.length > MAX_METADATA) {
      throw Error('Upload metadata is too long; shorten the description or select fewer entries.');
    }
    const uploadedText = () => `${file.name}: ${Math.round(progress.value)}% uploaded`;
    const onProgress = (loaded, total) => {
      progress.value = 100 * loaded / total;
      status.textContent = `${uploadedText()}; saving/compressing...`;
    };
    const onWait = message => {
      if (message) status.textContent = `${uploadedText()}. ${message}`;
    };
    if (file.size <= ChunkedUpload.THRESHOLD) return save(file, metadata, null, onProgress);
    const uploadId = await sendPieces(file, onProgress, onWait);
    return save(file, metadata, uploadId, onProgress);
  }

  // ---- What the status line says after a run

  function savedText(savedCount, linkedCount) {
    const saved = `${savedCount} file(s) saved and linked.`;
    return linkedCount
      ? `${saved} ${linkedCount} identical file(s) were already stored and are now linked.` : saved;
  }
  const cancelledText = leftCount =>
    `Cancelled: ${leftCount} not uploaded; press Upload to send ${leftCount === 1 ? 'it' : 'them'}.`;

  return {cancel, cancelledError, cancelledText, savedText, send, state};
})();
