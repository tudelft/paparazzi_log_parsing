// The notice that logs still wait for parsing: until then a re-parsed log shows its previous results and new uploads
// are missing. The Logbook loads again once the queue is empty.
// From logbook-state.js: $. From logbook-page.js: LogbookPage.
window.LogbookParsing = (() => {
  const CHECK_EVERY_MS = 10000;
  let timer = null;

  async function logCounts() {
    try {
      const response = await fetch('/api/status');
      return (response.ok && (await response.json())?.counts) || {};
    } catch (error) {
      return {};
    }
  }

  async function check() {
    clearTimeout(timer);
    const counts = await logCounts();
    const pending = (counts.queued || 0) + (counts.parsing || 0);
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
    const notice = $('parseNotice');
    const wasShown = !notice.hidden;
    notice.hidden = !pending;
    if (pending) {
      notice.innerHTML = `<strong>Parsing logs:</strong> ${pending} of ${total} logs are still waiting or being parsed;
        results may change and new uploads appear when they are done. <a href="/logs">Logs</a>`;
      timer = setTimeout(check, CHECK_EVERY_MS);
      return;
    }
    if (wasShown) LogbookPage.load();
  }

  return {check};
})();
