// The tick boxes and the selection bar: what can be done with the ticked entries. Copy numbers, Download and MATLAB
// are for everyone; Tags…, Change… and Same flight for who may change entries; Hide and Restore for administrators.
// An action that does not apply to every ticked entry is disabled, with the reason in its tooltip; the server checks
// all of it again.
// From logbook-state.js: LogbookState, $. From logbook-logs.js: LogbookLogs. From logbook-columns.js: LogbookColumns.
// From logbook-list.js: LogbookList. From the theme: esc, copyText, zipDownload. Also MatlabExport (matlab.js).
window.LogbookSelection = (() => {
  const state = LogbookState;
  const {counted, entryKeys, selected} = state;
  const COPY_LABEL = 'Copy numbers';
  const COPIED_LABEL_MS = 2000;
  let copiedTimer = null;

  // The ticked entries, and the ticked logs without flights
  const flights = () => state.flights.filter(flight => entryKeys(flight).some(key => selected.has(key)));
  const logs = () => state.flightlessLogs.filter(log => selected.has(log.record_key));

  const isExportable = flight => MatlabExport.available(flight.sources);
  const itOrThem = count => count === 1 ? 'it' : 'them';

  // ---- Tick boxes; a row can stand for several keys

  const isTicked = keys => keys.length > 0 && keys.every(key => selected.has(key));

  function toggle(keys, isOn) {
    for (const key of keys) {
      if (isOn) selected.add(key);
      else selected.delete(key);
    }
    LogbookList.render();
  }

  function clear() {
    selected.clear();
    state.showMessage('');
    LogbookList.render();
  }

  const tickCell = keys => `<td class="chk" data-col="Select"><input type="checkbox" aria-label="Select"
    ${isTicked(keys) ? 'checked' : ''} onclick="event.stopPropagation();
      LogbookSelection.toggle(${esc(JSON.stringify(keys))}, this.checked)"></td>`;

  // The box in the header, for the entries on this page
  function paintSelectAll(keys) {
    $('selAll').checked = isTicked(keys);
    $('selAll').disabled = !keys.length;
    $('selAll').onchange = () => toggle(keys, $('selAll').checked);
  }

  // ---- Copy numbers

  // The flight numbers (each opens that flight page), sorted. Paper records have none.
  const flightNumbers = () => {
    const ids = flights().map(flight => flight.flight_id).filter(id => id != null);
    return state.unique(ids).sort((a, b) => a - b);
  };

  // With commas, so they paste into MATLAB and Python arrays
  async function copyNumbers() {
    const numbers = flightNumbers();
    const text = numbers.join(', ');
    if (!await copyText(text)) {
      prompt('Copy the flight numbers:', text);
      return;
    }
    $('selCopy').textContent = `Copied ${numbers.length}`;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedTimer = null;
      $('selCopy').textContent = COPY_LABEL;
    }, COPIED_LABEL_MS);
  }

  // ---- The bar

  // Disables the button with the reason in its tooltip; without a reason it works and has its own tooltip again
  function allow(button, reason) {
    button.dataset.title ??= button.title;
    button.disabled = !!reason;
    button.title = reason || button.dataset.title;
  }

  function paintCopy(tickedFlights, tickedLogs) {
    const count = tickedFlights.filter(flight => flight.flight_id == null).length + tickedLogs.length;
    const have = counted(count, 'ticked entry has', 'ticked entries have');
    if (!copiedTimer) $('selCopy').textContent = COPY_LABEL;
    $('selCopy').dataset.title = `Copy the flight numbers (${flightNumbers().join(', ')}), `
      + 'e.g. into ml.fetch([…]) in Python or pprz_fetch([…]) in MATLAB';
    allow($('selCopy'), count
      ? `${have} no flight number (paper records, logs without flights); untick ${itOrThem(count)} to copy the numbers`
      : '');
  }

  // Per ticked entry the flight ids of its recordings; the server exports the SD one, else the GCS one
  const matlabEntries = () => flights().filter(isExportable)
    .map(flight => flight.sources.map(source => source.flight_id))
    .sort((a, b) => a[0] - b[0]);

  function paintDownload(tickedFlights, tickedLogs) {
    zipDownload.menu($('selDownload'), {
      logs: tickedLogs.map(log => log.id),
      records: tickedFlights.map(flight => flight.manual_id).filter(Boolean),
      flights: tickedFlights.flatMap(flight => flight.sources || [])
        .map(source => source.flight_id).filter(id => id != null),
      matlab: tickedLogs.length ? null : matlabEntries(),
    });
  }

  const disabledMatlab = reason => `<button type="button" disabled title="${esc(reason)}">MATLAB ▾</button>`;

  function matlabHtml(tickedFlights, tickedLogs) {
    const logSources = tickedLogs.map(LogbookLogs.asSource);
    const count = tickedFlights.filter(flight => !isExportable(flight)).length
      + logSources.filter(source => !MatlabExport.available([source])).length;
    if (count) {
      const have = counted(count, 'ticked entry has', 'ticked entries have');
      return disabledMatlab(`${have} no Paparazzi log to export; untick ${itOrThem(count)} for MATLAB`);
    }
    if (!tickedLogs.length) return MatlabExport.bulkButton(matlabEntries, () => 0);
    if (tickedFlights.length || tickedLogs.length > 1) {
      return disabledMatlab('MATLAB of a log without flights: tick it on its own');
    }
    return MatlabExport.button(logSources);  // the whole log
  }

  // Why the ticked entries cannot be changed: some are not this person's
  function lockedReason(tickedFlights) {
    const count = tickedFlights.filter(flight => !flight.can_edit_crew).length;
    return count ? `You may not change ${count} of the ticked entries` : '';
  }

  function changeReason(tickedFlights, tickedLogs) {
    if (tickedLogs.length && tickedFlights.length) {
      return 'Logs without flights only change their project: tick them on their own';
    }
    if (tickedLogs.some(log => !log.can_edit_project)) return "Only administrators change a log's project";
    return lockedReason(tickedFlights);
  }

  function sameFlightReason(tickedFlights, tickedLogs) {
    const count = tickedFlights.length;
    const paperCount = tickedFlights.filter(flight => flight.manual_id).length;
    if (tickedLogs.length) return 'Logs without flights have no flight to join';
    if (lockedReason(tickedFlights)) return lockedReason(tickedFlights);
    if (count < 2) return 'Tick two or more entries of one flight';
    if (paperCount > 1) return 'At most one paper record can be part of one flight';
    return paperCount === count ? 'Tick at least one logged flight' : '';
  }

  function paintEditing(tickedFlights, tickedLogs) {
    const isAdmin = !!state.me?.is_admin;
    const canChangeAny = isAdmin || state.flights.some(flight => flight.can_edit_crew);
    for (const id of ['bulkChange', 'sameFlightBtn', 'bulkTags']) $(id).hidden = !canChangeAny;
    allow($('bulkTags'), tickedLogs.length
      ? 'Logs without flights have no tags: untick them' : lockedReason(tickedFlights));
    allow($('bulkChange'), changeReason(tickedFlights, tickedLogs));
    allow($('sameFlightBtn'), sameFlightReason(tickedFlights, tickedLogs));
    $('hideSelected').hidden = !isAdmin || state.isHiddenOnly();
    $('restoreSelected').hidden = !isAdmin || !state.isHiddenOnly();
    allow($('hideSelected'), tickedLogs.length
      ? 'Hide applies to flights and paper records; untick the logs without flights' : '');
  }

  function paintBar() {
    const tickedFlights = flights();
    const tickedLogs = logs();
    const count = tickedFlights.length + tickedLogs.length;
    $('selBar').hidden = !count || !LogbookColumns.hasTickBoxes();
    if (!count) return;
    $('selCount').textContent = `${count} selected`;
    paintCopy(tickedFlights, tickedLogs);
    paintDownload(tickedFlights, tickedLogs);
    $('selMatlab').innerHTML = matlabHtml(tickedFlights, tickedLogs);
    paintEditing(tickedFlights, tickedLogs);
  }

  $('selCopy').onclick = copyNumbers;
  $('selClear').onclick = clear;

  return {flights, isTicked, logs, paintBar, paintSelectAll, tickCell, toggle};
})();
