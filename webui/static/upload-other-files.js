// Files in an upload that are not logs (photos, videos, documents): AttachmentFiles.review (attachments.js) matches
// them to flights. Its scripts are loaded here on pages that do not have them.
// From upload-dialog.js, upload-status.js, upload.js: UploadDialog, UploadStatus, LogUpload.
window.UploadOtherFiles = (() => {
  // The attachment-*.js files in order, as in logbook.html; attachments.js comes after them
  const ATTACHMENT_PARTS = ['base', 'info', 'list', 'summary', 'category', 'targets', 'sending', 'upload-targets',
    'upload', 'edit-links', 'edit-media', 'edit', 'photo-time', 'video-time', 'file-time', 'review-rows', 'review'];
  const filesToReview = [];  // not opened yet
  let isLoading = false;

  function loadInOrder(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = false;  // they run in the order in which they are added
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  // Gives false when one of them does not load
  async function loadAttachmentScripts() {
    const sources = [...ATTACHMENT_PARTS.map(part => `/attachment-${part}.js`), '/attachments.js'];
    const results = await Promise.allSettled(sources.map(loadInOrder));
    return results.every(({status}) => status === 'fulfilled');
  }

  function removeError() {
    document.getElementById('uploadReviewError')?.remove();
  }

  function showError() {
    LogUpload.open();
    removeError();
    UploadStatus.note(`<div id="uploadReviewError"><span class="badge error">error</span>
      ${filesToReview.length} other file(s) not opened: no connection.
      <button type="button">Try again</button></div>`);
    document.querySelector('#uploadReviewError button').onclick = () => {
      UploadDialog.close();
      review([]);
    };
  }

  // Files that come while the scripts load, or before a load that failed, wait for the next one
  async function review(files) {
    filesToReview.push(...files);
    if (isLoading || !filesToReview.length) return;
    if (!window.AttachmentFiles?.review) {
      isLoading = true;
      const isLoaded = await loadAttachmentScripts();
      isLoading = false;
      if (!isLoaded) {
        delete window.AttachmentFiles;  // a part of it is missing
        showError();
        return;
      }
    }
    removeError();
    window.AttachmentFiles.review(filesToReview.splice(0));
  }

  return {review};
})();
