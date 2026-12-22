// The tick boxes and the selection bar.
// per ticked logbook entry the flight ids of its recordings; the server exports the SD one, else the GCS one
const matlabEntries = () => pickedFlights().filter(exportable).map(f => f.sources.map(s => s.flight_id)).sort((a, b) => a[0] - b[0]);
function toggleSel(ids, on) {
  ids.forEach(id => on ? selected.add(id) : selected.delete(id));
  render();
}
const ticked = ids => ids.length > 0 && ids.every(id => selected.has(id));
function chk(ids) {
  return `<td class="chk" data-col="Select"><input type="checkbox" aria-label="Select" ${ticked(ids) ? 'checked' : ''} onclick="event.stopPropagation(); toggleSel(${esc(JSON.stringify(ids))}, this.checked)"></td>`;
}
// The selection bar: what can be done with the ticked entries. Copy and MATLAB for everyone; Change… and Same flight
// only when the user may change every ticked entry; Hide/Restore for admins (the server checks all of it again).
function renderSelBar() {
  const picked = pickedFlights(), logs = pickedLogs(), count = picked.length + logs.length;
  $('selBar').hidden = !count || !selectOn();
  if (!count) return;
  $('selCount').textContent = `${count} selected`;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // an action that does not apply to every ticked entry is disabled, with the reason in its tooltip
  const allow = (el, why) => {
    if (el.dataset.title === undefined) el.dataset.title = el.title;  // its own tooltip, back once it applies again
    el.disabled = !!why;
    el.title = why || el.dataset.title;
  };
  const noNumber = picked.filter(f => f.flight_id == null).length + logs.length;
  if (!copiedTimer) $('selCopy').textContent = 'Copy numbers';
  $('selCopy').dataset.title = `Copy the flight numbers (${selectedNumbers().join(', ')}), e.g. into ml.fetch([…]) in Python or pprz_fetch([…]) in MATLAB`;
  allow($('selCopy'), noNumber ? `${plural(noNumber, 'ticked entry has', 'ticked entries have')} no flight number (paper records, logs without flights); untick ${noNumber === 1 ? 'it' : 'them'} to copy the numbers` : '');
  zipDownload.menu($('selDownload'), {logs: logs.map(l => l.id), records: picked.filter(f => f.manual_id).map(f => f.manual_id),
    flights: picked.flatMap(f => (f.sources || []).map(s => s.flight_id)).filter(id => id != null),
    matlab: logs.length ? null : matlabEntries()});
  const noLog = picked.filter(f => !exportable(f)).length + logs.filter(l => !MatlabExport.available([logSource(l)])).length;
  if (logs.length && !noLog && (picked.length || logs.length > 1)) {
    $('selMatlab').innerHTML = '<button type="button" disabled title="MATLAB of a log without flights: tick it on its own">MATLAB ▾</button>';
  } else if (logs.length && !noLog) {
    $('selMatlab').innerHTML = MatlabExport.button([logSource(logs[0])]);  // the whole log
  } else if (noLog) {
    $('selMatlab').innerHTML = `<button type="button" disabled title="${esc(`${plural(noLog, 'ticked entry has', 'ticked entries have')} no Paparazzi log to export; untick ${noLog === 1 ? 'it' : 'them'} for MATLAB`)}">MATLAB ▾</button>`;
  } else {
    $('selMatlab').innerHTML = MatlabExport.bulkButton(matlabEntries, () => 0);
  }
  const locked = picked.filter(f => !f.can_edit_crew).length;
  // Change… and Same flight only for who may change entries at all; disabled when some ticked ones are not theirs
  const changer = !!me?.is_admin || flights.some(f => f.can_edit_crew);
  $('bulkChange').hidden = $('sameFlightBtn').hidden = $('bulkTags').hidden = !changer;
  allow($('bulkTags'), logs.length ? 'Logs without flights have no tags: untick them'
    : locked ? `You may not change ${locked} of the ticked entries` : '');
  allow($('bulkChange'), logs.length && picked.length ? 'Logs without flights only change their project: tick them on their own'
    : logs.some(l => !l.can_edit_project) ? "Only administrators change a log's project"
    : locked ? `You may not change ${locked} of the ticked entries` : '');
  const papers = picked.filter(f => f.manual_id).length;
  allow($('sameFlightBtn'), logs.length ? 'Logs without flights have no flight to join'
    : locked ? `You may not change ${locked} of the ticked entries`
    : count < 2 ? 'Tick two or more entries of one flight'
    : papers > 1 ? 'At most one paper record can be part of one flight'
    : papers === count ? 'Tick at least one logged flight' : '');
  $('hideSelected').hidden = !me?.is_admin || $('hiddenRecords').checked;
  $('restoreSelected').hidden = !me?.is_admin || !$('hiddenRecords').checked;
  allow($('hideSelected'), logs.length ? 'Hide applies to flights and paper records; untick the logs without flights' : '');
}
// The ticked flights' numbers (the one each flight page opens), sorted and comma-separated, so they paste into both
// MATLAB and Python arrays. Paper records have no number.
const selectedNumbers = () => [...new Set(pickedFlights().map(f => f.flight_id).filter(id => id != null))].sort((a, b) => a - b);
let copiedTimer = null;
$('selCopy').onclick = async () => {
  const numbers = selectedNumbers(), text = numbers.join(', ');
  if (!await window.copyText(text)) { prompt('Copy the flight numbers:', text); return; }
  $('selCopy').textContent = `Copied ${numbers.length}`;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copiedTimer = null; $('selCopy').textContent = 'Copy numbers'; }, 2000);
};
$('selClear').onclick = () => { selected.clear(); $('bulkMsg').textContent = ''; render(); };
