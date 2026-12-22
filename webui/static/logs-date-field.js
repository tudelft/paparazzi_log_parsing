// The calendar date in an opened log, for logs without a confirmed date: what is known, who set it, and the date the
// server suggests. The clicks (data-log-action) are handled in logs-clicks.js.
// From the theme: esc.
window.LogsDateField = (() => {
  const FROM_HAND = 'Calendar date was entered by hand; the time of day is from the log.';
  const ESTIMATED = 'The calendar week is estimated from firmware and GPS. Enter the confirmed date; '
    + 'GPS time of day is kept.';
  const UNKNOWN = 'This log has no usable calendar date (often 1980 from GPS week 0). Enter the real date; '
    + 'the time of day from the log is kept.';

  function hint(log) {
    if (log.date_override) return FROM_HAND;
    return log.date_estimated ? ESTIMATED : UNKNOWN;
  }

  function reasonHtml(suggestion) {
    if (suggestion.source !== 'gcs') return esc(suggestion.reason);
    const id = suggestion.gcs_log_id;
    return `matches <a href="/logs#log${id}" data-log-action="show-log" data-shown-log="${id}">GCS log ${id}</a>
      (same aircraft, duration and time of day; ${suggestion.flights} flight(s), offset ${suggestion.offset_s} s)`;
  }

  function folderButtonHtml(count) {
    if (count <= 1) return '';
    const title = `Use the suggested date of each of the ${count} logs with a suggestion in this folder`;
    return `<button type="button" class="sec" title="${title}"
      data-log-action="use-folder-dates">Use for all in this folder (${count})</button>`;
  }

  function suggestionHtml(suggestion) {
    if (!suggestion) return '';
    return `<br>Date probably <strong>${esc(suggestion.date)}</strong>: ${reasonHtml(suggestion)}
      <button type="button" class="sec" data-log-action="use-date">Use this date</button>
      ${folderButtonHtml(suggestion.folder_count)}`;
  }

  function setByHtml(log) {
    const {date_override_by_name: name, date_override_note: note} = log;
    if (!log.date_override || !(name || note)) return '';
    const text = name ? `Set by ${esc(name)}${note ? ': ' + esc(note) : ''}` : `Set ${esc(note)}`;
    return `<br><span class="mute">${text}</span>`;
  }

  // Two cells of the list of details, or nothing
  function html(log) {
    if (log.date_ok && !log.date_override && !log.date_estimated) return '';
    const date = log.date_override ? `${esc(log.date_override)} · ` : '';
    const value = `${date}<span class="mute">${esc(hint(log))}</span>`;
    if (!log.can_edit_date) return `<span class="mute">Calendar date</span><span>${value}${setByHtml(log)}</span>`;
    const edit = 'data-log-action="edit" data-field="date" title="Click to change"';
    const more = suggestionHtml(log.date_suggestion) + setByHtml(log);
    return `<span class="mute edit-key" ${edit}>Calendar date</span>
      <span><span class="edit-val" ${edit}>${value}</span>${more}</span>`;
  }

  return {html};
})();
