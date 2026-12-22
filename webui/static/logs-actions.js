// Re-parse and Delete of one log (⋯), and the re-parse tools for many in Manage ▾ (administrators).
// From logs-state.js: LogsState, $. From logs-ask-dialog.js: LogsAskDialog. From logs-list.js: LogsList.
window.LogsActions = (() => {
  const state = LogsState;

  async function reparse(log) {
    await fetch(`/api/logs/${log.id}/reparse`, {method: 'POST'});
    LogsList.refresh();
  }

  // ---- Delete

  function askDelete({id, kept_until: keptUntil}) {
    const kept = ` Its flights are kept until ${keptUntil} (retention period): hiding them in the Logbook keeps the`
      + ' record. To delete it anyway, give the reason; it is kept with a copy of the log\'s details.';
    return LogsAskDialog.ask({
      title: 'Delete log',
      text: `Delete log ${id} and its parsed data? Flights from it disappear from the logbook.${keptUntil ? kept : ''}`,
      okLabel: 'Delete log',
      isDanger: true,
      needsReason: !!keptUntil,
    });
  }

  // Within the retention period only for administrators, with a reason that is kept (Audit log)
  async function remove(log) {
    if (!await askDelete(log)) return;
    const reason = log.kept_until ? {reason: LogsAskDialog.reason()} : null;
    const response = await state.sendJson('DELETE', `/api/logs/${log.id}`, reason);
    if (response.ok) state.openLogs.delete(log.id);
    else $('status').textContent = await state.refusal(response, 'Could not delete the log.');
    LogsList.refresh();
  }

  // ---- Manage ▾

  async function reparseOutdated() {
    const isSure = await LogsAskDialog.ask({
      title: 'Re-parse outdated',
      text: 'Re-parse every log parsed with an older parser version, and the failed ones?',
      okLabel: 'Re-parse',
    });
    if (!isSure) return;
    await fetch('/api/reparse-outdated', {method: 'POST'});
    LogsList.refresh();
  }

  const UNKNOWN_DATES = 'Re-parse unknown dates';

  async function queueUnknownDates() {
    const response = await fetch('/api/reparse-unknown-dates', {method: 'POST'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not queue logs');
    LogsAskDialog.tell(UNKNOWN_DATES, `Queued ${result.queued.length} logs with unknown dates.`);
    LogsList.refresh();
  }

  async function reparseUnknownDates() {
    const isSure = await LogsAskDialog.ask({
      title: UNKNOWN_DATES,
      text: 'Re-parse completed logs with unknown dates, even with the current parser version? '
        + 'Confirmed and estimated dates are left unchanged.',
      okLabel: 'Re-parse',
    });
    if (!isSure) return;
    const button = $('reparseUnknownDates');
    button.disabled = true;
    try {
      await queueUnknownDates();
    } catch (error) {
      LogsAskDialog.tell(UNKNOWN_DATES, `Could not re-parse unknown dates: ${error.message}`);
    } finally {
      button.disabled = false;
    }
  }

  $('reparseAll').onclick = reparseOutdated;
  $('reparseUnknownDates').onclick = reparseUnknownDates;

  return {remove, reparse};
})();
