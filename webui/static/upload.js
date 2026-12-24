// Upload dialog, opened by "Upload" in the header (theme.js) or by dropping files on a page. Logs are sent in
// batches to /api/upload; fingerprinting and parsing then run on the server. "Your recent uploads" follows their
// parsing. When a batch is sent, a 'logsuploaded' event lets the open page refresh (the Logs list, the Logbook).
// Other files (photos, videos, documents) go to AttachmentFiles.review (attachments.js), which matches them to flights.
(function () {
  const MAV_SINGLE = /\.(ulg|bin|tlog|bfl|bbl)$/i;
  const UPLOAD_CONCURRENCY = 3;
  const PAIRS_PER_POST = 20;
  const MAX_POST_BYTES = 64 * 1024 * 1024;
  let sendTotal = 0, sendDone = 0, sendActive = 0, recentTimer = null, back = null, tagField = null, afterUpload = null;
  // The attachment-*.js files in order, as in logbook.html; attachments.js comes after them
  const ATTACHMENT_PARTS = ['base', 'info', 'list', 'summary', 'category', 'targets', 'sending', 'upload-targets',
    'upload', 'edit-links', 'edit-media', 'edit', 'photo-time', 'video-time', 'file-time', 'review-rows', 'review'];
  const filesToReview = [];  // not opened yet
  let isReviewLoading = false;
  const $ = id => document.getElementById(id);

  function build() {
    back = document.createElement('div');
    back.className = 'upload-back';
    back.hidden = true;
    back.innerHTML = `<div class="upload-dialog" role="dialog" aria-modal="true" aria-labelledby="uploadTitle">
      <div class="dialog-header"><h2 id="uploadTitle">Upload</h2><button type="button" id="uploadClose">Close</button></div>
      <div class="upload-tags" title="The flights of the logs you upload next get these tags (#368); a new name makes a new tag">
        <span>Tags <span class="mute">(optional, for the logs you upload next)</span></span><div id="uploadTags"></div></div>
      <div class="upload-zone" id="uploadZone">
        <strong>Drop log files, zips or folders here</strong>
        Paparazzi .data + .log, PX4 .ulg, ArduPilot .bin / .log, MAVLink .tlog, Betaflight/INDIFlight .bfl / .bbl.
        Photos, videos and documents are matched to your flights by when they were made.
        <div class="upload-buttons"><button type="button" class="primary" id="uploadPickFiles">Select files</button>
          <button type="button" id="uploadPickDir">Select folder</button></div>
        <input id="uploadFiles" type="file" multiple hidden>
        <input id="uploadDir" type="file" webkitdirectory hidden>
      </div>
      <details><summary>Help</summary>
        <p>Paparazzi .data and .log files must come as a pair with the same name; the other formats are uploaded on
        their own. Zips and folders may mix all of those. If a folder is named after one fleet aircraft, logs in its
        dated subfolders attach to it. Files are accepted quickly; fingerprinting, duplicates and parsing run in the
        background, so you can close this dialog once the files are sent. For hundreds of logs, drop a zip or a folder:
        picking thousands of files one by one can freeze the browser.</p>
        <p>The project is set from the aircraft (then the uploader, GCS operator or PIC). All logs you can see are
        listed under Directory ▾ → Logs.</p>
      </details>
      <div id="uploadBatch" hidden></div>
      <div id="uploadNotes"></div>
      <div class="upload-recent"><h3>Your recent uploads</h3><div id="uploadRecent" class="mute">Loading…</div></div>
    </div>`;
    document.body.appendChild(back);
    if (window.tagInput) tagField = window.tagInput($('uploadTags'), {placeholder: 'e.g. sim-study-3'});
    $('uploadClose').onclick = close;
    back.addEventListener('click', e => { if (e.target === back) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !back.hidden) close(); });
    const zone = $('uploadZone');
    // The whole dialog (and its backdrop) takes drops
    ['dragenter', 'dragover'].forEach(ev => back.addEventListener(ev, e => { e.preventDefault(); zone.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => back.addEventListener(ev, e => { e.preventDefault(); zone.classList.remove('over'); }));
    back.addEventListener('drop', e => { e.stopPropagation(); fromDrop(e); });
    $('uploadPickFiles').onclick = () => $('uploadFiles').click();
    $('uploadFiles').onchange = async e => {
      const list = e.target.files;
      if (!list || !list.length) return;
      const items = await itemsFromFileList(list, f => f.name);
      e.target.value = '';
      await uploadItems(items);
    };
    $('uploadPickDir').onclick = async () => {
      if (window.showDirectoryPicker) {
        try {
          const dir = await window.showDirectoryPicker();
          const items = [];
          paintPrepare(0);
          await walkDirHandle(dir, dir.name + '/', items);
          await uploadItems(items);
        } catch (err) {
          if (err && err.name !== 'AbortError')
            note(`<div><span class="badge error">error</span> <span class="mute">${esc(err.message || err)}</span></div>`);
        }
        return;
      }
      $('uploadDir').click();
    };
    $('uploadDir').onchange = async e => {
      const list = e.target.files;
      if (!list || !list.length) return;
      const items = await itemsFromFileList(list, f => f.webkitRelativePath || f.name);
      e.target.value = '';
      await uploadItems(items);
    };
  }

  function open(dropEvent) {
    if (!back) build();
    back.hidden = false;
    loadRecent();
    if (dropEvent) fromDrop(dropEvent);
    else $('uploadPickFiles').focus();
  }
  function close() {
    if (sendActive && !confirm('Logs are still being sent. Close anyway? The upload stops if you leave the page.')) return;
    back.hidden = true;
    clearTimeout(recentTimer);
  }

  // Your recent uploads with their parsing status, refreshed while something is still being checked or parsed
  async function loadRecent() {
    clearTimeout(recentTimer);
    if (!back || back.hidden) return;
    let rows = [];
    try {
      const r = await fetch('/api/logs?mine=1&limit=8');
      rows = r.ok ? (await r.json()).logs || [] : [];
    } catch (e) { rows = []; }
    let waiting = false;
    $('uploadRecent').innerHTML = rows.length ? rows.map(l => {
      const busy = l.status === 'queued' || l.status === 'parsing';
      waiting ||= busy;
      const state = l.status === 'error' ? `<span class="bad">failed</span>`
        : busy ? `<span class="busy">${l.status === 'parsing' ? 'parsing…' : 'waiting'}</span>`
        : `<span class="ok">parsed · ${l.num_flights || 0} flight${l.num_flights === 1 ? '' : 's'}</span>`;
      const href = l.first_flight_id && l.flight_rows === 1 ? `/flight/${l.first_flight_id}` : `/logs#log${l.id}`;
      return `<div class="row"><a href="${href}" title="${esc(l.name)}">${esc(l.name)}</a>${state}</div>`;
    }).join('') : '<span class="mute">None yet.</span>';
    if (waiting || sendActive) recentTimer = setTimeout(loadRecent, 3000);
  }

  // Groups: every zip or PX4/ArduPilot/tlog/Blackbox file alone, Paparazzi .data/.log paired by directory + name.
  function groupFiles(items) {
    const groups = new Map(), skipped = [];
    for (const {file, rel} of items) {
      const lower = rel.toLowerCase();
      if (lower.endsWith('.zip') || MAV_SINGLE.test(lower)) { groups.set(rel, [{file, rel}]); continue; }
      const m = rel.match(/^(.*)\.(data|log)$/i);
      if (!m) { skipped.push({file, rel}); continue; }
      if (!groups.has(m[1])) groups.set(m[1], []);
      groups.get(m[1]).push({file, rel});
    }
    return {groups: [...groups.values()], skipped};
  }

  function yieldToUi() { return new Promise(r => setTimeout(r, 0)); }

  function paintPrepare(seen, total) {
    const el = $('uploadBatch');
    el.hidden = false;
    el.textContent = total != null ? `Preparing ${seen} / ${total} files…` : `Preparing ${seen} files…`;
  }

  // files whose pieces wait for the connection to come back (ChunkedUpload)
  const waiting = new Set();
  function paintWait(rel, message) {
    if (message) waiting.add(rel); else waiting.delete(rel);
    paintBatch();
  }

  function paintBatch() {
    const el = $('uploadBatch');
    if (!sendTotal && !sendActive) { el.hidden = true; return; }
    el.hidden = false;
    if (sendActive)
      el.innerHTML = `<strong>Uploading… ${sendDone} of ${sendTotal} logs sent</strong> <progress max="${sendTotal}" value="${sendDone}"></progress>
        <span class="mute">Keep this page open until it is finished; the screen stays on meanwhile.</span>`
        + (waiting.size ? `<div>Connection lost: large files continue where they stopped once it is back.</div>` : '');
    else
      el.innerHTML = `<strong>Upload finished: ${sendDone} of ${sendTotal} logs sent.</strong>
        <span class="mute">Checking and parsing continue on the server; you can close this dialog.</span>`
        + (sendDone < sendTotal ? ` <span class="badge error">${sendTotal - sendDone} failed — see above</span>` : '');
  }

  function note(html) {
    const box = $('uploadNotes');
    box.insertAdjacentHTML('beforeend', html);
    while (box.children.length > 50) box.removeChild(box.firstChild);
  }

  function packJobs(jobs) {
    const packs = [];
    let cur = [], bytes = 0;
    const flush = () => { if (cur.length) { packs.push(cur); cur = []; bytes = 0; } };
    for (const g of jobs) {
      const isZip = g.length === 1 && g[0].rel.toLowerCase().endsWith('.zip');
      const gBytes = g.reduce((a, x) => a + x.file.size, 0);
      if (isZip) { flush(); packs.push([g]); continue; }
      if (cur.length && (cur.length >= PAIRS_PER_POST || bytes + gBytes > MAX_POST_BYTES)) flush();
      cur.push(g);
      bytes += gBytes;
    }
    flush();
    return packs;
  }

  // Large files are first sent in pieces (resumed after a lost connection, ChunkedUpload in theme.js); the batch then
  // names them by upload id next to the small files.
  async function postBatch(pack) {
    sendActive++;
    paintBatch();
    const n = pack.length;
    const names = pack.map(g => g[0].rel.replace(/\.(data|log)$/i, ''));
    const failAll = why => note(`<div><span class="badge error">failed</span> <span>${esc(why)}:</span> <span class="mute">${names.map(esc).join(', ')}</span></div>`);
    let arrived = 0;
    const fd = new FormData();
    try {
      for (const g of pack)
        for (const {file, rel} of g) {
          if (file.size <= ChunkedUpload.THRESHOLD) { fd.append('files', file, file.name); fd.append('names', rel); continue; }
          const id = await ChunkedUpload.send(file, {onwait: message => paintWait(rel, message)}).promise;
          fd.append('chunked', id); fd.append('chunked_names', rel);
        }
    } catch (error) {
      failAll(error.message);
      sendActive--; paintBatch();
      return;
    }
    for (const tag of tagField ? tagField.values : []) fd.append('tags', tag);
    return new Promise(resolve => {
      const xhr = new XMLHttpRequest();
      xhr.addEventListener('loadend', KeepAwake.hold());
      xhr.open('POST', '/api/upload');
      xhr.onload = () => {
        if (xhr.status === 401) { location.href = '/login'; return; }
        try {
          const body = JSON.parse(xhr.responseText);
          if (body.results) {
            arrived = n;
            for (const r of body.results) {
              if (r.status === 'rejected' || r.status === 'error')
                note(`<div><span class="badge error">${esc(r.status)}</span> <span class="mute">${esc(r.name)}${r.reason ? ' — ' + esc(r.reason) : ''}</span></div>`);
            }
          } else failAll(body.error || ('server error ' + xhr.status));
        } catch { failAll(xhr.status === 413 ? 'too large for the server' : 'server error ' + xhr.status); }
        resolve();
      };
      xhr.onerror = () => { failAll('connection lost'); resolve(); };
      xhr.send(fd);
    }).finally(() => { sendActive--; sendDone += arrived; paintBatch(); });
  }

  async function itemsFromFileList(list, relFn) {
    const items = [], n = list.length;
    paintPrepare(0, n);
    for (let i = 0; i < n; i++) {
      items.push({file: list[i], rel: relFn(list[i])});
      if ((i & 31) === 0) { paintPrepare(i + 1, n); await yieldToUi(); }
    }
    return items;
  }

  async function uploadItems(items) {
    const since = new Date(Date.now() - 10 * 60000).toISOString().slice(0, 19) + 'Z';  // allows for a clock offset
    paintPrepare(items.length, items.length);
    await yieldToUi();
    const {groups, skipped} = groupFiles(items);
    // other files are matched to flights in a review step; hidden and system files are left out
    const others = skipped.filter(x => !/(^|\/)(\.|Thumbs\.db$|desktop\.ini$)/i.test(x.rel)).map(x => x.file);
    if (others.length) {
      const what = `${others.length} other file${others.length === 1 ? '' : 's'} (photos, videos, documents)`;
      if (!groups.length) { close(); reviewFiles(others); }
      else {  // with logs: match once those are parsed, so their flights can be found
        note(`<div class="mute">${what}: matched to your flights once these logs are parsed</div>`);
        afterParsing().then(() => reviewFiles(others));
      }
    }
    const jobs = [];
    let incomplete = 0;
    for (const g of groups) {
      const one = g.length === 1 ? g[0].rel.toLowerCase() : '';
      const isZip = one.endsWith('.zip');
      const isMav = MAV_SINGLE.test(one);
      const isLoneLog = /\.log$/.test(one);
      if (!isZip && !isMav && !isLoneLog && !(g.some(x => /\.data$/i.test(x.rel)) && g.some(x => /\.log$/i.test(x.rel)))) {
        incomplete++;
        continue;
      }
      jobs.push(g);
    }
    if (incomplete)
      note(`<div><span class="badge error">rejected</span> <span class="mute">${incomplete} skipped — Paparazzi logs need both a .data and a matching .log file</span></div>`);
    if (!jobs.length) { paintBatch(); return; }
    // in name order (LOG00015 before LOG00018), so the logs and their flights are numbered roughly in that order
    jobs.sort((a, b) => a[0].rel.localeCompare(b[0].rel, undefined, {numeric: true, sensitivity: 'base'}));
    const packs = packJobs(jobs);
    sendTotal += jobs.length;
    paintBatch();
    let next = 0;
    async function run() {
      while (next < packs.length) {
        const pack = packs[next++];
        await postBatch(pack);
        await yieldToUi();
      }
    }
    await Promise.all(Array.from({length: Math.min(UPLOAD_CONCURRENCY, packs.length)}, run));
    // all sent: if this page is left before the logs are parsed, the next page asks about them once they are
    // (preflight.js visit); never during the upload
    try { if (!sessionStorage.getItem('preflight.upload')) sessionStorage.setItem('preflight.upload', since); } catch (e) {}
    window.dispatchEvent(new Event('logsuploaded'));
    loadRecent();
    if (!afterUpload) {  // once parsed: ask for missing dates and locations, then the pre-flight inspection
      afterUpload = afterParsing().then(() => { afterUpload = null; askDetails(since); });
    }
  }

  async function readEntry(entry, path, out) {
    if (entry.isFile) {
      const file = await new Promise((ok, no) => entry.file(ok, no));
      out.push({file, rel: path + entry.name});
      if (out.length % 40 === 0) { paintPrepare(out.length); await yieldToUi(); }
      return;
    }
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!batch.length) break;
      for (const e of batch) await readEntry(e, path + entry.name + '/', out);
    }
  }

  async function walkDirHandle(handle, prefix, items) {
    for await (const child of handle.values()) {
      const rel = prefix + child.name;
      if (child.kind === 'directory') await walkDirHandle(child, rel + '/', items);
      else if (child.kind === 'file') items.push({file: await child.getFile(), rel});
      if (items.length && items.length % 40 === 0) { paintPrepare(items.length); await yieldToUi(); }
    }
  }

  // Dropped files: read the entries first (the browser drops them after this event)
  // Resolves when everything sent is in and none of your recent logs is queued or parsing (twice in a row), or after
  // 15 minutes.
  async function afterParsing() {
    const until = Date.now() + 15 * 60000;
    let quiet = 0;
    while (Date.now() < until && quiet < 2) {
      await new Promise(r => setTimeout(r, 3000));
      if (sendActive) { quiet = 0; continue; }
      try {
        const r = await fetch('/api/logs?mine=1&limit=50');
        const rows = r.ok ? (await r.json()).logs || [] : [];
        quiet = rows.some(l => l.status === 'queued' || l.status === 'parsing') ? 0 : quiet + 1;
      } catch (e) { quiet = 0; }
    }
  }

  // first the dates: the pre-flight dialog only knows dated flights
  function askDetails(since) {
    const go = () => window.Incomplete.open({since}).catch(() => {}).then(() => askPreflight(since));
    if (window.Incomplete) { go(); return; }
    const tag = document.createElement('script');
    tag.src = '/incomplete.js';
    tag.onload = go;
    document.head.appendChild(tag);
  }

  function askPreflight(since) {
    const go = () => { try { sessionStorage.removeItem('preflight.upload'); } catch (e) {} window.Preflight.open({since}); };
    if (window.Preflight) { go(); return; }
    const tag = document.createElement('script');
    tag.src = '/preflight.js';
    tag.onload = go;
    document.head.appendChild(tag);
  }

  function loadAttachmentScripts() {
    const load = src => new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = src;
      tag.async = false;  // they run in this order
      tag.onload = resolve;
      tag.onerror = reject;
      document.head.appendChild(tag);
    });
    const sources = [...ATTACHMENT_PARTS.map(part => `/attachment-${part}.js`), '/attachments.js'];
    return Promise.allSettled(sources.map(load)).then(results => results.every(({status}) => status === 'fulfilled'));
  }

  // Files that come while the scripts load, or before a load that failed, wait for the next one
  async function reviewFiles(files) {
    filesToReview.push(...files);
    if (isReviewLoading || !filesToReview.length) return;
    if (!window.AttachmentFiles?.review) {
      isReviewLoading = true;
      const isLoaded = await loadAttachmentScripts();
      isReviewLoading = false;
      if (!isLoaded) {
        delete window.AttachmentFiles;  // a part of it is missing
        showReviewError();
        return;
      }
    }
    $('uploadReviewError')?.remove();
    window.AttachmentFiles.review(filesToReview.splice(0));
  }
  function showReviewError() {
    open();
    $('uploadReviewError')?.remove();
    note(`<div id="uploadReviewError"><span class="badge error">error</span>
      ${filesToReview.length} other file(s) not opened: no connection.
      <button type="button">Try again</button></div>`);
    $('uploadReviewError').querySelector('button').onclick = () => {
      close();
      reviewFiles([]);
    };
  }

  async function fromDrop(e) {
    const entries = [...(e.dataTransfer?.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    const plain = entries.length ? [] : [...(e.dataTransfer?.files || [])];
    const items = [];
    paintPrepare(0);
    for (const en of entries) await readEntry(en, '', items);
    for (const file of plain) items.push({file, rel: file.name});
    await uploadItems(items);
  }

  // busy: sending, or waiting for this upload's logs to be parsed (then this page asks itself)
  window.LogUpload = {open, busy: () => sendActive > 0 || !!afterUpload};
})();
