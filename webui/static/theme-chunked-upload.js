// Resumable uploads (server: logbook/chunked.py). A file larger than ChunkedUpload.THRESHOLD is sent in pieces; when a
// piece fails (connection lost, phone locked) it is sent again from what arrived, after a pause that is cut short when
// the page is visible or online again. send(file, {onprogress(sent, total), onwait(message or null)}) returns
// {promise, abort()}: the promise gives the upload id for the upload route, or fails with the server's error, with
// "connection lost" after about 20 minutes of failed attempts, or with {cancelled: true} after abort().
// From theme-keep-awake.js: KeepAwake.
window.ChunkedUpload = (() => {
  const PIECE_BYTES = 8 << 20;
  const MAX_ATTEMPTS = 40;
  const MAX_PAUSE_MS = 30000;
  const LOST_MESSAGE = 'Connection lost; the upload continues when it is back…';

  const cancelled = () => Object.assign(Error('Cancelled.'), {cancelled: true});
  const serverError = answer => Error(answer.json.error || 'server error ' + answer.status);
  const pauseMs = failures => Math.min(MAX_PAUSE_MS, 1000 * 2 ** Math.min(failures, 5));

  function parseJson(text) {
    try {
      return JSON.parse(text);
    } catch (error) {
      return {};
    }
  }

  // The answer {status, json}; status 0 when there was none. track(xhr) gets the request, for abort().
  function request(method, url, body, onprogress, track) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      track(xhr);
      xhr.open(method, url);
      if (typeof body === 'string') xhr.setRequestHeader('Content-Type', 'application/json');
      if (onprogress) xhr.upload.onprogress = event => onprogress(event.loaded);
      xhr.onload = () => resolve({status: xhr.status, json: parseJson(xhr.responseText)});
      xhr.onerror = xhr.ontimeout = () => resolve({status: 0, json: {}});
      xhr.onabort = () => reject(cancelled());
      xhr.send(body);
    });
  }

  // A pause that ends early when the page comes back or the network returns; track(end) gets the function that ends it
  // at once, for abort()
  function pause(ms, track) {
    return new Promise(resolve => {
      const end = () => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', endWhenVisible);
        window.removeEventListener('online', end);
        resolve();
      };
      const endWhenVisible = () => {
        if (document.visibilityState === 'visible') end();
      };
      const timer = setTimeout(end, ms);
      document.addEventListener('visibilitychange', endWhenVisible);
      window.addEventListener('online', end);
      track(end);
    });
  }

  function isWorthRetrying(answer) {
    const hasPieceProblem = answer.status === 400 && 'received' in answer.json;
    return !answer.status || answer.status >= 500 || answer.status === 429 || hasPieceProblem;
  }

  function send(file, {onprogress = () => {}, onwait = () => {}} = {}) {
    let currentRequest = null;
    let endPause = null;
    let isStopped = false;

    // One request, again and again until the server answers it
    async function attempt(method, url, body, onpiece) {
      for (let failures = 1; ; failures++) {
        if (isStopped) throw cancelled();
        const answer = await request(method, url, body, onpiece, xhr => { currentRequest = xhr; });
        if (answer.status === 401) {
          location.href = '/login';
          throw Error('Signed out.');
        }
        const mayRetry = isWorthRetrying(answer);
        if (!mayRetry || failures >= MAX_ATTEMPTS) {
          onwait(null);
          if (!mayRetry || answer.status) return answer;
          throw Error('connection lost');
        }
        onwait(LOST_MESSAGE);
        await pause(pauseMs(failures), end => { endPause = end; });
        if (isStopped) throw cancelled();
      }
    }

    // Sends the piece from `offset`; gives how much of the file the server has now
    async function sendPiece(id, offset) {
      const piece = file.slice(offset, Math.min(offset + PIECE_BYTES, file.size));
      const answer = await attempt('PUT', `/api/chunked-uploads/${id}?offset=${offset}`, piece,
        loaded => onprogress(offset + loaded, file.size));
      const received = answer.json.received;
      // 409: the server has more (or less) than we thought; continue from there
      const isUsable = answer.status === 200 || (answer.status === 409 && received !== offset);
      if (!isUsable || typeof received !== 'number') throw serverError(answer);
      return received;
    }

    async function sendAll() {
      const release = KeepAwake.hold();
      try {
        const started = await attempt('POST', '/api/chunked-uploads', JSON.stringify({size: file.size}));
        if (started.status !== 201) throw serverError(started);
        let offset = 0;
        onprogress(0, file.size);
        while (offset < file.size) {
          offset = await sendPiece(started.json.id, offset);
          onprogress(offset, file.size);
        }
        return started.json.id;
      } finally {
        release();
      }
    }

    function abort() {
      isStopped = true;
      if (currentRequest) currentRequest.abort();
      if (endPause) endPause();
    }

    return {promise: sendAll(), abort};
  }

  return {THRESHOLD: PIECE_BYTES, send};
})();
