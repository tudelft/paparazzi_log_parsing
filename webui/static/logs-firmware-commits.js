// Manage ▾ → Find firmware commits… (administrators): starts the lookup and shows its progress and result.
// From logs-state.js: $. From logs-ask-dialog.js: LogsAskDialog.
window.LogsFirmwareCommits = (() => {
  const URL = '/api/retry-firmware-commits';
  const TITLE = 'Find firmware commits';
  const POLL_MS = 2000;
  let nextPoll;

  const logs = count => `${count} log${count === 1 ? '' : 's'}`;

  async function request(method) {
    const response = await fetch(URL, {method});
    const answer = await response.json();
    if (!response.ok) throw new Error(answer.error || 'The server refused it.');
    return answer;
  }

  function statusText({running, failed, done, total, found, unanswered, waiting}) {
    if (running) {
      const waitingText = waiting ? ' Now waiting for GitHub\'s limit on searches.' : '';
      return `Checked ${done} of ${logs(total)}, commits found for ${found}.${waitingText} This can take a while. You can close this: `
        + 'it goes on in the background, and Find firmware commits… shows the progress again.';
    }
    if (failed) return `Stopped by an error after ${done} of ${logs(total)}; commits found for ${found}. Try again later.`;
    const missing = total - found - unanswered;
    const missingText = missing ? ` For ${logs(missing)} the commit is in none of the repositories.` : '';
    const unansweredText = unanswered ? ` For ${logs(unanswered)} GitHub gave no complete answer, usually because of its`
      + ' limit on searches: try again in an hour.' : '';
    return `Done: commits found for ${found} of ${logs(total)}.${missingText}${unansweredText}`;
  }

  function show(status) {
    LogsAskDialog.tell(TITLE, statusText(status));
    if (status.running) pollLater();
  }

  function pollLater() {
    clearTimeout(nextPoll);
    nextPoll = setTimeout(poll, POLL_MS);
  }

  async function poll() {
    // Closed, or open for something else
    if (!$('askDialog').open || $('askTitle').textContent !== TITLE) return;
    try {
      const status = await request('GET');
      $('askText').textContent = statusText(status);
      if (status.running) pollLater();
    } catch (error) {
      pollLater();  // the server may be restarting
    }
  }

  async function open() {
    try {
      const status = await request('GET');
      if (status.running) return show(status);
      const last = status.total ? ` Last time: ${status.found} of ${logs(status.total)} found.` : '';
      const isSure = await LogsAskDialog.ask({
        title: TITLE,
        text: 'Search GitHub again for the firmware commits that were not found before? The flight pages then link to '
          + `the commit. The logs are not re-parsed.${last}`,
        okLabel: 'Find',
      });
      if (!isSure) return;
      const {logs: count} = await request('POST');
      if (!count) return LogsAskDialog.tell(TITLE, 'No logs with a missing firmware commit.');
      show(await request('GET'));
    } catch (error) {
      LogsAskDialog.tell(TITLE, `Could not look up the commits: ${error.message}`);
    }
  }

  $('retryFirmwareCommits').onclick = open;
})();
