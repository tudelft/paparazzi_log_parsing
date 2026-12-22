function paintStatus(st) {
  const c = st.counts || {};
  const ing = st.ingest || {};
  const wait = st.ingest_waiting || 0;
  let msg = `parser ${st.parser_version || 'NOT FOUND'} @ ${st.path_rate_hz} pts/s · ${c.done || 0} parsed · ${(c.queued || 0) + (c.parsing || 0)} in parse queue · ${c.error || 0} failed`;
  if (wait) msg += ` · ${wait} fingerprinting`;
  if (ing.duplicate) msg += ` · ${ing.duplicate} duplicate`;
  if (ing.error || ing.rejected) msg += ` · ${(ing.error || 0) + (ing.rejected || 0)} ingest failed`;
  if (st.outdated) msg += ` · ${st.outdated} outdated`;
  if (st.date_unknown) msg += ` · ${st.date_unknown} date unknown`;
  $('status').textContent = msg;
  working = !!((c.queued || 0) + (c.parsing || 0) + wait);
  // Files someone else had already uploaded: one copy is kept and this user is now a co-uploader of that log.
  const co = st.co_uploaded || [];
  $('coUploaded').hidden = !co.length;
  $('coUploaded').innerHTML = co.length ? `Already on the server, uploaded by someone else; you are now a co-uploader and can open ${co.length === 1 ? 'it' : 'them'}: `
    + co.map(c => `<a href="/logs#log${c.log_id}" onclick="showLog(${c.log_id})">${esc(c.name)}</a>`).join(', ') : '';
  $('reparseAll').disabled = !st.outdated && !c.error;
  $('outdatedBadge').hidden = !st.outdated || $('logStatus').value === 'outdated';
  $('outdatedBadge').textContent = `${st.outdated} outdated`;
  $('unknownBadge').hidden = !st.date_unknown || $('logStatus').value === 'date_unknown';
  $('unknownBadge').textContent = `${st.date_unknown} date unknown`;
}
