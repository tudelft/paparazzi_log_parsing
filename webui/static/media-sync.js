// Media sync on the flight page (Path & charts): the videos and photos of the flight play and show in step with the
// replay. Every video is on by default and shows (over the map/3D view, or side by side) only while it runs at the
// shown time, at most two at once. Photos: a window with the photo the replay has reached (for PHOTO_HOLD_S, or until
// the next one; ‹ › step), thumbnails under the time slider at their time, and camera markers on the map and in 3D. The time of a file is its
// own (metadata + offset, GET /api/flights/<id>/media), changed with Sync… (PUT /api/attachments/<id>/sync).
// flight.html calls setup() once the flight is loaded, at(t) whenever the shown time changes (play loop, seeking),
// map2d() after drawing the map, scene3d() after building the 3D view, and link(url) for "Link to this view".
// Keep offline (Video ▾, a video's ⋯): whole videos copied into this browser's Cache Storage and played from there, for
// replay over a slow link (eduVPN, 4G); they stay until removed.
// URL: ?video=12,34 (chosen videos; none: video=none; without it all), ?vlayout=side, ?look=aircraft|north|free (360°), ?photos=0.
window.MediaSync = (() => {
  const MAX_RATE = 16;  // the highest playbackRate browsers accept; above it the video is moved by seeking
  const DRIFT_S = .3;   // a playing video further off the flight's time than this is moved back, ...
  const NUDGE_S = [.06, .02];  // ... and one further off than the first plays a little faster or slower until the second
  const COLORS = ['#e36209', '#8250df', '#1a7f37', '#bf3989', '#0969da', '#9a6700'];  // per video (lane band, window edge)
  const MAX_SHOWN = 2;   // windows at once; more videos running at the same time: the first two (onboard first)
  const WARM_S = 4;      // a video starting within this many seconds gets its (hidden) window ready
  const PHOTO_HOLD_S = 10;  // a photo stays in its window this long after its time (unless the next one comes)
  const LOOKS = {aircraft: 'With the aircraft', north: 'Fixed north', free: 'Free'};
  let items = [], base = NaN, now = null, layer2d = null, group3d = null, flightId = null, loaded = false;
  const panels = new Map();  // video id -> panel
  const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const el = id => document.getElementById(id) || window.TwoScreens?.doc()?.getElementById(id);  // also in the second window
  const params = () => new URLSearchParams(location.search);
  const setParam = (name, value) => {
    const url = new URL(location.href);
    value == null ? url.searchParams.delete(name) : url.searchParams.set(name, value);
    history.replaceState(history.state, '', url);
  };
  const startOf = m => m.start_utc ? Date.parse(m.start_utc) / 1000 : null;
  const flightTime = m => { const s = startOf(m); return s == null || !Number.isFinite(base) ? null : s - base; };
  const short = t => rel(t).replace(/\.\d$/, '');
  const tenths = s => {  // a UTC time [s] as a clock time with tenths of a second
    const d = new Date(Math.round(s * 10) * 100);
    return `${Times.time(d.toISOString(), {seconds: true})}.${d.getUTCMilliseconds() / 100}`;
  };
  const clock = m => m.start_utc ? Times.time(m.start_utc, {seconds: true}) : 'no time';
  const offsetText = s => !s ? '' : (s > 0 ? '+' : '−') + (Math.abs(s) >= 3600 && Math.abs(s) % 3600 === 0
    ? Math.abs(s) / 3600 + ' h' : Math.abs(+s.toFixed(2)) + ' s');
  const apart = (seconds, digits = 1) => {  // how far apart two times are: "1.3 s later", "4:06.2 earlier"
    const by = +Math.abs(seconds).toFixed(digits);
    return `${by < 60 ? `${by.toFixed(digits)} s` : lengthText(Math.floor(by)) + (by % 1).toFixed(1).slice(1)} ${seconds > 0 ? 'later' : 'earlier'}`;
  };
  // What the motor sound says about a video's time, against the given offset (the saved one, or the one in the dialog).
  const soundShift = (m, offset_s) => m.meta_start_utc || offset_s ? m.motor_sound.offset_s - (offset_s || 0) : null;
  const soundStart = m => (m.meta_start_utc ? Date.parse(m.meta_start_utc) / 1000 : 0) + m.motor_sound.offset_s;
  const soundError = m => ` (± ${Math.max(.1, m.motor_sound.error_s).toFixed(1)} s)`;
  const soundFits = (m, offset_s) => {
    const by = soundShift(m, offset_s);
    return `Motor sound fits ${by == null ? `a start at ${tenths(soundStart(m))}` : apart(by)}${soundError(m)}`;
  };
  const NO_SOUND = {  // why the motor sound says nothing
    'no-audio': () => 'this video has no sound', 'nothing-fits': () => 'nothing in the log fits it',
    'no-motor': m => m.origin === 'ground' ? 'the log has no motor speed' : 'the log has no motor data',
    'no-time': () => 'set a time first; a video from the ground is compared near its own time',
    unreadable: () => 'the video could not be read', error: () => 'comparing it failed',
  };
  const videos = () => items.filter(m => m.kind !== 'photo');
  const photos = () => items.filter(m => m.kind === 'photo' && flightTime(m) != null).sort((a, b) => flightTime(a) - flightTime(b));
  const photosOn = () => params().get('photos') !== '0';
  const playable = m => m.playable && m.kind !== 'photo';
  const colorOf = m => COLORS[Math.max(0, videos().indexOf(m)) % COLORS.length];
  const lengthText = s => !s ? '' : s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
    : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const span = () => [D.path[0]?.time_s, D.path[D.path.length - 1]?.time_s];
  const during = m => { const a = flightTime(m), [t0, t1] = span(); return a != null && a <= t1 && a + (m.duration_s || 0) >= t0; };
  const lookOf = m => LOOKS[params().get('look')] ? params().get('look') : m.origin === 'onboard' ? 'aircraft' : 'free';
  function tip(m) {  // the tooltip line of a file: origin, time and offset
    return [m.origin === 'onboard' ? 'Onboard' : 'Ground', m.kind === 'video360' ? '360°' : null,
      m.start_utc ? `starts ${tenths(startOf(m))}${m.offset_s ? ` (offset ${offsetText(m.offset_s)}${m.by_sound ? ', by motor sound' : ''})` : ''}` : 'no time in the file: Sync…']
      .filter(Boolean).join(' · ');
  }

  // ---- Offline copies: GET /view of the whole file into Cache Storage; a kept video plays from a local blob
  const OFFLINE = 'replay-videos';
  const viewUrl = m => `/api/attachments/${m.id}/view`;
  const kept = new Set(), keeping = new Map();  // ids with a copy; id -> {done, total, abort}
  let offlineError = '', offlinePaint = 0;
  const offlineOk = () => 'caches' in window && window.isSecureContext;
  async function loadKept() {
    if (!offlineOk()) return;
    kept.clear();
    for (const r of await (await caches.open(OFFLINE)).keys()) kept.add(+new URL(r.url).pathname.split('/')[3]);
  }
  async function srcOf(m) {  // the kept copy (seeking needs no network), else the server's file
    if (kept.has(m.id)) {
      const r = await (await caches.open(OFFLINE)).match(viewUrl(m)).catch(() => null);
      if (r) return URL.createObjectURL(await r.blob());
      kept.delete(m.id);
    }
    return viewUrl(m);
  }
  function setSrc(video, m) {  // after any earlier blob is let go
    if (video.src.startsWith('blob:')) URL.revokeObjectURL(video.src);
    video.removeAttribute('src');
    const want = video.dataset.media = String(m.id);
    srcOf(m).then(url => {
      if (video.dataset.media === want && video.isConnected) video.src = url;
      else if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    });
  }
  async function keep(m) {
    if (!offlineOk() || kept.has(m.id) || keeping.has(m.id)) return;
    const job = {done: 0, total: m.size_bytes || 0, abort: new AbortController()};
    keeping.set(m.id, job); offlineError = ''; paintOffline();
    try {
      navigator.storage?.persist?.().catch(() => {});  // so the browser does not drop it when space runs low
      const r = await fetch(viewUrl(m), {signal: job.abort.signal});
      if (!r.ok) throw new Error(`the server answered ${r.status}`);
      job.total = +r.headers.get('Content-Length') || job.total;
      const counted = r.body.pipeThrough(new TransformStream({transform(chunk, out) {
        job.done += chunk.length; out.enqueue(chunk); paintOffline(true);
      }}));
      await (await caches.open(OFFLINE)).put(viewUrl(m), new Response(counted,
        {headers: {'Content-Type': r.headers.get('Content-Type') || 'video/mp4'}}));
      kept.add(m.id);
      const p = panels.get(m.id);  // an open window goes over to the copy; the replay puts it back at its time
      if (p) { p.video.addEventListener('loadedmetadata', () => p.sync(now), {once: true}); setSrc(p.video, m); }
    } catch (e) {
      if (!job.abort.signal.aborted) offlineError = `${m.filename}: ${e.name === 'QuotaExceededError'
        ? 'not enough space in this browser' : 'the download broke off (connection lost?); try again'}`;
    } finally {
      keeping.delete(m.id); paintOffline();
    }
  }
  async function unkeep(m) {
    keeping.get(m.id)?.abort.abort();
    if (offlineOk()) await (await caches.open(OFFLINE)).delete(viewUrl(m));
    kept.delete(m.id); paintOffline();
  }
  function paintOffline(soon) {  // the Keep offline line of Video ▾ (progress at most once a frame)
    if (soon) { if (!offlinePaint) offlinePaint = requestAnimationFrame(() => { offlinePaint = 0; paintOffline(); }); return; }
    const line = el('msOffline');
    if (!line) return;
    const list = chosen().map(id => items.find(m => m.id === id)).filter(Boolean);
    line.hidden = !offlineOk() || !list.length;
    if (line.hidden) return;
    const size = ms => fmtBytes(ms.reduce((n, m) => n + (m.size_bytes || 0), 0));
    const jobs = [...keeping.values()], have = list.filter(m => kept.has(m.id)), rest = list.filter(m => !kept.has(m.id));
    const status = jobs.length
      ? `Keeping… ${Math.floor(100 * jobs.reduce((n, j) => n + j.done, 0) / Math.max(1, jobs.reduce((n, j) => n + j.total, 0)))}%`
      : have.length ? `${have.length === list.length ? 'Kept' : `${have.length} of ${list.length} kept`} offline (${size(have)})` : '';
    line.innerHTML = `${rest.length && !jobs.length ? `<button type="button" class="ms-fix" data-offline="keep" title="Download ${
      rest.length > 1 ? `these ${rest.length} videos` : 'this video'} into this browser, so the replay plays ${rest.length > 1 ? 'them' : 'it'} without the network (eduVPN, 4G). Kept until removed">Keep offline (${size(rest)})</button>` : ''}
      <span class="mute">${h(status)}</span>${jobs.length ? '<button type="button" class="ms-fix" data-offline="stop">Stop</button>'
      : have.length ? `<button type="button" class="ms-fix" data-offline="remove" title="Remove the kept ${have.length > 1 ? 'copies' : 'copy'} from this browser">Remove</button>` : ''}
      ${offlineError ? `<span class="ms-offline-error" title="${h(offlineError)}">${h(offlineError)}</span>` : ''}`;
    line.onclick = async e => {
      e.stopPropagation();  // the line is drawn again at once: the menu would take the click for one outside it
      const act = e.target.closest('[data-offline]')?.dataset.offline;
      if (act === 'keep') for (const m of rest) await keep(m);  // one at a time: the link is the limit
      else if (act === 'stop') for (const j of keeping.values()) j.abort.abort();
      else if (act === 'remove') for (const m of have) await unkeep(m);
    };
  }

  // ---- Chosen videos: ?video=ids (none: video=none), else all of them
  function chosen() {
    const raw = params().get('video');
    if (raw === 'none') return [];
    const all = videos().filter(playable).map(m => m.id);
    if (raw == null) return all;
    const ids = raw.split(',').map(Number);
    return all.filter(id => ids.includes(id));
  }
  function choose(ids) {
    const all = videos().filter(playable).map(m => m.id);
    setParam('video', !ids.length ? 'none' : all.every(id => ids.includes(id)) ? null : ids.join(','));
    renderMenu(); renderPanels(); renderLane();
  }
  // The chosen videos running at time t (onboard first, then by start), and those about to start (WARM_S).
  function running(t, ahead = 0) {
    return chosen().map(id => items.find(m => m.id === id)).filter(m => {
      const a = flightTime(m);
      return a != null && t >= a - ahead && t <= a + (m.duration_s || 0);
    }).sort((a, b) => (a.origin === 'onboard' ? 0 : 1) - (b.origin === 'onboard' ? 0 : 1) || flightTime(a) - flightTime(b));
  }

  // ---- Video ▾
  function renderMenu() {
    const box = el('mediaBox');
    const list = videos(), pics = items.filter(m => m.kind === 'photo');
    box.hidden = !list.length && !pics.length;
    el('videoWrap').hidden = box.hidden;
    if (box.hidden) return;
    const ids = chosen(), usable = list.filter(playable);
    const row = m => {
      const a = flightTime(m), meta = [m.origin === 'onboard' ? 'Onboard' : 'Ground', m.kind === 'video360' ? '360°' : null,
        a == null ? 'no time' : rel(a), lengthText(m.duration_s)].filter(Boolean).join(' · ');
      const fix = m.can_sync && m.motor_sound?.mark ? `<button type="button" class="ms-fix ms-sound" data-sync="${m.id}" title="${
        h(soundFits(m, m.offset_s))}: its time is probably off. Check it in Sync…">♪ Sync…</button>` : m.can_sync && (a == null || !during(m)) ? `<button type="button" class="ms-fix" data-sync="${m.id}" title="${
        a == null ? 'No time in this file' : m.suggest_offset_s ? `The file's time looks ${Math.abs(m.suggest_offset_s) / 3600} h off (camera on local time?)` : 'Not during this flight'}: set its time">Sync…</button>` : '';
      return `<label class="ms-row${a == null || !during(m) ? ' ms-off' : ''}" title="${h(m.filename)}&#10;${h(tip(m))}${a != null && !during(m) ? '&#10;Not during this flight' : ''}">
        <input type="checkbox" data-video="${m.id}" ${ids.includes(m.id) ? 'checked' : ''}><i class="ms-sw" style="--c:${colorOf(m)}"></i>
        <span class="ms-name">${h(m.filename)}</span><span class="ms-meta">${h(meta)}</span>${fix}</label>`;
    };
    box.innerHTML = (list.length ? `<div class="ms-head"><b>Video</b>${usable.length > 1 ? `<span class="ms-all">
        <button type="button" data-all="1" ${ids.length === usable.length ? 'disabled' : ''}>All</button><button type="button" data-all="0" ${ids.length ? '' : 'disabled'}>None</button></span>` : ''}</div>` : '')
      + list.map(m => playable(m) ? row(m)
      : `<span class="mute ms-hint" title="${h(m.filename)}">${h(m.filename)}: 360° archive; export an equirectangular MP4 from Insta360 Studio to sync it</span>`).join('')
      + (usable.length ? `<span class="pair"><select id="mediaLayout" aria-label="Video layout" title="Picture in picture: the video floats over the map or 3D view (drag its title to move it, its corner to resize it); side by side: next to it. A window shows while its video runs, two at most">
        <option value="pip">Layout: picture in picture</option><option value="side">Layout: side by side</option></select>
        <select id="mediaLook" aria-label="360° look" title="360° video. With the aircraft: looking along the heading. Fixed north: turns against the logged attitude (FlowState off, camera level and facing forward). Free: drag to look (ground cameras)">
        ${Object.entries(LOOKS).map(([k, v]) => `<option value="${k}">Look: ${v}</option>`).join('')}</select></span>
        <div class="ms-offline" id="msOffline" hidden></div>` : '')
      + (pics.length ? `<label title="A window with the photo when the replay reaches it, thumbnails under the time slider, and camera markers on the map and in 3D"><input type="checkbox" id="mediaPhotos" ${params().get('photos') === '0' ? '' : 'checked'}> Photos (${pics.length})</label>` : '');
    const layout = el('mediaLayout'), look = el('mediaLook');
    if (layout) {
      layout.value = params().get('vlayout') === 'side' ? 'side' : 'pip';
      layout.onchange = () => { setParam('vlayout', layout.value === 'side' ? 'side' : null); applyLayout(); };
    }
    if (look) {
      const any360 = ids.map(id => items.find(m => m.id === id)).find(m => m?.kind === 'video360');
      look.hidden = !any360;
      if (any360) look.value = lookOf(any360);
      look.onchange = () => { setParam('look', look.value); for (const p of panels.values()) p.setLook?.(look.value); };
    }
    for (const box of el('mediaBox').querySelectorAll('[data-video]')) box.onchange = () => {
      const now = chosen().filter(id => id !== +box.dataset.video);
      choose(box.checked ? [...now, +box.dataset.video] : now);
    };
    for (const b of el('mediaBox').querySelectorAll('[data-all]')) b.onclick = () => choose(b.dataset.all === '1' ? usable.map(m => m.id) : []);
    for (const b of el('mediaBox').querySelectorAll('[data-sync]')) b.onclick = e => { e.preventDefault(); openSync(+b.dataset.sync); };
    const pick = el('mediaPhotos');
    if (pick) pick.onchange = () => { setParam('photos', pick.checked ? null : '0'); renderPhotos(); renderLane(); updatePhoto(now); };
  }

  // ---- Media lane under the time slider: a band per chosen video, a dot per photo; a click goes there
  function renderLane() {
    const lane = el('mediaLane'), n = D.path.length;
    if (!n) return;
    const pos = sliderAt;
    const inside = t => t >= D.path[0].time_s - 1 && t <= D.path[n - 1].time_s + 1;
    const rows = [];  // the end of the last band in each row: overlapping videos go on a row below (at most 2 rows)
    const bands = chosen().map(id => items.find(x => x.id === id)).filter(m => flightTime(m) != null && during(m))
      .sort((x, y) => flightTime(x) - flightTime(y)).map(m => {
      const a = flightTime(m), b = a + (m.duration_s || 0);
      let k = rows.findIndex(end => end < a);
      if (k < 0) k = rows.length < 2 ? rows.length : 1;
      rows[k] = b;
      const left = pos(Math.max(a, D.path[0].time_s)), right = pos(Math.min(b, D.path[n - 1].time_s));
      return `<button type="button" class="ms-band" data-t="${Math.max(a, D.path[0].time_s)}" tabindex="-1" style="left:${left.toFixed(2)}%;width:${Math.max(.5, right - left).toFixed(2)}%;--c:${colorOf(m)};top:${k * 4}px"
        title="${h(m.filename)}: ${h(short(a))} – ${h(short(b))}"></button>`;
    }).join('');
    lane.innerHTML = bands;
    lane.hidden = !bands;
    lane.parentElement.classList.toggle('lane', !lane.hidden);
    lane.onclick = e => { const b = e.target.closest('button'); if (b) go(+b.dataset.t); };
    renderStrip(pos, inside);
  }
  // ---- Photo thumbnails under the time slider, at their time; close ones fold into the first (+n); a click goes there
  function renderStrip(pos, inside) {
    let strip = el('photoStrip');
    if (!strip) {
      strip = document.createElement('span');
      strip.className = 'photo-strip'; strip.id = 'photoStrip';
      el('mediaLane').after(strip);
      strip.onclick = e => { const b = e.target.closest('button'); if (b) { closedPhoto = null; go(+b.dataset.t); } };
      new ResizeObserver(() => foldStrip()).observe(strip);
    }
    const list = photosOn() ? photos().filter(m => inside(flightTime(m))) : [];
    strip.innerHTML = list.map(m => `<button type="button" class="ph ${m.origin}" data-id="${m.id}" data-t="${flightTime(m)}" tabindex="-1"
      style="left:${pos(flightTime(m)).toFixed(2)}%" title="${h(short(flightTime(m)))} · ${h(m.filename)} (${m.origin === 'onboard' ? 'onboard' : 'ground'})"><img src="/api/attachments/${m.id}/thumb" alt="" loading="lazy" onerror="this.remove()"><span class="ph-n" hidden></span></button>`).join('');
    strip.hidden = !list.length;
    strip.parentElement.classList.toggle('strip', !strip.hidden);
    foldStrip();
    markStrip();
  }
  function foldStrip() {
    const strip = el('photoStrip');
    if (!strip || strip.hidden) return;
    const width = strip.clientWidth, gap = 40;
    let last = null, lastX = -1e9, n = 0;
    const flush = () => { if (last) { const c = last.querySelector('.ph-n'); c.hidden = !n; c.textContent = `+${n}`; } };
    for (const b of strip.querySelectorAll('.ph')) {
      const x = parseFloat(b.style.left) / 100 * width;
      if (x - lastX < gap) { b.hidden = true; n++; continue; }
      flush(); b.hidden = false; last = b; lastX = x; n = 0;
    }
    flush();
  }
  function markStrip() {
    const strip = el('photoStrip');
    if (!strip) return;
    for (const b of strip.querySelectorAll('.ph')) b.classList.toggle('on', +b.dataset.id === shownPhoto?.id);
  }

  // ---- Photo window: the photo the replay has reached, bottom left over the view
  let shownPhoto = null, closedPhoto = null, photoWin = null;
  function photoAt(t) {
    if (t == null || !photosOn()) return null;
    let found = null;
    for (const m of photos()) { if (flightTime(m) <= t + .05) found = m; else break; }
    return found && t - flightTime(found) <= PHOTO_HOLD_S ? found : null;
  }
  function photoWindow() {
    if (photoWin) return photoWin;
    const box = document.createElement('div');
    box.className = 'media-pip photo-pip';
    box.hidden = true;
    box.innerHTML = `<div class="mp-head"><span class="mp-name"></span><span class="mp-time mute"></span><span class="mp-count mute"></span>
      <button type="button" class="mp-btn" data-step="-1" aria-label="Previous photo" title="Previous photo">‹</button>
      <button type="button" class="mp-btn" data-step="1" aria-label="Next photo" title="Next photo">›</button>
      <a class="mp-btn mp-open" aria-label="Open the photo" title="Open the photo">↗</a>
      <button type="button" class="mp-btn mp-close" aria-label="Hide this photo" title="Hide (the next photo shows again)">×</button></div>
      <div class="mp-body"><img alt="" decoding="async"></div>`;
    el('mapwrap').append(box);
    box.querySelector('.mp-close').onclick = () => { closedPhoto = shownPhoto?.id ?? null; box.hidden = true; };
    for (const b of box.querySelectorAll('[data-step]')) b.onclick = () => {
      const list = photos(), at = shownPhoto ? list.indexOf(shownPhoto) : list.findIndex(m => flightTime(m) > (now ?? 0)) - (+b.dataset.step > 0 ? 1 : 0);
      const next = list[Math.max(0, Math.min(list.length - 1, at + +b.dataset.step))];
      if (next) { closedPhoto = null; go(flightTime(next)); }
    };
    box.querySelector('.mp-body').onclick = () => { if (shownPhoto) box.querySelector('.mp-open').click(); };
    return (photoWin = box);
  }
  function updatePhoto(t) {
    const m = photoAt(t);
    if (m?.id !== closedPhoto) closedPhoto = m ? closedPhoto : null;
    if (m === shownPhoto && (!photoWin || photoWin.hidden === !m || m?.id === closedPhoto)) return;
    shownPhoto = m;
    markStrip();
    if (!m && !photoWin) return;
    const box = photoWindow(), list = photos();
    box.hidden = !m || m.id === closedPhoto;
    if (!m) return;
    box.style.setProperty('--c', m.origin === 'onboard' ? '#1f6feb' : '#1a7f37');
    const name = box.querySelector('.mp-name');
    name.textContent = `📷 ${m.filename}`; name.title = `${m.filename}\n${tip(m)}`;
    box.querySelector('.mp-time').textContent = short(flightTime(m));
    box.querySelector('.mp-count').textContent = `${list.indexOf(m) + 1} / ${list.length}`;
    const open = box.querySelector('.mp-open');
    open.href = `/api/attachments/${m.id}/view`;
    for (const [k, v] of Object.entries(attrsOf(m))) open.setAttribute(k, v);
    const img = box.querySelector('img');
    img.src = `/api/attachments/${m.id}/thumb`;  // at once; the full photo replaces it once loaded
    const full = new Image();
    full.onload = () => { if (shownPhoto === m) img.src = full.src; };
    full.src = `/api/attachments/${m.id}/view`;
  }
  function attrsOf(m) {  // the attributes the page's media viewer looks for (as the popup's Open link)
    const div = document.createElement('div');
    div.innerHTML = `<a ${mediaAttrs({filename: m.filename, download: `/api/attachments/${m.id}/download`})}></a>`;
    return Object.fromEntries([...div.firstChild.attributes].map(a => [a.name, a.value]));
  }
  function go(t) {
    show(nearestIndex(t), t);
    if (playing) playing.t = t;
  }

  // ---- Video panels
  const shown = () => [...panels.values()].filter(p => !p.box.hidden && !p.popped);  // popped out: in a window of its own
  let layoutKey = '';
  function applyLayout() {
    const two = window.TwoScreens?.layout(), visible = shown();  // two screens: in a row, under the view or on the other screen
    const side = (two || params().get('vlayout') === 'side') && visible.length;
    el('mapwrap').classList.toggle('media-side', !!side && (!two || two === 'charts'));
    el('mediaPanels').classList.toggle('one', visible.length === 1);
    visible.forEach((p, k) => { p.slot = k; if (!side) p.place(visible.length); else p.box.style.cssText = `--c:${p.color}`; });
    const key = (two || (side ? 's' : 'p')) + visible.length;
    if (key !== layoutKey) { layoutKey = key; map?.invalidateSize(); }
  }
  // Windows for the chosen videos running at the shown time (MAX_SHOWN at most); the ones about to start are made
  // ready, hidden, so they play at once. Others are closed. One in its own window stays there, running or not.
  function windowsAt(t) {
    const out = chosen().map(id => panels.get(id)).filter(p => p?.popped).map(p => p.item), inPage = m => !out.includes(m);
    const run = running(t).filter(inPage), soon = running(t, WARM_S).filter(m => inPage(m) && !run.includes(m));
    const show = run.slice(0, MAX_SHOWN), keep = [...out, ...show, ...soon.slice(0, MAX_SHOWN)];
    return {show, keep, key: show.map(m => m.id).join() + '|' + keep.map(m => m.id).sort().join()};
  }
  const fixedPlace = () => TwoScreens.on() || el('mapwrap').classList.contains('media-side');  // not to be dragged
  let windowsKey = '';
  function renderPanels(t = now ?? D.path[0]?.time_s) {
    if (t == null) return;
    const {show, keep, key} = windowsAt(t);
    windowsKey = key;
    for (const [id, p] of panels) if (!keep.some(m => m.id === id) || p.item.kind !== items.find(m => m.id === id)?.kind) { p.close(); panels.delete(id); }
    for (const m of keep) {
      const p = panels.get(m.id) || panels.set(m.id, panel(m)).get(m.id);
      p.update(m);
      p.box.hidden = !p.popped && !show.includes(m);
    }
    applyLayout();
    paintOffline();
  }
  function panel(m) {
    const box = document.createElement('div');
    box.className = 'media-pip';
    box.innerHTML = `<div class="mp-head"><span class="mp-name"></span><span class="mp-time mute"></span>
      <button type="button" class="mp-btn mp-sound" title="Sound: on at 1× only">🔇</button>
      <button type="button" class="mp-btn mp-pop" hidden aria-label="Own window" title="Open in a window of its own, also on another screen; it stays in step. Or drag the video out of the view">⧉</button>
      <button type="button" class="mp-btn mp-more" aria-haspopup="menu" aria-label="More for this video" title="Sync…, onboard or ground, open">⋯</button>
      <button type="button" class="mp-btn mp-close" aria-label="Hide this video" title="Hide (Video ▾ shows it again)">×</button></div>
      <div class="mp-body"><video muted playsinline preload="auto"></video></div>`;
    el('mediaPanels').append(box);
    const video = box.querySelector('video');
    setSrc(video, m);  // the kept copy when there is one
    const p = {item: m, box, video, slot: 0, color: colorOf(m), sound: false, ft: null};
    p.update = item => {
      p.item = item; p.color = colorOf(item); p.ft = flightTime(item);
      box.style.setProperty('--c', p.color);
      box.querySelector('.mp-name').textContent = item.filename;
      box.querySelector('.mp-name').title = `${item.filename}\n${tip(item)}`;
      box.querySelector('.mp-time').textContent = item.offset_s ? (item.by_sound ? '♪ ' : '') + offsetText(item.offset_s) : '';
    };
    p.update(m);
    p.place = (count = 1) => {  // picture in picture: top right, the second one under it; all within the view
      const wrap = el('mapwrap'), n = Math.max(1, count), gap = 8;
      const head = (box.querySelector('.mp-head').offsetHeight || 24) + 4;  // title bar and the border
      const room = (wrap.clientHeight - gap * (n + 1)) / n;                 // height for each window
      if (p.moved) {
        box.style.left = p.moved.left; box.style.top = p.moved.top; box.style.width = p.moved.width;
        p.keepInside();
        return;
      }
      const w = Math.max(Math.min(180, wrap.clientWidth * .45), Math.min(wrap.clientWidth * .36, 420, (room - head) * 16 / 9));
      box.style.cssText = `--c:${p.color};width:${w}px;right:8px;top:${gap + p.slot * (room + gap)}px`;
    };
    p.keepInside = () => {  // a moved or resized window stays within the view (the time slider stays free)
      const wrap = el('mapwrap');
      if (box.hidden || p.popped || fixedPlace()) return;
      const maxTop = Math.max(0, wrap.clientHeight - box.offsetHeight), maxLeft = Math.max(0, wrap.clientWidth - box.offsetWidth);
      if (box.offsetTop > maxTop) box.style.top = maxTop + 'px';
      if (box.offsetLeft > maxLeft) { box.style.right = 'auto'; box.style.left = maxLeft + 'px'; }
    };
    const head = box.querySelector('.mp-head');
    head.onpointerdown = e => {  // drag the panel by its title
      if (e.target.closest('button') || fixedPlace()) return;
      const wrap = el('mapwrap').getBoundingClientRect(), r = box.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      head.setPointerCapture(e.pointerId);
      const outside = ev => canPop && (ev.clientX < wrap.left - 30 || ev.clientX > wrap.right + 30 || ev.clientY < wrap.top - 30 || ev.clientY > wrap.bottom + 30);
      head.onpointermove = ev => {
        box.style.right = 'auto';
        box.style.left = Math.max(0, Math.min(wrap.width - r.width, ev.clientX - wrap.left - dx)) + 'px';
        box.style.top = Math.max(0, Math.min(wrap.height - r.height, ev.clientY - wrap.top - dy)) + 'px';
        say(outside(ev) ? 'Let go: opens in its own window' : '');
      };
      head.onpointercancel = () => { head.onpointermove = head.onpointerup = null; say(''); };
      head.onpointerup = ev => {
        head.onpointermove = head.onpointerup = null; say('');
        p.moved = {left: box.style.left, top: box.style.top, width: box.style.width};
        if (outside(ev)) popOut({x: ev.screenX - dx, y: ev.screenY - dy});
      };
    };
    const say = text => {  // a line over the picture
      let line = box.querySelector('.mp-say');
      if (text && !line) { line = document.createElement('div'); line.className = 'mp-say'; box.append(line); }
      if (line) { line.textContent = text; line.hidden = !text; }
    };
    new ResizeObserver(() => { if (p.moved && box.style.width) p.moved.width = box.style.width; p.resize?.(); }).observe(box);
    // ⧉ A window of its own (media-windows.js): the same video or 360° view, so it keeps following the replay. Phones
    // and tablets have no such windows: there the browser's picture in picture (not for 360°, which is a canvas).
    const pop = box.querySelector('.mp-pop'), canPop = matchMedia('(pointer: fine)').matches;
    const popped = on => {
      p.popped = on; box.classList.toggle('popped', on);
      renderPanels(now ?? undefined);
      if (now != null && panels.get(p.item.id) === p) p.sync(now);
    };
    const popOut = async at => {
      const done = await MediaWindows.show(p, {at, back: () => popped(false)});
      if (done) popped(true);
      else { say('The browser blocked the window: click ⧉'); setTimeout(() => say(''), 5000); }
    };
    pop.hidden = !canPop && (!document.pictureInPictureEnabled || m.kind === 'video360' || video.disablePictureInPicture);
    pop.onclick = () => (canPop ? popOut() : video.requestPictureInPicture()).catch(() => {});
    video.addEventListener('enterpictureinpicture', () => { if (!canPop) popped(true); });
    video.addEventListener('leavepictureinpicture', () => { if (!canPop) popped(false); });
    const sound = box.querySelector('.mp-sound');
    sound.onclick = () => { p.sound = !p.sound; sound.textContent = p.sound ? '🔊' : '🔇'; if (now != null) p.sync(now); };
    box.querySelector('.mp-close').onclick = () => choose(chosen().filter(id => id !== p.item.id));  // unticks it in View ▾
    box.querySelector('.mp-more').onclick = e => { e.stopPropagation(); moreMenu(p, e.currentTarget); };
    let pressed = null;  // a click on the picture (not a drag, which looks around) plays or pauses the flight
    const body = box.querySelector('.mp-body');
    body.addEventListener('pointerdown', e => { pressed = e.button ? null : [e.clientX, e.clientY]; });
    body.addEventListener('click', e => { if (pressed && Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) < 5 && e.detail < 2) togglePlay(); });
    video.addEventListener('loadedmetadata', () => { if (now != null) p.sync(now); });
    video.addEventListener('seeked', () => { if (!playing && now != null) p.sync(now); });  // land on the paused time
    p.sync = t => {
      const v = video, vt = p.ft == null ? null : t - p.ft, dur = p.item.duration_s || v.duration || 0;
      const runs = vt != null && vt >= 0 && !(dur && vt > dur);
      if (p.popped) MediaWindows.running(p.item.id, runs);
      if (!runs || box.hidden) {  // not running (yet): ready at its first frame
        if (!v.paused) v.pause();
        if (vt != null && vt < 0 && v.currentTime > .05 && !v.seeking) v.currentTime = 0;
        return;
      }
      const speed = +el('playSpeed').value;
      if (!playing) {  // paused or scrubbing: one seek at a time; 'seeked' then goes on to the latest time
        if (!v.paused) v.pause();
        if (!v.seeking && Math.abs(v.currentTime - vt) > .04) v.currentTime = vt;
      } else if (speed <= MAX_RATE) {
        const off = vt - v.currentTime;
        p.nudge = !v.paused && !v.seeking && speed <= 4 && Math.abs(off) > NUDGE_S[p.nudge ? 1 : 0] * speed ? Math.sign(off) : 0;
        const rate = speed * (1 + .08 * p.nudge);
        if (v.playbackRate !== rate) { try { v.playbackRate = rate; } catch { /* over this browser's limit */ } }
        v.muted = !(p.sound && speed === 1);
        if (Math.abs(off) > Math.max(DRIFT_S, .15 * speed) && !v.seeking) v.currentTime = vt;
        if (v.paused) v.play().catch(() => {});
      } else {  // faster than the browser plays: follow by seeking
        if (!v.paused) v.pause();
        if (!v.seeking && Math.abs(v.currentTime - vt) > .1) v.currentTime = vt;
      }
      p.draw?.(t);
    };
    p.close = () => { p.popped = false; MediaWindows.close(p.item.id); p.dispose?.(); video.pause(); if (video.src.startsWith('blob:')) URL.revokeObjectURL(video.src); video.removeAttribute('src'); video.load(); box.remove(); };
    if (m.kind === 'video360') sphere(p);
    return p;
  }
  // 360°: the video on the inside of a sphere (three.js, as the 3D view). Drag to look, scroll to zoom.
  async function sphere(p) {
    const body = p.box.querySelector('.mp-body'), video = p.video;
    video.classList.add('mp-src');
    body.insertAdjacentHTML('beforeend', '<span class="mp-hint">Loading 360° view…</span>');
    try { await loadThree(); } catch { body.querySelector('.mp-hint').textContent = '360° view unavailable'; return; }
    if (!p.box.isConnected) return;
    let renderer;
    try { renderer = new THREE.WebGLRenderer({antialias: true}); } catch { body.querySelector('.mp-hint').textContent = 'No WebGL'; return; }
    body.querySelector('.mp-hint').textContent = 'Drag to look · scroll to zoom';
    renderer.setPixelRatio(devicePixelRatio || 1);
    body.prepend(renderer.domElement);
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(80, 16 / 9, .1, 1000);
    camera.rotation.order = 'YXZ';
    const texture = new THREE.VideoTexture(video);
    if ('encoding' in texture) texture.encoding = THREE.sRGBEncoding;
    const geometry = new THREE.SphereGeometry(100, 64, 32);
    geometry.scale(-1, 1, 1);           // seen from inside
    geometry.rotateY(-Math.PI / 2);     // the middle of the picture (forward) along -z: north, the aircraft's nose
    const ball = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({map: texture}));
    scene.add(ball);
    // The angle of view from top to bottom (scroll to zoom). In a window wider than 16:9 it is made smaller, so the
    // picture is never wider than it is at 16:9: a wide strip would stretch the sides.
    let zoom = 80;
    const lens = () => {
      const wide = Math.max(1, camera.aspect / (16 / 9));
      camera.fov = 2 * Math.atan(Math.tan(zoom * Math.PI / 360) / wide) * 180 / Math.PI;
      camera.updateProjectionMatrix();
    };
    let yaw = 0, pitch = 0, look = lookOf(p.item), frame = 0;
    p.setLook = value => { look = value; yaw = pitch = 0; p.draw(now); };
    p.resize = () => {
      const w = body.clientWidth, hh = body.clientHeight;
      if (!w || !hh) return;
      renderer.setPixelRatio(body.ownerDocument.defaultView?.devicePixelRatio || 1);  // of the screen it is on
      renderer.setSize(w, hh); camera.aspect = w / hh; lens(); p.draw(now);
    };
    p.draw = t => {
      ball.quaternion.identity();
      if (look === 'north' && t != null) {  // the camera turns with the aircraft: turn the picture back
        const q = attitudeQuaternion(D.path[nearestIndex(t)]?.attitude);
        if (q) ball.quaternion.copy(q);
      }
      camera.rotation.set(pitch, yaw, 0);
      renderer.render(scene, camera);
    };
    const loop = () => { if (!video.paused) p.draw(now); frame = requestAnimationFrame(loop); };
    frame = requestAnimationFrame(loop);
    const canvas = renderer.domElement;
    canvas.onpointerdown = e => {
      canvas.setPointerCapture(e.pointerId);
      let x = e.clientX, y = e.clientY;
      canvas.onpointermove = ev => {
        const k = camera.fov / canvas.clientHeight * Math.PI / 180;
        yaw += (ev.clientX - x) * k; pitch = Math.max(-1.5, Math.min(1.5, pitch + (ev.clientY - y) * k));
        x = ev.clientX; y = ev.clientY; p.draw(now);
      };
      canvas.onpointerup = () => { canvas.onpointermove = null; };
    };
    canvas.onwheel = e => { e.preventDefault(); zoom = Math.max(25, Math.min(110, zoom + e.deltaY * .05)); lens(); p.draw(now); };
    for (const ready of ['loadeddata', 'seeked']) video.addEventListener(ready, () => p.draw(now));
    p.dispose = () => { cancelAnimationFrame(frame); texture.dispose(); geometry.dispose(); ball.material.dispose(); renderer.dispose(); };
    p.resize();
  }

  // ---- ⋯ of a video panel, and the photo popup's origin choice
  function moreMenu(p, button) {
    const pop = el('mediaMenu'), m = p.item;
    pop.innerHTML = (m.can_sync ? `<button type="button" class="ext-item" data-act="sync">Sync…</button>
      <div class="ms-origin mute">Filmed <button type="button" class="ext-item${m.origin === 'onboard' ? ' on' : ''}" data-origin="onboard">Onboard</button><button type="button" class="ext-item${m.origin === 'ground' ? ' on' : ''}" data-origin="ground">Ground</button></div>` : '')
      + (!offlineOk() ? '' : kept.has(m.id) ? '<button type="button" class="ext-item" data-act="unkeep" title="Remove the copy kept in this browser">Remove offline copy</button>'
        : keeping.has(m.id) ? '<button type="button" class="ext-item" data-act="unkeep">Stop keeping offline</button>'
        : `<button type="button" class="ext-item" data-act="keep" title="Download it into this browser, so the replay plays it without the network (eduVPN, 4G). Kept until removed">Keep offline${m.size_bytes ? ` (${fmtBytes(m.size_bytes)})` : ''}</button>`)
      + `<a class="ext-item" href="/api/attachments/${m.id}/view" target="_blank" rel="noopener">Open in a new tab</a>
      <a class="ext-item" href="/api/attachments/${m.id}/download">Download</a>`;
    const d = button.ownerDocument;  // the second window has its own
    if (pop.ownerDocument !== d) d.body.append(pop);
    if (d !== document && !d.menuCloses) { d.menuCloses = true; d.addEventListener('click', closeMenu); }
    const r = button.getBoundingClientRect();
    pop.style.left = `${Math.max(8, r.right - 220 + scrollX)}px`; pop.style.top = `${r.bottom + 4 + scrollY}px`;
    pop.hidden = false;
    pop.onclick = async e => {
      const b = e.target.closest('[data-act], [data-origin]');
      if (!b) return;
      pop.hidden = true;
      if (b.dataset.act === 'sync') openSync(m.id);
      else if (b.dataset.act === 'keep') await keep(m);
      else if (b.dataset.act === 'unkeep') await unkeep(m);
      else await setOrigin(m, b.dataset.origin);
    };
  }
  function closeMenu(e) { const pop = el('mediaMenu'); if (pop && !pop.hidden && !e.target.closest('#mediaMenu')) pop.hidden = true; }
  document.addEventListener('click', closeMenu);
  async function put(id, body) {
    const r = await fetch(`/api/attachments/${id}/sync`, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Error(data.error || `HTTP ${r.status}`);
    return data;
  }
  async function setOrigin(m, origin) {
    try { await put(m.id, {origin}); } catch (error) { alert(error.message); return; }
    await reload();
    document.dispatchEvent(new Event('attachmentsuploaded'));  // the Files tab's tooltips
  }

  // ---- Sync… (non-modal, so the play bar can be moved meanwhile)
  let syncing = null;
  function syncDialog() {
    if (el('msSync')) return el('msSync');
    document.body.insertAdjacentHTML('beforeend', `<dialog class="entry-dialog ms-sync" id="msSync" aria-labelledby="msSyncTitle">
  <div class="dialog-header"><h2 id="msSyncTitle">Sync</h2><button type="button" id="msSyncClose">Close</button></div>
  <p class="mute ms-file" id="msSyncFile"></p>
  <video id="msSyncVideo" muted playsinline preload="auto" controls></video>
  <div class="ms-steps"><button type="button" data-step="-1">−1 s</button><button type="button" data-step="-0.0333">−1 frame</button>
    <button type="button" data-step="0.0333">+1 frame</button><button type="button" data-step="1">+1 s</button>
    <span class="mono" id="msSyncVideoAt"></span></div>
  <div class="ms-match"><span>Flight at <b class="mono" id="msSyncFlightAt"></b> <span class="mute">(move the play bar)</span></span>
    <button type="button" id="msSyncMatch" title="The moment shown in the video is the moment on the play bar">Match these moments</button></div>
  <p class="ms-suggest" id="msSyncSuggest" hidden></p>
  <p class="ms-suggest ms-sound-row" id="msSyncSound" aria-live="polite" hidden><span></span> <button type="button"></button></p>
  <div class="ms-offset"><label>Offset <input type="number" id="msSyncOffset" step="0.01" aria-label="Offset in seconds"> s</label>
    <button type="button" data-hours="-1">−1 h</button><button type="button" data-hours="1">+1 h</button>
    <button type="button" id="msSyncReset" title="The time from the file; the motor sound then only suggests a time">Reset to metadata</button></div>
  <p class="mute" id="msSyncStart"></p>
  <p class="dialog-error" id="msSyncError" role="alert"></p>
  <div class="row"><button type="button" class="primary" id="msSyncSave">Save</button> <button type="button" class="sec" id="msSyncCancel">Cancel</button>
    <details class="af-help"><summary class="mute">Help</summary><p>Step the video to a moment you can recognise (takeoff, a turn, a
    flash), move the play bar to the same moment, then <b>Match these moments</b>. Or type the offset. The time belongs to
    the file: every flight and log it is linked to uses it. <b>Motor sound</b>: where the pitch or loudness
    of the motors fits the log; for a video from the ground the time the sound needs to get there is taken off. When it is
    uncertain, use it and check a recognisable moment by eye. A clear match by pitch sets the time by itself and follows
    the log; a time you set, or <b>Reset to metadata</b>, stays. Nothing changes until <b>Save</b>.</p></details></div></dialog>`);
    const d = el('msSync'), v = el('msSyncVideo');
    el('msSyncClose').onclick = el('msSyncCancel').onclick = () => d.close();
    d.addEventListener('close', () => { v.pause(); syncing = null; });
    for (const b of d.querySelectorAll('[data-step]')) b.onclick = () => { v.pause(); v.currentTime = Math.max(0, v.currentTime + +b.dataset.step); };
    for (const b of d.querySelectorAll('[data-hours]')) b.onclick = () => { setOffset(offset() + 3600 * +b.dataset.hours); };
    el('msSyncReset').onclick = () => setOffset(0, true);
    el('msSyncOffset').oninput = () => paintSync();
    v.ontimeupdate = v.onseeked = () => paintSync();
    el('msSyncMatch').onclick = () => {
      const m = syncing.item, meta = m.meta_start_utc ? Date.parse(m.meta_start_utc) / 1000 : 0;
      setOffset(base + flightNow() - v.currentTime - meta);
    };
    el('msSyncSave').onclick = async () => {
      try {
        await put(syncing.item.id, syncing.reset && !offset() ? {reset: true} : {offset_s: offset()});
        d.close(); await reload();
        document.dispatchEvent(new Event('attachmentsuploaded'));
      } catch (error) { el('msSyncError').textContent = error.message; }
    };
    return d;
  }
  const offset = () => +el('msSyncOffset').value || 0;
  const setOffset = (value, reset) => { el('msSyncOffset').value = +value.toFixed(3); syncing.reset = !!reset; paintSync(); };
  const flightNow = () => now ?? D.path[shownAt]?.time_s ?? 0;
  function paintSync() {
    if (!syncing) return;
    const m = syncing.item, v = el('msSyncVideo'), meta = m.meta_start_utc ? Date.parse(m.meta_start_utc) / 1000 : null;
    el('msSyncVideoAt').textContent = 'Video at ' + v.currentTime.toFixed(2) + ' s';
    el('msSyncFlightAt').textContent = rel(flightNow());
    const start = meta == null && !offset() ? null : (meta || 0) + offset();
    el('msSyncStart').textContent = start == null ? 'No time in the file: match a moment or type the start as an offset.'
      : `Starts ${tenths(start)} (${rel(start - base)} from takeoff)` + (meta != null ? ` · metadata ${tenths(meta)}` : '');
    paintSound();
  }
  // The motor sound row: always there for a video of which the sound can be compared, or with the reason why not.
  function paintSound() {
    const m = syncing.item, s = m.motor_sound, row = el('msSyncSound'), button = row.querySelector('button');
    row.hidden = !s;
    if (!s) return;
    const say = (text, label, title, act) => {
      const span = row.querySelector('span');
      if (span.textContent !== `♪ ${text}`) span.textContent = `♪ ${text}`;  // not read out again at every repaint
      button.hidden = !label;
      if (label) Object.assign(button, {textContent: label, title, onclick: act});
    };
    const TRY = 'Compares the sound of this video with the log now; this can take a minute';
    let differs = false;
    if (s.state === 'waiting') {
      if (s.busy) say('Comparing the motor sound…');
      else say(syncing.asked ? 'Not compared: a file could not be reached.' : 'Motor sound not compared yet.',
        syncing.asked ? 'Try again' : 'Try motor sound', TRY, trySound);
    } else if (s.state === 'none') {
      say(`Motor sound: ${(NO_SOUND[s.reason] || NO_SOUND.error)(m)}.`, s.reason === 'error' && 'Try again', TRY, trySound);
    } else {
      const by = soundShift(m, offset()), step = by != null && Math.abs(by) <= s.near_s, same = step && Math.abs(by) < .01;
      differs = !step;
      const text = m.by_sound && same && s.state === 'match' ? `Synced by the motor sound${soundError(m)}.` : step ? `${s.state === 'match' ? 'In step with' : 'Uncertain, but in step with'} the motor sound${same ? '' : `: ${apart(by, 2)}`}${soundError(m)}.`
        : s.state === 'match' ? `${soundFits(m, offset())}.` : `Uncertain: motor sound may fit ${by == null ? `a start at ${tenths(soundStart(m))}` : apart(by)}.`;
      const use = `Sets the offset and shows the video at the play bar's moment${s.state === 'match' ? '' : ': check it by eye'}; nothing changes until Save`;
      say(text, !same && 'Use this', use, () => {
        const v = el('msSyncVideo'), t = base + flightNow() - soundStart(m);
        setOffset(s.offset_s);
        if (!v.hidden) { v.pause(); v.currentTime = Math.min(Math.max(0, t), v.duration || 0); }
      });
    }
    row.classList.toggle('ms-quiet', !(s.state === 'match' && differs));
  }
  async function trySound(event, method = 'POST') {  // asks for it, then looks every 2 s while the dialog is open
    const mine = syncing, m = mine.item, before = m.motor_sound;
    mine.asked = true;
    el('msSyncError').textContent = '';
    if (method === 'POST') { m.motor_sound = {state: 'waiting', busy: true}; paintSound(); }
    try {
      const r = await fetch(`/api/attachments/${m.id}/motor-sound`, {method}), answer = await r.json();
      if (!r.ok) throw new Error(answer.error || 'Comparing the motor sound failed.');
      m.motor_sound = answer.motor_sound;
    } catch (error) {
      m.motor_sound = method === 'POST' ? before : {state: 'waiting', busy: false};
      if (syncing === mine) { el('msSyncError').textContent = error.message; paintSound(); }
      return;
    }
    if (syncing !== mine) return;
    paintSound();
    if (m.motor_sound?.busy) setTimeout(() => { if (syncing === mine) trySound(null, 'GET'); }, 2000);
    else renderMenu();
  }
  function openSync(id) {
    const m = items.find(x => x.id === id);
    if (!m) return;
    const d = syncDialog();
    syncing = {item: m, reset: false};
    el('msSyncTitle').textContent = `Sync ${m.kind === 'photo' ? 'photo' : 'video'}`;
    el('msSyncFile').textContent = m.filename;
    el('msSyncError').textContent = '';
    el('msSyncOffset').value = m.offset_s || 0;
    const v = el('msSyncVideo');
    v.hidden = m.kind === 'photo' || !m.playable;
    for (const b of d.querySelectorAll('.ms-steps button, #msSyncMatch')) b.disabled = v.hidden;
    if (!v.hidden) {
      setSrc(v, m);
      const ft = flightTime(m), t = ft == null ? 0 : Math.max(0, flightNow() - ft);
      v.addEventListener('loadedmetadata', () => { v.currentTime = Math.min(t, v.duration || t); }, {once: true});
    }
    const s = m.suggest_offset_s;
    el('msSyncSuggest').hidden = !s || !!m.motor_sound?.mark;
    if (s) {
      el('msSyncSuggest').innerHTML = `The file's time is ${Math.abs(s) / 3600} h off the flight: the camera may have written local time as UTC.
        <button type="button" id="msSyncShift">Shift ${s > 0 ? '+' : '−'}${Math.abs(s) / 3600} h</button>`;
      el('msSyncShift').onclick = () => setOffset(s);
    }
    paintSync();
    if (m.motor_sound?.busy) trySound(null, 'GET');
    if (!d.open) d.show();
  }

  // ---- Photos: camera markers on the map and in 3D; hover shows the thumbnail, a click the popup and goes there
  function photoSpot(m) {  // {lat, lon, height (m above the first position, onboard), i}; null: no marker
    const t = flightTime(m);
    if (m.origin === 'onboard') {
      const i = nearestIndex(t), p = D.path[i];
      if (!p || Math.abs(p.time_s - t) > 5 || !geographicPosition(mapPos(p))) return null;
      return {lat: mapPos(p).lat, lon: mapPos(p).lon, height: alt(p), i};
    }
    return m.lat != null ? {lat: m.lat, lon: m.lon, height: null, i: null} : null;
  }
  function popupHtml(m) {
    const t = flightTime(m), s = photoSpot(m);
    return `<div class="ms-pop"><img src="/api/attachments/${m.id}/thumb" alt="" onerror="this.remove()">
      <b class="ms-name" title="${h(m.filename)}">${h(m.filename)}</b>
      <span class="mute">${h(clock(m))} · ${h(short(t))}${s?.height != null ? ` · height ${s.height.toFixed(0)} m` : ''}</span>
      <span>${m.can_sync ? `<select data-origin="${m.id}" aria-label="Taken onboard or from the ground"><option value="onboard">Onboard</option><option value="ground">Ground</option></select>`
        : m.origin === 'onboard' ? 'Onboard' : 'Ground'}
      <a href="/api/attachments/${m.id}/view" ${mediaAttrs({filename: m.filename, download: `/api/attachments/${m.id}/download`})}>Open</a></span></div>`;
  }
  function wirePopup(root, m) {
    const sel = root.querySelector('[data-origin]');
    if (sel) { sel.value = m.origin; sel.onchange = () => setOrigin(m, sel.value); }
  }
  function renderPhotos() {
    layer2d?.clearLayers();
    if (view3d && group3d) { view3d.scene.remove(group3d); disposeGroup(group3d); group3d = null; view3d.render(); }
    if (params().get('photos') === '0') return;
    if (map && window.L) {
      if (layer2d?.owner !== map) { layer2d = L.layerGroup().addTo(map); layer2d.owner = map; }
      for (const m of photos()) {
        const s = photoSpot(m);
        if (!s) continue;
        L.marker([s.lat, s.lon], {icon: L.divIcon({className: `ms-cam ${m.origin}`, html: '📷', iconSize: [22, 22]}), keyboard: false})
          .bindTooltip(`<img class="ms-thumb" src="/api/attachments/${m.id}/thumb" alt="" onerror="this.remove()"><br>${h(m.filename)}`, {direction: 'top', offset: [0, -10]})
          .bindPopup(() => popupHtml(m), {minWidth: 180})
          .on('popupopen', e => wirePopup(e.popup.getElement(), m))
          .on('click', () => go(flightTime(m)))
          .addTo(layer2d);
      }
    }
    scene3d();
  }
  function disposeGroup(g) { g.traverse(o => { o.material?.map?.dispose(); o.material?.dispose(); }); }
  let iconTexture = {};
  function icon(origin) {
    if (iconTexture[origin]) return iconTexture[origin];
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.strokeStyle = origin === 'onboard' ? '#1f6feb' : '#1a7f37'; x.lineWidth = 6;
    x.beginPath(); x.arc(32, 32, 27, 0, 7); x.fill(); x.stroke();
    x.font = '30px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('📷', 32, 34);
    return (iconTexture[origin] = new THREE.CanvasTexture(c));
  }
  function scene3d() {
    if (!view3d || !loaded) return;
    if (group3d) { view3d.scene.remove(group3d); disposeGroup(group3d); }
    group3d = null;
    if (params().get('photos') === '0' || !photos().length) { view3d.render(); return; }
    group3d = new THREE.Group();
    for (const m of photos()) {
      const s = photoSpot(m);
      if (!s) continue;
      const v = s.i != null && view3d.main.byIndex.get(s.i)?.v || view3d.at(s.lat, s.lon, 1.5);
      // the same size on screen at any distance (about 26 px), just above the spot
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({map: icon(m.origin), depthTest: false, sizeAttenuation: false}));
      sprite.position.copy(v).add(new THREE.Vector3(0, view3d.r * 1.5, 0));
      sprite.scale.setScalar(.05);
      sprite.renderOrder = 10;
      sprite.userData.photo = m;
      group3d.add(sprite);
    }
    view3d.scene.add(group3d);
    wire3d();
    view3d.render();
  }
  function wire3d() {
    const canvas = view3d.renderer.domElement;
    if (canvas.dataset.media) return;
    canvas.dataset.media = '1';
    const ray = new THREE.Raycaster(), wrap = el('mapwrap');
    const hit = e => {
      if (!group3d || !view3d) return null;
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), view3d.camera);
      return ray.intersectObjects(group3d.children)[0]?.object.userData.photo || null;
    };
    const tipBox = el('mediaTip');
    canvas.addEventListener('pointermove', e => {
      const m = e.buttons ? null : hit(e);
      tipBox.hidden = !m;
      canvas.style.cursor = m ? 'pointer' : '';
      if (!m) return;
      const r = wrap.getBoundingClientRect();
      tipBox.innerHTML = `<img class="ms-thumb" src="/api/attachments/${m.id}/thumb" alt="" onerror="this.remove()"><br>${h(m.filename)}`;
      tipBox.style.left = `${e.clientX - r.left + 12}px`; tipBox.style.top = `${e.clientY - r.top + 12}px`;
    });
    canvas.addEventListener('pointerleave', () => { tipBox.hidden = true; });
    let down = null;
    canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      const m = hit(e);
      if (!m) return;
      const r = wrap.getBoundingClientRect(), pop = el('mediaPop');
      pop.innerHTML = '<button type="button" class="ms-x" aria-label="Close">×</button>' + popupHtml(m);
      pop.style.left = `${Math.min(e.clientX - r.left, r.width - 220)}px`; pop.style.top = `${Math.max(0, e.clientY - r.top - 200)}px`;
      pop.hidden = false;
      tipBox.hidden = true;
      pop.querySelector('.ms-x').onclick = () => { pop.hidden = true; };
      wirePopup(pop, m);
      go(flightTime(m));
    });
  }

  // ---- Loading
  async function reload() {
    const [r] = await Promise.all([fetch(`/api/flights/${flightId}/media`), loadKept().catch(() => {})]);
    if (!r.ok) return;
    items = (await r.json()).media || [];
    loaded = true;
    shownPhoto = null;
    renderMenu(); renderPanels(); renderLane(); renderPhotos(); updatePhoto(now);
    el('mediaPop').hidden = true;
  }
  let watched = false;
  function setup(id) {
    flightId = id;
    if (!watched && window.ResizeObserver) {  // the view changes size (fullscreen, window): the windows are placed again
      watched = true;
      let size = '';
      new ResizeObserver(() => {
        const wrap = el('mapwrap'), dims = `${wrap.clientWidth}x${wrap.clientHeight}`;
        if (dims !== size) { size = dims; applyLayout(); }
      }).observe(el('mapwrap'));
    }
    const own = (D.path || []).find(p => p.utc);
    base = own ? Date.parse(own.utc) / 1000 - own.time_s : NaN;
    if (!D.path?.length) return;
    reload().catch(error => console.error('media', error));
  }
  document.addEventListener('mediachanged', () => { if (flightId != null) reload().catch(() => {}); });
  function at(t = now) {
    if (t == null) return;
    now = t;
    if (windowsAt(t).key !== windowsKey) renderPanels(t);  // a video starts or ends
    for (const p of panels.values()) p.sync(t);
    updatePhoto(t);
  }
  function link(url) {  // "Link to this view": the chosen videos, layout and 360° look are in the address already
    for (const k of ['video', 'vlayout', 'look', 'photos']) {
      const v = params().get(k);
      v == null ? url.searchParams.delete(k) : url.searchParams.set(k, v);
    }
  }
  return {setup, at, link, layout: () => loaded && renderPanels(), map2d: () => loaded && renderPhotos(), scene3d, openSync,
    item: id => items.find(m => m.id === id), canSync: id => !!items.find(m => m.id === id)?.can_sync};
})();
