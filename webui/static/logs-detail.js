// The details of an opened log, below its row: where it comes from, its times, its aircraft (logs-aircraft.js) and what
// can be done with it. The clicks (data-log-action) are handled in logs-clicks.js.
// From logs-state.js: LogsState, $. From logs-format.js: LogsFormat. From logs-date-field.js: LogsDateField. From
// logs-aircraft.js: LogsAircraft. From logs-edit-dialog.js: LogsEditDialog. From matlab.js: MatlabExport. From the
// theme: api, esc, Times, logLabel, timingEvidenceHTML, zipDownload.
window.LogsDetail = (() => {
  const state = LogsState;
  const answers = new Map();  // log id -> the log, from /api/logs/<id>
  const shownHtml = new Map();  // log id -> its details as last drawn

  const timeText = time => esc(Times.dateTime(time, {seconds: true, label: true}));

  // ---- Facts

  function projectHtml(log) {
    const project = state.projects.find(({id}) => id === log.project_id);
    const name = project?.name || log.project_name;
    const value = name ? esc(name) : '<span class="mute">No project</span>';
    if (!log.can_edit_project) return `<span class="mute">Project</span><span>${value}</span>`;
    const edit = 'data-log-action="edit" data-field="project" title="Click to change"';
    return `<span class="mute edit-key" ${edit}>Project</span><span class="edit-val" ${edit}>${value}</span>`;
  }

  function timingHtml(timing) {
    if (!timing) return '';
    const correction = timing.correction_s != null ? ` · parser correction: ${esc(timing.correction_s)} s` : '';
    const warning = timing.warning ? `<br>${esc(timing.warning)}` : '';
    return `<span class="mute">Timing</span><span>${esc(timing.source)}
      · original start: ${timeText(timing.original_start_utc) || 'unknown'}
      · effective start: ${timeText(timing.effective_start_utc) || 'unknown'}
      ${correction} ${warning}${timingEvidenceHTML(timing)}</span>`;
  }

  function uploadedHtml(log) {
    const by = log.uploaded_by_name ? ` by ${esc(log.uploaded_by_name)}` : '';
    const others = (log.co_uploaders || []).map(person =>
      `<br>also uploaded by ${esc(person.name)} · ${timeText(person.uploaded_at)}`);
    return `<span class="mute">Uploaded</span><span>${timeText(log.uploaded_at)}${by}${others.join('')}</span>`;
  }

  function parsedHtml(log) {
    const parser = `${esc(log.parser_name || '')} ${esc(log.parser_version || '-')}`;
    return `<span class="mute">Parsed</span>
      <span>${timeText(log.parsed_at) || '-'} with ${parser} (${log.parse_seconds ?? '-'} s)</span>`;
  }

  const factsHtml = log => `<div class="kv">
    <span class="mute">SHA-256</span><span class="mono">${log.sha256}</span>
    ${projectHtml(log)}
    <span class="mute">Log period</span>
    <span>${timeText(log.first_data_utc)} → ${timeText(log.end_utc)} (${LogsFormat.duration(log.duration_s)})</span>
    ${timingHtml(log.timing)}
    ${LogsDateField.html(log)}
    ${uploadedHtml(log)}
    ${parsedHtml(log)}</div>`;

  // ---- Actions

  function matlabHtml(log) {
    if (!log.has_log) return '';
    const flights = log.aircraft.reduce((count, aircraft) => count + aircraft.flights.length, 0);
    return MatlabExport.button([{log_id: log.id, log_type: log.log_type, log_name: log.name, flights}], 'sec');
  }

  // Within the retention period only administrators delete a log
  function deleteHtml(log) {
    if (!log.can_delete) return '';
    if (!log.kept_until || state.isAdmin()) {
      return `<button type="button" class="ext-item danger-item" role="menuitem"
        data-log-action="delete">Delete log…</button>`;
    }
    const why = `Kept until ${esc(log.kept_until)}. Flight records are kept for the retention period `
      + '(EU 2019/947: 3 years); an administrator can hide its flights in the Logbook, or delete it with a reason';
    return `<button type="button" class="ext-item" role="menuitem" disabled title="${why}">Delete log…</button>`;
  }

  const REPARSE = '<button type="button" class="ext-item" role="menuitem" data-log-action="reparse">Re-parse</button>';

  function moreMenuHtml(log) {
    const items = (log.can_reparse ? REPARSE : '') + deleteHtml(log);
    if (!items) return '';
    return `<span class="menu-wrap"><button type="button" class="sec" aria-haspopup="menu"
        aria-expanded="false" aria-label="More actions for log ${log.id}" title="Rare actions">⋯</button>
      <div class="menu-pop" role="menu" hidden>${items}</div></span>`;
  }

  function actionsHtml(log) {
    const edit = LogsEditDialog.canEdit(log)
      ? '<button type="button" class="sec" data-log-action="edit">Edit log</button>' : '';
    return `<div class="actions">
      <button type="button" class="sec" data-log-action="files">Additional files</button>
      <a class="btn sec" href="/api/logs/${log.id}/download">Download ${logLabel(log.log_type)}</a>
      <span data-zip-log="${log.id}" style="display:contents"></span>
      ${matlabHtml(log)}
      <span style="flex:1"></span>
      ${edit}
      ${moreMenuHtml(log)}</div>`;
  }

  // ---- The row

  const html = log => factsHtml(log)
    + log.aircraft.map(aircraft => LogsAircraft.html(aircraft, log.timing)).join('')
    + actionsHtml(log);

  // Below the row of the log; with what it showed before until load() has the answer
  const rowHtml = (id, columnCount) => `<tr><td colspan="${columnCount}" class="detail" id="d${id}"
    data-log="${id}">${shownHtml.get(id) || 'loading…'}</td></tr>`;

  // Unchanged details stay as they are, so the page does not flicker
  function draw(log) {
    const newHtml = html(log);
    const cell = $('d' + log.id);
    if (cell) {
      if (shownHtml.get(log.id) !== newHtml) cell.innerHTML = newHtml;
      const hasMatlab = !!log.has_log && MatlabExport.available([{log_type: log.log_type}]);
      zipDownload.button(cell.querySelector('[data-zip-log]'), {logs: [log.id]}, hasMatlab);
    }
    shownHtml.set(log.id, newHtml);
  }

  // Details that are already on screen stay
  function showFailure(id, message) {
    const cell = $('d' + id);
    if (cell && !shownHtml.has(id)) cell.textContent = `Could not load the details: ${message}`;
  }

  async function load(id) {
    let log;
    try {
      log = await api(`/api/logs/${id}`);
    } catch (error) {
      showFailure(id, error.message);
      return;
    }
    log.can_edit_project = state.isAdmin();  // PUT /api/logs/<id>/project is for administrators
    answers.set(id, log);
    draw(log);
  }

  return {load, logOf: id => answers.get(id), rowHtml};
})();
