// The notice about logs that are still parsed.
// While logs wait for (re-)parsing the logbook is not final: re-parsed logs show their previous results and new
// uploads are missing. The notice checks every 10 s and reloads the logbook once the queue is empty.
let parseNoticeTimer = null;
async function checkParsing() {
  clearTimeout(parseNoticeTimer);
  let st;
  try { st = await fetch('/api/status').then(r => r.ok ? r.json() : null); } catch (e) { st = null; }
  const c = st?.counts || {};
  const pending = (c.queued || 0) + (c.parsing || 0), total = Object.values(c).reduce((a, b) => a + b, 0);
  const wasShown = !$('parseNotice').hidden;
  $('parseNotice').hidden = !pending;
  if (pending) {
    $('parseNotice').innerHTML = `<strong>Parsing logs:</strong> ${pending} of ${total} logs are still waiting or being parsed;
      results may change and new uploads appear when they are done. <a href="/logs">Logs</a>`;
    parseNoticeTimer = setTimeout(checkParsing, 10000);
  } else if (wasShown) {
    loadFlights();
  }
}
