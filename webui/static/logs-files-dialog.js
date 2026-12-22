// The files of a whole log, which also show on each of its flights: the file manager of attachments.js in a dialog.
// From logs-state.js: $. From attachments.js: AttachmentFiles.
window.LogsFilesDialog = (() => {
  const showName = name => {
    $('logFilesName').textContent = `${name}: shown on every flight of this log.`;
  };

  function onLoad(answer, count) {
    $('logFilesTitle').textContent = count ? `Additional files · ${count}` : 'Additional files';
    showName(answer.target.label);
  }

  function open(id) {
    showName(`Log ${id}`);
    AttachmentFiles.manage($('logFiles'), 'log', id, {url: false, onload: onLoad});
    $('logFilesDialog').showModal();
  }

  return {open};
})();
