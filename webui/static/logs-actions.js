// Re-parse and Delete of one log (⋯), and the re-parse tools for many in Manage ▾ (administrators).
// From logs-state.js: LogsState, $. From logs-ask-dialog.js: LogsAskDialog. From logs-list.js: LogsList.
window.LogsActions = (() => {
  const state = LogsState;

  // Gives false when it failed, and says why in a dialog titled with what was asked
  async function send(title, method, url, body) {
    try {
      const response = await state.sendJson(method, url, body);
      if (response.ok) return true;
      LogsAskDialog.tell(title, await state.refusal(response, 'The server refused it.'));
    } catch (error) {
      LogsAskDialog.tell(title, `Could not reach the server: ${error.message}`);
    }
    return false;
  }

  async function reparse(log) {
    await send('Re-parse', 'POST', `/api/logs/${log.id}/reparse`);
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
    if (await send('Delete log', 'DELETE', `/api/logs/${log.id}`, reason)) state.openLogs.delete(log.id);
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
    await send('Re-parse outdated', 'POST', '/api/reparse-outdated');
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

  const FIRMWARE_COMMITS = 'Find firmware commits';

  async function retryFirmwareCommits() {
    const isSure = await LogsAskDialog.ask({
      title: FIRMWARE_COMMITS,
      text: 'Look up the firmware commits that were not found before again on GitHub? The logs are not re-parsed. '
        + 'This runs in the background and can take a while.',
      okLabel: 'Find',
    });
    if (!isSure) return;
    try {
      const response = await fetch('/api/retry-firmware-commits', {method: 'POST'});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'The server refused it.');
      LogsAskDialog.tell(FIRMWARE_COMMITS, result.logs ? `Looking up the commits of ${result.logs} log${result.logs === 1 ? '' : 's'}.`
        : 'No logs with a missing firmware commit.');
    } catch (error) {
      LogsAskDialog.tell(FIRMWARE_COMMITS, `Could not look up the commits: ${error.message}`);
    }
  }

  $('retryFirmwareCommits').onclick = retryFirmwareCommits;
  $('reparseAll').onclick = reparseOutdated;
  $('reparseUnknownDates').onclick = reparseUnknownDates;

  return {remove, reparse};
})();
