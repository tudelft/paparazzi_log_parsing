// "Log sources and upload details" on the Overview: the recordings of this flight, their timing and the INS state at
// takeoff and landing (engineering detail, so not in the summary).
// From flight-*.js: D, flightId, kv(), fmtTime(), LOG_TYPE_NAMES. From theme.js: logLabel(), timingEvidenceHTML().
window.LogSources = (() => {
  function selectionRowHtml() {
    const {flight_id: selectedId, source_selection_reason: reason} = D.entry;
    if (!reason) return '';
    const isOther = selectedId !== flightId;
    return kv('Default source', `${esc(reason)} <a href="/flight/${selectedId}">Open selected GCS recording</a>`
      + (isOther ? ' The summary describes that recording; the path and measurements below show the explicitly opened '
        + 'source.' : ''));
  }

  function timingRowHtml() {
    const {timing} = D;
    if (!timing) return '';
    const parts = [
      esc(timing.source),
      `original start: ${esc(timing.original_start_utc || 'unknown')}`,
      `effective start: ${esc(timing.effective_start_utc || 'unknown')}`,
    ];
    if (timing.correction_s != null) parts.push(`parser correction: ${esc(timing.correction_s)} s`);
    const warning = timing.warning ? '<br>' + esc(timing.warning) : '';
    return kv('Timing (shown source)', parts.join(' · ') + warning + timingEvidenceHTML(timing));
  }

  function sourceRowHtml(source) {
    const isShown = source.flight_id === flightId;
    const download = `<a href="/api/logs/${source.log_id}/download" `
      + `title="Download ${logLabel(source.log_type)} (all its files)">download</a>`;
    return kv(LOG_TYPE_NAMES[source.log_type] || source.log_type,
      `<a href="/flight/${source.flight_id}" class="${isShown ? 'cur' : ''}">${esc(source.log_name)}</a>`
      + (isShown ? ' <span class="mute">(shown)</span>' : '')
      + ` · ${download} · <a href="/logs#log${source.log_id}">log details</a>`);
  }

  const nedText = vector => vector ? `N ${vector.north}, E ${vector.east}, D ${vector.down}` : '';

  function insRowsHtml(label, state) {
    const ins = state?.ins;
    return kv(`${label} INS position (NED, m)`, nedText(ins?.position_ned_m))
      + kv(`${label} INS speed (NED, m/s)`, nedText(ins?.velocity_ned_ms))
      + kv(`${label} INS accel (NED, m/s²)`, nedText(ins?.acceleration_ned_ms2));
  }

  function uploadRowHtml() {
    const {uploaded_at: time, uploaded_by_name: name} = D.entry;
    return kv('Uploaded', esc(fmtTime(time)) + (name ? ` by ${esc(name)}` : ''));
  }

  function rawDataRowHtml() {
    return kv('Raw data', `<a href="/api/flights/${flightId}/path" target="_blank">Path JSON</a> · `
      + `<a href="/api/aircraft/${D.aircraft_pk}/config" target="_blank">Airframe / flight plan / settings</a>`);
  }

  function html() {
    const {sources, takeoff, landing} = D.entry;
    return `<details style="margin-top:12px">
      <summary>Log sources and upload details</summary>
      <div class="kv src">
        ${selectionRowHtml()}
        ${timingRowHtml()}
        ${sources.map(sourceRowHtml).join('')}
        ${insRowsHtml('Takeoff', takeoff)}
        ${insRowsHtml('Landing', landing)}
        ${uploadRowHtml()}
        ${rawDataRowHtml()}
      </div></details>`;
  }

  return {html};
})();
