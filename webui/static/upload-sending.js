// Sends the logs of the Upload dialog to the server, a few batches at a time.
// From upload-batches.js, upload-files.js, upload-status.js: UploadBatches, UploadFiles, UploadStatus. From the theme:
// ChunkedUpload, KeepAwake.
window.UploadSending = (() => {
  const BATCHES_AT_ONCE = 3;

  // logCount, sentCount: of this round, all uploads from the first until nothing is sent any more. runningCount:
  // uploads being sent. waitingPaths: large files that wait for the connection to return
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

  // Large files are first sent in pieces (resumed after a lost connection). Gives their upload ids, by {file, path}
  async function sendLargeFiles(log) {
    const uploadIds = new Map();
    for (const item of log) {
      if (item.file.size <= ChunkedUpload.THRESHOLD) continue;
      const onwait = message => setWaiting(item.path, !!message);
      uploadIds.set(item, await ChunkedUpload.send(item.file, {onwait}).promise);
    }
    return uploadIds;
  }

  function addToForm(form, log, uploadIds) {
    for (const item of log) {
      const {file, path} = item;
      if (uploadIds.has(item)) {
        form.append('chunked', uploadIds.get(item));
        form.append('chunked_names', path);
      } else {
        form.append('files', file, file.name);
        form.append('names', path);
      }
    }
  }

  // The request for a batch and the logs in it: without those of which a large file was refused (both files of a pair)
  async function formOf(batch) {
    const form = new FormData();
    const logs = [];
    for (const log of batch) {
      try {
        addToForm(form, log, await sendLargeFiles(log));
        logs.push(log);
      } catch (error) {
        noteFailed([log], error.message);
      }
    }
    return {form, logs};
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
    const {form, logs} = await formOf(batch);
    if (!logs.length) return 0;
    for (const tag of UploadDialog.tags()) form.append('tags', tag);
    const xhr = await post(form);
    if (xhr) return readAnswer(logs, xhr);
    noteFailed(logs, 'connection lost');
    return 0;
  }

  async function send(logs) {
    const batches = UploadBatches.split(logs);
    if (!isSending()) state.logCount = state.sentCount = 0;
    state.runningCount++;
    state.logCount += logs.length;
    showProgress();
    async function sendNext() {
      while (batches.length) {
        const sentCount = await sendBatch(batches.shift());
        state.sentCount += sentCount;
        showProgress();
        await UploadFiles.letPageDraw();
      }
    }
    await Promise.all(Array.from({length: BATCHES_AT_ONCE}, sendNext));
    state.runningCount--;
    showProgress();
  }

  return {isSending, send, showProgress};
})();
