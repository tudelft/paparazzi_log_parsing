// Keep the screen on while uploads run, so a phone does not lock (and stop the upload) on its own. Each upload request
// calls KeepAwake.hold() and later the release function it got back; the wake lock is held while any request runs and
// is asked for again when the page becomes visible (browsers drop it when the page is hidden). Browsers without the
// Screen Wake Lock API just carry on as before. A short delay before letting go bridges the gap between two requests.
window.KeepAwake = (() => {
  let holds = 0, lock = null, asking = false, letGo = null;
  async function acquire() {
    if (!holds || lock || asking || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    asking = true;
    try {
      const got = await navigator.wakeLock.request('screen');
      got.addEventListener('release', () => { if (lock === got) lock = null; });
      if (holds) lock = got; else got.release();
    } catch (e) {}  // refused (battery saver, policy): uploads run as before
    asking = false;
  }
  document.addEventListener('visibilitychange', acquire);
  return {
    hold() {
      holds++;
      clearTimeout(letGo);
      acquire();
      let done = false;
      return () => {
        if (done) return;
        done = true;
        if (--holds) return;
        letGo = setTimeout(() => { if (!holds && lock) { lock.release(); lock = null; } }, 2000);
      };
    },
  };
})();

// Resumable uploads (server: logbook/chunked.py). A file larger than ChunkedUpload.THRESHOLD is sent in pieces; when a
// piece fails (connection lost, phone locked) it is sent again from what arrived, after a pause that is cut short when
// the page is visible or online again. send(file, {onprogress(sent, total), onwait(message or null)}) returns
// {promise, abort()}: the promise gives the upload id for the upload route, or fails with the server's error, with
// "connection lost" after about 20 minutes of failed attempts, or with {cancelled: true} after abort().
window.ChunkedUpload = (() => {
  const PIECE = 8 << 20;
  const ATTEMPTS = 40;
  function request(method, url, body, onprogress, track) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      track(xhr);
      xhr.open(method, url);
      if (typeof body === 'string') xhr.setRequestHeader('Content-Type', 'application/json');
      if (onprogress) xhr.upload.onprogress = event => onprogress(event.loaded);
      xhr.onload = () => {
        let json = {};
        try { json = JSON.parse(xhr.responseText); } catch (e) {}
        resolve({status: xhr.status, json});
      };
      xhr.onerror = xhr.ontimeout = () => resolve({status: 0, json: {}});
      xhr.onabort = () => reject(Object.assign(Error('Cancelled.'), {cancelled: true}));
      xhr.send(body);
    });
  }
  // a pause that ends early when the page comes back or the network returns
  function pause(ms, hold) {
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', visible);
        window.removeEventListener('online', done);
        resolve();
      };
      const visible = () => { if (document.visibilityState === 'visible') done(); };
      const timer = setTimeout(done, ms);
      document.addEventListener('visibilitychange', visible);
      window.addEventListener('online', done);
      hold(done);  // abort() ends the pause at once
    });
  }
  function send(file, {onprogress = () => {}, onwait = () => {}} = {}) {
    let current = null, stopped = false, wake = null;
    const track = xhr => { current = xhr; };
    const cancelled = () => Object.assign(Error('Cancelled.'), {cancelled: true});
    async function attempt(method, url, body, progress) {
      for (let failures = 0; ; failures++) {
        if (stopped) throw cancelled();
        const r = await request(method, url, body, progress, track);
        if (r.status === 401) { location.href = '/login'; throw Error('Signed out.'); }
        const retry = !r.status || r.status >= 500 || r.status === 429 || (r.status === 400 && 'received' in r.json);
        if (!retry || failures + 1 >= ATTEMPTS) {
          onwait(null);
          if (!retry || r.status) return r;
          throw Error('connection lost');
        }
        onwait('Connection lost; the upload continues when it is back…');
        await pause(Math.min(30000, 1000 * 2 ** Math.min(failures + 1, 5)), done => { wake = done; });
        if (stopped) throw cancelled();
      }
    }
    const fail = r => Error(r.json.error || 'server error ' + r.status);
    const promise = (async () => {
      const release = KeepAwake.hold();
      try {
        const started = await attempt('POST', '/api/chunked-uploads', JSON.stringify({size: file.size}));
        if (started.status !== 201) throw fail(started);
        const id = started.json.id;
        let offset = 0;
        onprogress(0, file.size);
        while (offset < file.size) {
          const from = offset;
          const r = await attempt('PUT', `/api/chunked-uploads/${id}?offset=${from}`,
            file.slice(from, Math.min(from + PIECE, file.size)), loaded => onprogress(from + loaded, file.size));
          if (r.status !== 200 && r.status !== 409) throw fail(r);
          if (typeof r.json.received !== 'number' || (r.status === 409 && r.json.received === from)) throw fail(r);
          offset = r.json.received;  // 409: the server has more (or less) than we thought; continue from there
          onprogress(offset, file.size);
        }
        return id;
      } finally { release(); }
    })();
    return {promise, abort() { stopped = true; if (current) current.abort(); if (wake) wake(); }};
  }
  return {THRESHOLD: PIECE, send};
})();
