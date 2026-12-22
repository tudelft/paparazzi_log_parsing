// Keeps the screen on while uploads run, so a phone does not lock (and stop the upload) on its own. Each upload request
// calls KeepAwake.hold() and later the release function it got back; the wake lock is held while any request runs and
// is asked for again when the page becomes visible (browsers drop it when the page is hidden). Browsers without the
// Screen Wake Lock API just carry on.
window.KeepAwake = (() => {
  const RELEASE_DELAY_MS = 2000;  // bridges the gap between two requests
  let holds = 0;
  let lock = null;
  let isAsking = false;
  let releaseTimer = null;

  async function acquire() {
    if (!holds || lock || isAsking || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    isAsking = true;
    try {
      const newLock = await navigator.wakeLock.request('screen');
      newLock.addEventListener('release', () => {
        if (lock === newLock) lock = null;
      });
      if (holds) lock = newLock;
      else newLock.release();
    } catch (error) {}  // refused (battery saver, policy): uploads run without it
    isAsking = false;
  }

  function releaseLock() {
    if (holds || !lock) return;
    lock.release();
    lock = null;
  }

  function hold() {
    holds++;
    clearTimeout(releaseTimer);
    acquire();
    let isReleased = false;
    return () => {
      if (isReleased) return;
      isReleased = true;
      holds--;
      if (!holds) releaseTimer = setTimeout(releaseLock, RELEASE_DELAY_MS);
    };
  }

  document.addEventListener('visibilitychange', acquire);
  return {hold};
})();
