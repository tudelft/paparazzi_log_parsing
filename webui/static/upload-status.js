// What the Upload dialog says about the files: one line with how far it is, and below it notes about files that were
// refused or failed. The elements are in upload-dialog.js.
window.UploadStatus = (() => {
  const MAX_NOTES = 50;

  // total: when it is known beforehand
  function showPreparing(count, total) {
    const line = document.getElementById('uploadBatch');
    line.hidden = false;
    line.textContent = total === undefined ? `Preparing ${count} files…` : `Preparing ${count} / ${total} files…`;
  }

  function sendingHtml({logCount, sentCount, waitingPaths}) {
    const waiting = '<div>Connection lost: large files continue where they stopped once it is back.</div>';
    return `<strong>Uploading… ${sentCount} of ${logCount} logs sent</strong>
      <progress max="${logCount}" value="${sentCount}"></progress>
      <span class="mute">Keep this page open until it is finished; the screen stays on meanwhile.</span>
      ${waitingPaths.size ? waiting : ''}`;
  }

  function finishedHtml({logCount, sentCount}) {
    const failed = `<span class="badge error">${logCount - sentCount} failed — see above</span>`;
    return `<strong>Upload finished: ${sentCount} of ${logCount} logs sent.</strong>
      <span class="mute">Checking and parsing continue on the server; you can close this dialog.</span>
      ${sentCount < logCount ? failed : ''}`;
  }

  // state: of upload-sending.js
  function showProgress(state) {
    const line = document.getElementById('uploadBatch');
    line.hidden = !state.logCount && !state.runningCount;
    if (line.hidden) return;
    line.innerHTML = state.runningCount ? sendingHtml(state) : finishedHtml(state);
  }

  function note(html) {
    const notes = document.getElementById('uploadNotes');
    notes.insertAdjacentHTML('beforeend', html);
    while (notes.children.length > MAX_NOTES) notes.firstChild.remove();
  }
  function noteError(label, text) {
    note(`<div><span class="badge error">${esc(label)}</span> <span class="mute">${esc(text)}</span></div>`);
  }

  return {note, noteError, showPreparing, showProgress};
})();
