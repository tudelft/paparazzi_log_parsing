// After an upload, once its logs are parsed: asks for missing dates and locations (incomplete.js), then for the
// pre-flight inspection (preflight.js).
// From upload-recent.js, upload-sending.js: UploadRecent, UploadSending. From the theme: loadThemeScript().
window.UploadQuestions = (() => {
  const CHECK_EVERY_MS = 3000;
  const MAX_WAIT_MS = 15 * 60000;
  const UPLOAD_KEY = 'preflight.upload';  // also in preflight.js
  let isWaiting = false;

  // Waits until everything is sent and none of your recent logs is queued or parsing (twice in a row), or 15 minutes
  async function untilParsed() {
    const end = Date.now() + MAX_WAIT_MS;
    let quietChecks = 0;
    while (Date.now() < end && quietChecks < 2) {
      await new Promise(resolve => setTimeout(resolve, CHECK_EVERY_MS));
      const isQuiet = !UploadSending.isSending()
        && await UploadRecent.read(50).then(logs => !logs.some(UploadRecent.isBusy), () => false);
      quietChecks = isQuiet ? quietChecks + 1 : 0;
    }
  }

  // If this page is left before the logs are parsed, the next page asks about them once they are (preflight.js)
  function leaveForNextPage(since) {
    try {
      if (!sessionStorage.getItem(UPLOAD_KEY)) sessionStorage.setItem(UPLOAD_KEY, since);
    } catch (error) {}  // no storage: only this page asks
  }
  function forgetForNextPage() {
    try {
      sessionStorage.removeItem(UPLOAD_KEY);
    } catch (error) {}
  }

  // Gives false when the script does not load
  async function load(name, src) {
    if (window[name]) return true;
    return loadThemeScript(src).then(() => true, () => false);
  }

  // First the dates: the pre-flight dialog only knows dated flights
  async function ask(since) {
    if (!await load('Incomplete', '/incomplete.js')) return;
    await window.Incomplete.open({since}).catch(() => {});
    if (!await load('Preflight', '/preflight.js')) return;
    forgetForNextPage();
    window.Preflight.open({since});
  }

  // since: the start of the upload. During an earlier upload's wait nothing is added: its `since` covers this one
  async function askOnceParsed(since) {
    if (isWaiting) return;
    isWaiting = true;
    await untilParsed();
    isWaiting = false;
    ask(since);
  }

  return {askOnceParsed, isWaiting: () => isWaiting, leaveForNextPage, untilParsed};
})();
