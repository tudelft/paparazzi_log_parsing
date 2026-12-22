// What /api/logs/<id> says about the logs of this flight: the date set by hand, whether the user may set the date or
// delete the log, until when it is kept, and its parsing status.
// From flight-*.js: D, EditFlight, MoreMenu, Overview.
window.LogInfo = (() => {
  const byLog = new Map();

  // null when the user may not see the log, or on an error
  async function request(logId) {
    try {
      const response = await fetch('/api/logs/' + logId);
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  }

  const canEditDate = () => !!byLog.get(D.log_id)?.can_edit_date;

  // Then shows what the user may do with the logs
  async function load() {
    const logIds = [...new Set((D.entry.sources || []).map(source => source.log_id))];
    const answers = await Promise.all(logIds.map(request));
    byLog.clear();
    answers.forEach((info, i) => {
      if (info) byLog.set(logIds[i], info);
    });
    if (canEditDate()) Overview.render();
    EditFlight.renderButton();
    MoreMenu.render();
  }

  return {canEditDate, load, of: logId => byLog.get(logId), request};
})();
