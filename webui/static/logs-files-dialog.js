// Files of a whole log (they also show on each of its flights): the file manager of attachments.js in a dialog.
function openLogFiles(id) {
  $('logFilesName').textContent = `Log ${id}: shown on every flight of this log.`;
  AttachmentFiles.manage($('logFiles'), 'log', id, {url: false, onload: (d, count) => {
    $('logFilesTitle').textContent = count ? `Additional files · ${count}` : 'Additional files';
    $('logFilesName').textContent = `${d.target.label}: shown on every flight of this log.`;
  }});
  $('logFilesDialog').showModal();
}
