// Names and download buttons of uploaded logs, and how sure the date of a log is.
// From theme-base.js: esc().

// Short name of an uploaded log by type; its download always contains every file of that log (.data + .log).
window.logLabel = type => {
  const LABELS = {
    onboard_sd: 'SD log',
    gcs: 'GCS log',
    px4_ulog: 'PX4 log',
    ardupilot: 'ArduPilot log',
    mavlink_tlog: 'MAVLink log',
    betaflight: 'Betaflight log',
    indiflight: 'INDIFlight log',
    blackbox: 'Blackbox log',
  };
  return LABELS[type] || 'log';
};

// Download buttons for the logs of a flight that the MATLAB export does not cover (PX4, ArduPilot, MAVLink,
// Betaflight/INDIFlight): one per log, next to the MATLAB menu on the flight page and in the logbook.
window.logDownloadButtons = function (sources, extraClass = '') {
  const MATLAB_TYPES = ['onboard_sd', 'gcs'];
  const logs = new Map();  // by id: a log can be the source of several parts of a flight
  for (const source of sources || []) {
    const isCovered = MATLAB_TYPES.includes(source.log_type);
    if (source.log_id && !isCovered && !logs.has(source.log_id)) logs.set(source.log_id, source);
  }

  function button(log) {
    const label = esc(logLabel(log.log_type));
    const name = log.log_name ? ` (${esc(log.log_name)})` : '';
    return `<a class="btn sec log-download ${extraClass}" href="/api/logs/${log.log_id}/download" download
      title="Download the original ${label}${name}">Download ${label}</a>`;
  }

  return [...logs.values()].map(button).join('');
};

window.estimatedDateBadge = function (record) {
  if (!record.date_estimated) return '';
  const help = 'GPS time-of-week plus firmware commit; the calendar week is uncertain';
  return ` <span class="badge date-unknown" title="${help}">estimated date</span>`;
};

// How the date of a log was found (timing: the parser's clock evidence): its status, and the GPS clocks and firmware
// versions in a <details>
window.timingEvidenceHTML = (() => {
  // "2345 (12), 0 (3)": each value with its number of samples
  const counts = list => esc(list.map(item => `${item.value} (${item.samples})`).join(', ') || 'missing');
  const known = value => esc(value ?? 'unknown');

  const gpsHtml = gps => `<div>AC ${esc(gps.ac_id)}: ${esc(gps.samples)} GPS samples,
    ${esc(gps.accepted_samples)} absolute-clock samples;
    weeks ${counts(gps.weeks)};
    fixes ${counts(gps.fixes)};
    accepted span ${known(gps.accepted_span_s)} s, offset spread ${known(gps.offset_spread_s)} s;
    week-zero span ${known(gps.week_zero_span_s)} s, spread ${known(gps.week_zero_offset_spread_s)} s.</div>`;

  function firmwareHtml(version) {
    const RETRY = 'Re-parse this log to retry after resolving the issue/cache expiry.';
    const warning = version.lookup_warning ? `<div>${esc(version.lookup_warning)} ${RETRY}</div>` : '';
    const changes = version.dirty ? ' (local changes)' : '';
    return `<div>AC ${esc(version.ac_id)}: <code>${esc(version.raw)}</code>${changes}<br>
    ${esc(version.resolution)}${version.commit ? ' · ' + esc(version.commit) : ''}
    ${version.repository ? ' · ' + esc(version.repository) : ''}
    ${version.committed_at ? ' · firmware committed ' + esc(version.committed_at) : ''}
    ${warning}</div>`;
  }

  return timing => {
    if (!timing.status) return '';
    const estimate = timing.estimated && timing.estimate ? `<div>${esc(timing.estimate.warning)}</div>` : '';
    const firmwareWarning = timing.firmware_warning ? `<div>${esc(timing.firmware_warning)}</div>` : '';
    return `<br><strong>Date status: ${esc(timing.status)}</strong>
    ${estimate}
    ${firmwareWarning}
    <details><summary>Clock and firmware evidence</summary>
    <div>${esc((timing.reasons || []).join(', '))}</div>
    ${(timing.gps_evidence || []).map(gpsHtml).join('')}
    ${(timing.firmware || []).map(firmwareHtml).join('')}</details>`;
  };
})();
