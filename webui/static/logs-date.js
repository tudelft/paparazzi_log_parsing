function dateField(l) {
  if (l.date_ok && !l.date_override && !l.date_estimated) return '';
  const hint = l.date_override
    ? 'Calendar date was entered by hand; the time of day is from the log.'
    : l.date_estimated ? 'The calendar week is estimated from firmware and GPS. Enter the confirmed date; GPS time of day is kept.'
    : 'This log has no usable calendar date (often 1980 from GPS week 0). Enter the real date; the time of day from the log is kept.';
  const sg = l.date_suggestion;
  const suggestion = sg ? `<br>Date probably <strong>${esc(sg.date)}</strong>: ${sg.source === 'gcs'
      ? `matches <a href="/logs#log${sg.gcs_log_id}" onclick="event.stopPropagation(); showLog(${sg.gcs_log_id})">GCS log ${sg.gcs_log_id}</a>
        (same aircraft, duration and time of day; ${sg.flights} flight(s), offset ${sg.offset_s} s)`
      : esc(sg.reason)}
    <button type="button" class="sec" onclick="event.stopPropagation(); acceptLogDateSuggestion(${l.id})">Use this date</button>
    ${sg.folder_count > 1 ? `<button type="button" class="sec" title="Use the suggested date of each of the ${sg.folder_count} logs with a suggestion in this folder" onclick="event.stopPropagation(); acceptLogDateSuggestion(${l.id}, true)">Use for all in this folder (${sg.folder_count})</button>` : ''}` : '';
  const setBy = l.date_override && l.date_override_by_name
    ? `<br><span class="mute">Set by ${esc(l.date_override_by_name)}${l.date_override_note ? ': ' + esc(l.date_override_note) : ''}</span>`
    : l.date_override && l.date_override_note ? `<br><span class="mute">Set ${esc(l.date_override_note)}</span>` : '';
  const value = `${l.date_override ? esc(l.date_override) + ' · ' : ''}<span class="mute">${esc(hint)}</span>`;
  if (!l.can_edit_date) return `<span class="mute">Calendar date</span><span>${value}${setBy}</span>`;
  return `<span class="mute edit-key" data-edit-log="${l.id}" data-edit-field="date" title="Click to change">Calendar date</span><span><span class="edit-val" data-edit-log="${l.id}" data-edit-field="date" title="Click to change">${value}</span>${suggestion}${setBy}</span>`;
}
async function acceptLogDateSuggestion(id, folder) {
  const r = await fetch(`/api/logs/${id}/date/suggestion`, {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({folder: !!folder})});
  if (!r.ok) { ask('Date suggestion', ((await r.json().catch(() => ({}))).error) || 'Could not use the suggestion'); return; }
  expanded.add(id);
  if ($('acceptDateSuggestions') && !$('acceptDateSuggestions').hidden) countDateSuggestions();
  refresh();
}
