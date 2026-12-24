// Upload, opened by "Upload" in the header (theme-header-actions.js) or by dropping files on a page. The logs are sent
// to the server, which then checks and parses them; other files are matched to flights. A 'logsuploaded' event lets the
// open page refresh (the Logs list). The server sends this file after its parts, upload-*.js, as one script:
// UPLOAD_PARTS in logbook/pages.py.
window.LogUpload = (() => {
  const CLOCK_MARGIN_MS = 10 * 60000;  // the clocks of this computer and the server may differ

  // With logs: once those are parsed, so their flights can be found
  async function reviewOthers(files, hasLogs) {
    if (!hasLogs) {
      UploadDialog.close();
      UploadOtherFiles.review(files);
      return;
    }
    const count = `${files.length} other file${files.length === 1 ? '' : 's'}`;
    UploadStatus.note(`<div class="mute">${count} (photos, videos, documents): matched to your flights once these logs
      are parsed</div>`);
    await UploadQuestions.untilParsed();
    UploadOtherFiles.review(files);
  }

  function completeLogs(logs) {
    const complete = logs.filter(UploadBatches.isComplete);
    const skippedCount = logs.length - complete.length;
    if (skippedCount) {
      UploadStatus.noteError('rejected',
        `${skippedCount} skipped — Paparazzi logs need both a .data and a matching .log file`);
    }
    return complete;
  }

  async function upload(items) {
    const since = new Date(Date.now() - CLOCK_MARGIN_MS).toISOString().slice(0, 19) + 'Z';
    UploadStatus.showPreparing(items.length, items.length);
    await UploadFiles.letPageDraw();
    const {logs, others} = UploadBatches.group(items);
    if (others.length) reviewOthers(others, logs.length > 0);
    const logsToSend = completeLogs(logs);
    if (!logsToSend.length) {
      UploadSending.showProgress();
      return;
    }
    await UploadSending.send(UploadBatches.sort(logsToSend));
    UploadQuestions.leaveForNextPage(since);  // not before: it would ask during the upload
    window.dispatchEvent(new Event('logsuploaded'));
    UploadRecent.show();
    UploadQuestions.askOnceParsed(since);
  }

  // dropEvent: with the files dropped on the page
  async function open(dropEvent) {
    UploadDialog.open(upload);
    if (dropEvent) upload(await UploadFiles.fromDrop(dropEvent));
    else document.getElementById('uploadPickFiles').focus();
  }

  // Sending, or waiting for this upload's logs to be parsed: then this page asks about them itself (preflight.js)
  const busy = () => UploadSending.isSending() || UploadQuestions.isWaiting();

  return {open, busy};
})();
