// The line below the list with the state of the parser, the badges above it (outdated, date unknown), and the logs
// this account became a co-uploader of.
// From logs-state.js: $. From the theme: esc.
window.LogsStatus = (() => {
  let isBusy = false;  // uploads or logs are being read

  function summary(status) {
    const {counts = {}, ingest = {}, ingest_waiting: waiting} = status;
    const failedUploads = (ingest.error || 0) + (ingest.rejected || 0);
    const parts = [
      `parser ${status.parser_version || 'NOT FOUND'} @ ${status.path_rate_hz} pts/s`,
      `${counts.done || 0} parsed`,
      `${(counts.queued || 0) + (counts.parsing || 0)} in parse queue`,
      `${counts.error || 0} failed`,
      waiting && `${waiting} fingerprinting`,
      ingest.duplicate && `${ingest.duplicate} duplicate`,
      failedUploads && `${failedUploads} ingest failed`,
      status.outdated && `${status.outdated} outdated`,
      status.date_unknown && `${status.date_unknown} date unknown`,
    ];
    return parts.filter(Boolean).join(' · ');
  }

  // Files someone else had already uploaded: one copy is kept and this account is now a co-uploader of that log
  function paintCoUploaded(logs) {
    $('coUploaded').hidden = !logs.length;
    if (!logs.length) {
      $('coUploaded').innerHTML = '';
      return;
    }
    const link = ({log_id: id, name}) =>
      `<a href="/logs#log${id}" data-log-action="show-log" data-shown-log="${id}">${esc(name)}</a>`;
    $('coUploaded').innerHTML = `Already on the server, uploaded by someone else; you are now a co-uploader and can open
      ${logs.length === 1 ? 'it' : 'them'}: ${logs.map(link).join(', ')}`;
  }

  // Not while the list is filtered on it already
  function paintBadge(badge, count, filter, text) {
    badge.hidden = !count || $('logStatus').value === filter;
    badge.textContent = `${count} ${text}`;
  }

  // status: GET /api/status, or {error} when that failed
  function paint(status) {
    if (status.error) {
      $('status').textContent = `Could not load the state of the parser: ${status.error}`;
      return;
    }
    const {counts = {}, co_uploaded: coUploaded = []} = status;
    isBusy = !!(counts.queued || counts.parsing || status.ingest_waiting);
    $('status').textContent = summary(status);
    paintCoUploaded(coUploaded);
    $('reparseAll').disabled = !status.outdated && !counts.error;
    paintBadge($('outdatedBadge'), status.outdated, 'outdated', 'outdated');
    paintBadge($('unknownBadge'), status.date_unknown, 'date_unknown', 'date unknown');
  }

  return {isBusy: () => isBusy, paint};
})();
