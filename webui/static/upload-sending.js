// Sends the logs of the Upload dialog to the server, a few batches at a time.
// From upload-batches.js, upload-files.js, upload-status.js: UploadBatches, UploadFiles, UploadStatus. From the theme:
// ChunkedUpload, KeepAwake.
window.UploadSending = (() => {
  const BATCHES_AT_ONCE = 3;

  // Counts of all uploads since the page was opened. waitingPaths: large files that wait for the connection to return
  const state = {logCount: 0, sentCount: 0, runningCount: 0, waitingPaths: new Set()};

  const showProgress = () => UploadStatus.showProgress(state);
  const isSending = () => state.runningCount > 0;

  function noteFailed(batch, reason) {
    const names = batch.map(log => log[0].path.replace(/\.(data|log)$/i, ''));
    UploadStatus.note(`<div><span class="badge error">failed</span> <span>${esc(reason)}:</span>
      <span class="mute">${names.map(esc).join(', ')}</span></div>`);
  }

  function setWaiting(path, isWaiting) {
    if (isWaiting) state.waitingPaths.add(path);
    else state.waitingPaths.delete(path);
    showProgress();
  }

  // Large files are first sent in pieces (resumed after a lost connection); the batch then names them by upload id next
  // to the small files
  async function formOf(batch) {
    const form = new FormData();
    for (const {file, path} of batch.flat()) {
      if (file.size <= ChunkedUpload.THRESHOLD) {
        form.append('files', file, file.name);
        form.append('names', path);
        continue;
      }
      const uploadId = await ChunkedUpload.send(file, {onwait: message => setWaiting(path, !!message)}).promise;
      form.append('chunked', uploadId);
      form.append('chunked_names', path);
    }
    return form;
  }

  // Gives the finished request, or null without a connection
  function post(form) {
    return new Promise(resolve => {
      const xhr = new XMLHttpRequest();
      xhr.addEventListener('loadend', KeepAwake.hold());
      xhr.open('POST', '/api/upload');
      xhr.onload = () => {
        if (xhr.status === 401) location.href = '/login';  // and nothing more is sent
        else resolve(xhr);
      };
      xhr.onerror = () => resolve(null);
      xhr.send(form);
    });
  }

  // Notes what the server refused; gives the number of logs that arrived
  function readAnswer(batch, xhr) {
    try {
      const {results, error} = JSON.parse(xhr.responseText);
      if (!results) {
        noteFailed(batch, error || `server error ${xhr.status}`);
        return 0;
      }
      for (const {status, name, reason} of results) {
        if (status !== 'rejected' && status !== 'error') continue;
        UploadStatus.noteError(status, reason ? `${name} — ${reason}` : name);
      }
      return batch.length;
    } catch (error) {  // not JSON: from the proxy, or the server broke
      noteFailed(batch, xhr.status === 413 ? 'too large for the server' : `server error ${xhr.status}`);
      return 0;
    }
  }

  async function sendBatch(batch) {
    let form;
    try {
      form = await formOf(batch);
    } catch (error) {
      noteFailed(batch, error.message);
      return 0;
    }
    for (const tag of UploadDialog.tags()) form.append('tags', tag);
    const xhr = await post(form);
    if (xhr) return readAnswer(batch, xhr);
    noteFailed(batch, 'connection lost');
    return 0;
  }

  async function send(logs) {
    const batches = UploadBatches.split(logs);
    state.logCount += logs.length;
    showProgress();
    async function sendNext() {
      while (batches.length) {
        const batch = batches.shift();
        state.runningCount++;
        showProgress();
        const sentCount = await sendBatch(batch);
        state.runningCount--;
        state.sentCount += sentCount;
        showProgress();
        await UploadFiles.letPageDraw();
      }
    }
    await Promise.all(Array.from({length: BATCHES_AT_ONCE}, sendNext));
  }

  return {isSending, send, showProgress};
})();
