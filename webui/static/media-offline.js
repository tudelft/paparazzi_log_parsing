// Keep offline (Video ▾, a video's ⋯): whole videos copied into this browser's Cache Storage and played from there,
// for replay over a slow link (eduVPN, 4G). They stay until removed. Needs a secure context (HTTPS or localhost).
window.MediaOffline = (() => {
  const CACHE = 'replay-videos';
  const kept = new Set();         // ids of the videos with a copy
  const downloads = new Map();    // id -> {done, total, abort} of the copies being made
  let lastError = '';
  let scheduledPaint = 0;

  const isAvailable = () => 'caches' in window && window.isSecureContext;
  const isKept = file => kept.has(file.id);
  const isDownloading = file => downloads.has(file.id);
  const openCache = () => caches.open(CACHE);

  async function loadKept() {
    if (!isAvailable()) return;
    kept.clear();
    for (const request of await (await openCache()).keys()) {
      const [, , , id] = new URL(request.url).pathname.split('/');  // /api/attachments/<id>/view
      kept.add(+id);
    }
  }

  // ---- The source of a <video>: the kept copy (seeking needs no network), else the server's file
  async function sourceUrl(file) {
    const url = MediaFiles.viewUrl(file);
    if (!isKept(file)) return url;
    const copy = await (await openCache()).match(url).catch(() => null);
    if (copy) return URL.createObjectURL(await copy.blob());
    kept.delete(file.id);
    return url;
  }
  function releaseUrl(url) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }
  function clearSource(video) {
    releaseUrl(video.src);
    video.removeAttribute('src');
  }
  async function setSource(video, file) {
    clearSource(video);
    const wanted = video.dataset.media = String(file.id);
    const url = await sourceUrl(file);
    const stillWanted = video.dataset.media === wanted && video.isConnected;
    if (stillWanted) video.src = url;
    else releaseUrl(url);
  }

  // ---- Making and removing copies
  async function keep(file) {
    if (!isAvailable() || isKept(file) || isDownloading(file)) return;
    const download = {done: 0, total: file.size_bytes || 0, abort: new AbortController()};
    downloads.set(file.id, download);
    lastError = '';
    paint();
    try {
      navigator.storage?.persist?.().catch(() => {});  // so the browser does not drop it when space runs low
      await copyToCache(file, download);
      kept.add(file.id);
      MediaPanels.reloadSource(file);
    } catch (error) {
      if (!download.abort.signal.aborted) lastError = `${file.filename}: ${failureText(error)}`;
    } finally {
      downloads.delete(file.id);
      paint();
    }
  }
  async function copyToCache(file, download) {
    const url = MediaFiles.viewUrl(file);
    const response = await fetch(url, {signal: download.abort.signal});
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    download.total = +response.headers.get('Content-Length') || download.total;
    const countBytes = new TransformStream({
      transform(chunk, output) {
        download.done += chunk.length;
        output.enqueue(chunk);
        schedulePaint();
      },
    });
    const headers = {'Content-Type': response.headers.get('Content-Type') || 'video/mp4'};
    await (await openCache()).put(url, new Response(response.body.pipeThrough(countBytes), {headers}));
  }
  const failureText = error => error.name === 'QuotaExceededError'
    ? 'not enough space in this browser' : 'the download broke off (connection lost?); try again';
  async function remove(file) {  // also stops a copy being made
    downloads.get(file.id)?.abort.abort();
    if (isAvailable()) await (await openCache()).delete(MediaFiles.viewUrl(file));
    kept.delete(file.id);
    paint();
  }

  // ---- The Keep offline line of Video ▾, for the chosen videos
  function schedulePaint() {  // progress, at most once a frame
    scheduledPaint ||= requestAnimationFrame(() => {
      scheduledPaint = 0;
      paint();
    });
  }
  function paint() {
    const line = $('msOffline');
    if (!line) return;
    const chosen = MediaFiles.chosenVideos();
    line.hidden = !isAvailable() || !chosen.length;
    if (line.hidden) return;
    const copied = chosen.filter(isKept), missing = chosen.filter(file => !isKept(file));
    const parts = [`<span class="mute">${esc(statusText(chosen, copied))}</span>`];
    if (downloads.size) {
      parts.push('<button type="button" class="ms-fix" data-offline="stop">Stop</button>');
    } else {
      if (missing.length) parts.unshift(keepButton(missing));
      if (copied.length) parts.push(removeButton(copied));
    }
    if (lastError) parts.push(`<span class="ms-offline-error" title="${esc(lastError)}">${esc(lastError)}</span>`);
    line.innerHTML = parts.join(' ');
    line.onclick = event => {
      event.stopPropagation();  // the line is drawn again at once: the menu would take the click for one outside it
      runAction(event.target.closest('[data-offline]')?.dataset.offline, copied, missing);
    };
  }
  const sizeText = files => fmtBytes(files.reduce((sum, file) => sum + (file.size_bytes || 0), 0));
  function statusText(chosen, copied) {
    if (downloads.size) {
      const all = [...downloads.values()];
      const done = all.reduce((sum, download) => sum + download.done, 0);
      const total = all.reduce((sum, download) => sum + download.total, 0);
      return `Keeping… ${Math.floor(100 * done / Math.max(1, total))}%`;
    }
    if (!copied.length) return '';
    const count = copied.length === chosen.length ? 'Kept' : `${copied.length} of ${chosen.length} kept`;
    return `${count} offline (${sizeText(copied)})`;
  }
  function keepButton(files) {
    const [which, them] = files.length > 1 ? [`these ${files.length} videos`, 'them'] : ['this video', 'it'];
    const help = `Download ${which} into this browser, so the replay plays ${them} without the network (eduVPN, 4G). `
      + 'Kept until removed';
    return `<button type="button" class="ms-fix" data-offline="keep"
      title="${help}">Keep offline (${sizeText(files)})</button>`;
  }
  function removeButton(files) {
    return `<button type="button" class="ms-fix" data-offline="remove"
      title="Remove the kept ${files.length > 1 ? 'copies' : 'copy'} from this browser">Remove</button>`;
  }
  async function runAction(action, copied, missing) {
    if (action === 'keep') {
      for (const file of missing) await keep(file);  // one at a time: the link is the limit
    } else if (action === 'stop') {
      for (const download of downloads.values()) download.abort.abort();
    } else if (action === 'remove') {
      for (const file of copied) await remove(file);
    }
  }

  return {isAvailable, isKept, isDownloading, loadKept, setSource, clearSource, keep, remove, paint};
})();
