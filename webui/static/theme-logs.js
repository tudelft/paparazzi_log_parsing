window.estimatedDateBadge = function (record) {
  return record.date_estimated ? ' <span class="badge date-unknown" title="GPS time-of-week plus firmware commit; the calendar week is uncertain">estimated date</span>' : '';
};

// Short name of an uploaded log by type; its download always contains every file of that log (.data + .log).
window.logLabel = t => ({onboard_sd: 'SD log', gcs: 'GCS log', px4_ulog: 'PX4 log', ardupilot: 'ArduPilot log',
  mavlink_tlog: 'MAVLink log', betaflight: 'Betaflight log', indiflight: 'INDIFlight log',
  blackbox: 'Blackbox log'}[t] || 'log');

// Download buttons for the logs of a flight that the MATLAB export does not cover (PX4, ArduPilot, MAVLink,
// Betaflight/INDIFlight): one per log, next to the MATLAB menu on the flight page and in the logbook.
window.logDownloadButtons = function (sources, extraClass = '') {
  const seen = new Set();
  return (sources || []).filter(s => s.log_id && !['onboard_sd', 'gcs'].includes(s.log_type) && !seen.has(s.log_id)
      && seen.add(s.log_id))
    .map(s => `<a class="btn sec log-download ${extraClass}" href="/api/logs/${s.log_id}/download" download
      title="Download the original ${esc(window.logLabel(s.log_type))}${s.log_name ? ' (' + esc(s.log_name) + ')' : ''}">Download ${esc(window.logLabel(s.log_type))}</a>`)
    .join('');
};

window.timingEvidenceHTML = function (timing) {
  if (!timing.status) return '';
  const gps = (timing.gps_evidence || []).map(e =>
    `<div>AC ${esc(e.ac_id)}: ${esc(e.samples)} GPS samples, ${esc(e.accepted_samples)} absolute-clock samples;
    weeks ${esc(e.weeks.map(w => w.value + ' (' + w.samples + ')').join(', ') || 'missing')};
    fixes ${esc(e.fixes.map(f => f.value + ' (' + f.samples + ')').join(', ') || 'missing')};
    accepted span ${esc(e.accepted_span_s ?? 'unknown')} s, offset spread ${esc(e.offset_spread_s ?? 'unknown')} s;
    week-zero span ${esc(e.week_zero_span_s ?? 'unknown')} s, spread ${esc(e.week_zero_offset_spread_s ?? 'unknown')} s.</div>`).join('');
  const versions = (timing.firmware || []).map(v =>
    `<div>AC ${esc(v.ac_id)}: <code>${esc(v.raw)}</code>${v.dirty ? ' (local changes)' : ''}<br>
    ${esc(v.resolution)}${v.commit ? ' · ' + esc(v.commit) : ''}
    ${v.repository ? ' · ' + esc(v.repository) : ''}
    ${v.committed_at ? ' · firmware committed ' + esc(v.committed_at) : ''}
    ${v.lookup_warning ? '<div>' + esc(v.lookup_warning) + ' Re-parse this log to retry after resolving the issue/cache expiry.</div>' : ''}</div>`).join('');
  return `<br><strong>Date status: ${esc(timing.status)}</strong>
    ${timing.estimated && timing.estimate ? '<div>' + esc(timing.estimate.warning) + '</div>' : ''}
    ${timing.firmware_warning ? '<div>' + esc(timing.firmware_warning) + '</div>' : ''}
    <details><summary>Clock and firmware evidence</summary>
    <div>${esc((timing.reasons || []).join(', '))}</div>${gps}${versions}</details>`;
};
