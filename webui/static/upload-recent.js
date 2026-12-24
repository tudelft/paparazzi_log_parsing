// "Your recent uploads" in the Upload dialog: your last logs with their parsing status, read again while something is
// still sent, checked or parsed.
// From upload-dialog.js, upload-sending.js: UploadDialog, UploadSending.
window.UploadRecent = (() => {
  const REFRESH_MS = 3000;
  let timer = null;

  const isBusy = log => log.status === 'queued' || log.status === 'parsing';

  // Your last uploaded logs; fails when the server cannot be reached or refuses
  async function read(limit) {
    const response = await fetch(`/api/logs?mine=1&limit=${limit}`);
    if (!response.ok) throw Error(`server error ${response.status}`);
    return (await response.json()).logs || [];
  }

  function statusHtml(log) {
    if (log.status === 'error') return '<span class="bad">failed</span>';
    if (isBusy(log)) return `<span class="busy">${log.status === 'parsing' ? 'parsing…' : 'waiting'}</span>`;
    return `<span class="ok">parsed · ${log.num_flights || 0} flight${log.num_flights === 1 ? '' : 's'}</span>`;
  }

  function rowHtml(log) {
    const hasOneFlight = log.first_flight_id && log.flight_rows === 1;
    const href = hasOneFlight ? `/flight/${log.first_flight_id}` : `/logs#log${log.id}`;
    return `<div class="row">
      <a href="${href}" title="${esc(log.name)}">${esc(log.name)}</a>${statusHtml(log)}
    </div>`;
  }

  function stop() {
    clearTimeout(timer);
  }

  async function show() {
    stop();
    if (!UploadDialog.isOpen()) return;
    const logs = await read(8).catch(() => []);
    document.getElementById('uploadRecent').innerHTML =
      logs.map(rowHtml).join('') || '<span class="mute">None yet.</span>';
    if (logs.some(isBusy) || UploadSending.isSending()) timer = setTimeout(show, REFRESH_MS);
  }

  return {isBusy, read, show, stop};
})();
