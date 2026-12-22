// The small dialog of one action: a text, sometimes a field, and a button that does it and loads the logbook again.
// Also the date of a log without one, from its "date unknown" chip.
// From logbook-state.js: LogbookState, $. From logbook-format.js: LogbookFormat. From logbook-days.js: LogbookDays.
// From logbook-page.js: LogbookPage. From the theme: esc.
window.LogbookActionDialog = (() => {
  // save(errorBox) gives true when it is done, or writes why not in the element
  function open({title, text, fieldsHtml = '', saveLabel = 'Save', save}) {
    $('actTitle').textContent = title;
    $('actSave').textContent = saveLabel;
    $('actWhat').textContent = text;
    $('actFields').innerHTML = fieldsHtml;
    $('actError').textContent = '';
    $('actForm').onsubmit = async event => {
      event.preventDefault();
      $('actSave').disabled = true;
      try {
        if (!await save($('actError'))) return;
        $('actDialog').close();
        LogbookPage.load();
      } finally {
        $('actSave').disabled = false;
      }
    };
    $('actDialog').showModal();
    $('actFields').querySelector('select, input')?.focus();
  }

  // "Bird, 2026-06-01 10:24"
  function describe(entry) {
    const time = LogbookFormat.clock(entry.takeoff_utc);
    return `${entry.aircraft || 'Entry'}, ${LogbookDays.dayOf(entry) || 'date unknown'}${time && ' ' + time}`;
  }

  // key: the record_key of a flight or a log without flights
  function openDate(key) {
    const entry = [...LogbookState.flights, ...LogbookState.flightlessLogs].find(item => item.record_key === key);
    if (!entry) return;
    open({
      title: 'Set date',
      text: `${describe(entry)} · this log has no usable calendar date`,
      fieldsHtml: `<label class="field">Date flown<input type="date" name="date"
        value="${esc(entry.date_override || '')}" required></label>`,
      save: errorBox => {
        const date = $('actFields').querySelector('[name=date]').value;
        const url = `/api/logs/${entry.log_id}/date`;
        return LogbookState.sendJson('PUT', url, {date_override: date || null}, errorBox, 'Could not save the date');
      },
    });
  }

  return {open, openDate};
})();
