// Media sync on the flight page (Path & charts): the videos and photos of the flight play and show in step with the
// replay. Videos float over the map/3D view (picture in picture, or side by side), at most two at once; photos are
// camera markers on the map and in 3D and dots on the media lane under the time slider. The time of a file is its
// own (metadata + offset, GET /api/flights/<id>/media), changed with Sync… (PUT /api/attachments/<id>/sync).
// flight.html calls setup() once the flight is loaded, at(t) whenever the shown time changes (play loop, seeking),
// map2d() after drawing the map, scene3d() after building the 3D view, and link(url) for "Link to this view".
// URL: ?video=12,34 (chosen videos; none: video=none), ?vlayout=side, ?look=aircraft|north|free (360°), ?photos=0.
window.MediaSync = (() => {
  const MAX_RATE = 16;  // the highest playbackRate browsers accept; above it the video is moved by seeking
  const DRIFT_S = .3;   // a playing video further off the flight's time than this is moved back
  const COLORS = ['#e36209', '#8250df'];  // the two video slots (lane bands, panel edges)
  const LOOKS = {aircraft: 'With the aircraft', north: 'Fixed north', free: 'Free'};
  let items = [], base = NaN, now = null, layer2d = null, group3d = null, flightId = null, loaded = false;
  const panels = new Map();  // video id -> panel
  const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const el = id => document.getElementById(id);
  const params = () => new URLSearchParams(location.search);
  const setParam = (name, value) => {
    const url = new URL(location.href);
    value == null ? url.searchParams.delete(name) : url.searchParams.set(name, value);
    history.replaceState(history.state, '', url);
  };
  const startOf = m => m.start_utc ? Date.parse(m.start_utc) / 1000 : null;
  const flightTime = m => { const s = startOf(m); return s == null || !Number.isFinite(base) ? null : s - base; };
  const short = t => rel(t).replace(/\.\d$/, '');
  const clock = m => m.start_utc ? Times.time(m.start_utc, {seconds: true}) : 'no time';
  const offsetText = s => !s ? '' : (s > 0 ? '+' : '−') + (Math.abs(s) >= 3600 && Math.abs(s) % 3600 === 0
    ? Math.abs(s) / 3600 + ' h' : Math.abs(+s.toFixed(2)) + ' s');
  const videos = () => items.filter(m => m.kind !== 'photo');
  const photos = () => items.filter(m => m.kind === 'photo' && flightTime(m) != null);
  const playable = m => m.playable && m.kind !== 'photo';
  const lookOf = m => LOOKS[params().get('look')] ? params().get('look') : m.origin === 'onboard' ? 'aircraft' : 'free';
  function tip(m) {  // the tooltip line of a file: origin, time and offset
    return [m.origin === 'onboard' ? 'Onboard' : 'Ground', m.kind === 'video360' ? '360°' : null,
      m.start_utc ? `starts ${clock(m)}${m.offset_s ? ` (offset ${offsetText(m.offset_s)})` : ''}` : 'no time in the file: Sync…']
      .filter(Boolean).join(' · ');
  }

  // ---- Chosen videos: ?video=ids, else the first one that overlaps the flight (onboard first)
  function chosen() {
    const raw = params().get('video');
    if (raw === 'none') return [];
    const ids = (raw || '').split(',').map(Number).filter(id => videos().some(m => m.id === id && playable(m)));
    if (raw != null) return ids.slice(0, 2);
    const span = [D.path[0]?.time_s, D.path[D.path.length - 1]?.time_s];
    const over = videos().filter(m => playable(m) && flightTime(m) != null && flightTime(m) <= span[1]
      && flightTime(m) + (m.duration_s || 0) >= span[0]).sort((a, b) => (a.origin === 'onboard' ? 0 : 1) - (b.origin === 'onboard' ? 0 : 1));
    return over.slice(0, 1).map(m => m.id);
  }
  function choose(ids) {
    setParam('video', ids.length ? ids.join(',') : 'none');
    renderMenu(); renderPanels(); renderLane();
  }

  // ---- View ▾ → Video
  function renderMenu() {
    const box = el('mediaBox');
    const list = videos(), pics = items.filter(m => m.kind === 'photo');
    box.hidden = !list.length && !pics.length;
    if (box.hidden) return;
    const ids = chosen(), full = ids.length >= 2;
    box.innerHTML = '<b>Video</b>' + list.map(m => playable(m)
      ? `<label title="${h(m.filename)}&#10;${h(tip(m))}"><input type="checkbox" data-video="${m.id}" ${ids.includes(m.id) ? 'checked' : full ? 'disabled' : ''}>
        <span class="ms-name">${h(m.filename)}</span>${m.kind === 'video360' ? ' <span class="mute">360°</span>' : ''}</label>`
      : `<span class="mute ms-hint" title="${h(m.filename)}">${h(m.filename)}: 360° archive; export an equirectangular MP4 from Insta360 Studio to sync it</span>`).join('')
      + (list.some(playable) ? `<span class="pair"><select id="mediaLayout" aria-label="Video layout" title="Picture in picture: the video floats over the map or 3D view (drag its title to move it, its corner to resize it); side by side: next to it">
        <option value="pip">Layout: picture in picture</option><option value="side">Layout: side by side</option></select>
        <select id="mediaLook" aria-label="360° look" title="360° video. With the aircraft: looking along the heading. Fixed north: turns against the logged attitude (FlowState off, camera level and facing forward). Free: drag to look (ground cameras)">
        ${Object.entries(LOOKS).map(([k, v]) => `<option value="${k}">Look: ${v}</option>`).join('')}</select></span>` : '')
      + (pics.length ? `<label title="Camera markers on the map and in 3D, and dots under the time slider"><input type="checkbox" id="mediaPhotos" ${params().get('photos') === '0' ? '' : 'checked'}> Photos (${pics.length})</label>` : '');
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
      choose(box.checked ? [...now, +box.dataset.video].slice(-2) : now);
    };
    const pick = el('mediaPhotos');
    if (pick) pick.onchange = () => { setParam('photos', pick.checked ? null : '0'); renderPhotos(); renderLane(); };
  }

  // ---- Media lane under the time slider: a band per chosen video, a dot per photo; a click goes there
  function renderLane() {
    const lane = el('mediaLane'), n = D.path.length, last = Math.max(n - 1, 1);
    if (!n) return;
    const pos = t => (nearestIndex(t) / last * 100);
    const inside = t => t >= D.path[0].time_s - 1 && t <= D.path[n - 1].time_s + 1;
    const ids = chosen();
    const bands = ids.map((id, k) => {
      const m = items.find(x => x.id === id), a = flightTime(m);
      if (a == null) return '';
      const b = a + (m.duration_s || 0);
      if (b < D.path[0].time_s || a > D.path[n - 1].time_s) return '';
      const left = pos(Math.max(a, D.path[0].time_s)), right = pos(Math.min(b, D.path[n - 1].time_s));
      return `<button type="button" class="ms-band" data-t="${Math.max(a, D.path[0].time_s)}" tabindex="-1" style="left:${left.toFixed(2)}%;width:${Math.max(.5, right - left).toFixed(2)}%;--c:${COLORS[k]};top:${k * 4}px"
        title="${h(m.filename)}: ${h(short(a))} – ${h(short(b))}"></button>`;
    }).join('');
    const dots = params().get('photos') === '0' ? '' : photos().filter(m => inside(flightTime(m))).map(m =>
      `<button type="button" class="ms-dot ${m.origin}" data-t="${flightTime(m)}" tabindex="-1" style="left:${pos(flightTime(m)).toFixed(2)}%"
        title="${h(short(flightTime(m)))} ${h(m.filename)} (${m.origin === 'onboard' ? 'onboard' : 'ground'})"></button>`).join('');
    lane.innerHTML = bands + dots;
    lane.hidden = !bands && !dots;
    lane.parentElement.classList.toggle('lane', !lane.hidden);
    lane.onclick = e => { const b = e.target.closest('button'); if (b) go(+b.dataset.t); };
  }
  function go(t) {
    show(nearestIndex(t), t);
    if (playing) playing.t = t;
  }

  // ---- Video panels
  function applyLayout() {
    const side = params().get('vlayout') === 'side' && panels.size;
    el('mapwrap').classList.toggle('media-side', !!side);
    for (const p of panels.values()) if (!side) p.place(); else p.box.style.cssText = `--c:${p.color}`;
    map?.invalidateSize();
  }
  function renderPanels() {
    const ids = chosen();
    for (const [id, p] of panels) if (!ids.includes(id)) { p.close(); panels.delete(id); }
    ids.forEach((id, k) => {
      const m = items.find(x => x.id === id);
      const p = panels.get(id);
      if (p && p.item.kind === m.kind) { p.update(m, k); return; }
      p?.close();
      panels.set(id, panel(m, k));
    });
    applyLayout();
    if (now != null) at(now);
  }
  function panel(m, slot) {
    const box = document.createElement('div');
    box.className = 'media-pip';
    box.innerHTML = `<div class="mp-head"><span class="mp-name"></span><span class="mp-time mute"></span>
      <button type="button" class="mp-btn mp-sound" title="Sound: on at 1× only">🔇</button>
      <button type="button" class="mp-btn mp-more" aria-haspopup="menu" aria-label="More for this video" title="Sync…, onboard or ground, open">⋯</button>
      <button type="button" class="mp-btn mp-close" aria-label="Hide this video" title="Hide (View ▾ → Video shows it again)">×</button></div>
      <div class="mp-body"><video muted playsinline preload="auto"></video><div class="mp-out" hidden></div></div>`;
    el('mediaPanels').append(box);
    const video = box.querySelector('video'), out = box.querySelector('.mp-out');
    video.src = `/api/attachments/${m.id}/view`;
    const p = {item: m, box, video, slot, color: COLORS[slot], sound: false, ft: null};
    p.update = (item, k) => {
      p.item = item; p.slot = k; p.color = COLORS[k]; p.ft = flightTime(item);
      box.style.setProperty('--c', p.color);
      box.querySelector('.mp-name').textContent = item.filename;
      box.querySelector('.mp-name').title = `${item.filename}\n${tip(item)}`;
      box.querySelector('.mp-time').textContent = item.offset_s ? offsetText(item.offset_s) : '';
    };
    p.update(m, slot);
    p.place = () => {  // picture in picture: top right, the second one under it
      if (p.moved) { box.style.left = p.moved.left; box.style.top = p.moved.top; box.style.width = p.moved.width; return; }
      const wrap = el('mapwrap'), n = Math.max(1, panels.size), head = 26;  // both fit in the view's height
      const w = Math.max(180, Math.min(wrap.clientWidth * .36, 420, ((wrap.clientHeight - 8 * (n + 1)) / n - head) * 16 / 9));
      box.style.cssText = `--c:${p.color};width:${w}px;right:8px;top:${8 + slot * (w * 9 / 16 + head + 8)}px`;
    };
    const head = box.querySelector('.mp-head');
    head.onpointerdown = e => {  // drag the panel by its title
      if (e.target.closest('button') || el('mapwrap').classList.contains('media-side')) return;
      const wrap = el('mapwrap').getBoundingClientRect(), r = box.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      head.setPointerCapture(e.pointerId);
      head.onpointermove = ev => {
        box.style.right = 'auto';
        box.style.left = Math.max(0, Math.min(wrap.width - r.width, ev.clientX - wrap.left - dx)) + 'px';
        box.style.top = Math.max(0, Math.min(wrap.height - 30, ev.clientY - wrap.top - dy)) + 'px';
      };
      head.onpointerup = () => { head.onpointermove = null; p.moved = {left: box.style.left, top: box.style.top, width: box.style.width}; };
    };
    new ResizeObserver(() => { if (p.moved && box.style.width) p.moved.width = box.style.width; p.resize?.(); }).observe(box);
    const sound = box.querySelector('.mp-sound');
    sound.onclick = () => { p.sound = !p.sound; sound.textContent = p.sound ? '🔊' : '🔇'; if (now != null) p.sync(now); };
    box.querySelector('.mp-close').onclick = () => choose(chosen().filter(id => id !== p.item.id));
    box.querySelector('.mp-more').onclick = e => { e.stopPropagation(); moreMenu(p, e.currentTarget); };
    video.addEventListener('loadedmetadata', () => { if (now != null) p.sync(now); });
    video.addEventListener('seeked', () => { if (!playing && now != null) p.sync(now); });  // land on the paused time
    p.sync = t => {
      const v = video, vt = p.ft == null ? null : t - p.ft, dur = p.item.duration_s || v.duration || 0;
      const outside = vt == null ? 'No time in this file: use Sync…' : vt < 0 ? `Video starts at ${short(p.ft)}`
        : dur && vt > dur ? `Video ended at ${short(p.ft + dur)}` : '';
      out.hidden = !outside;
      out.textContent = outside;
      if (outside && p.item.suggest_offset_s && p.item.can_sync)  // a camera writing local time as UTC
        out.textContent += ` · the file's time looks ${Math.abs(p.item.suggest_offset_s) / 3600} h off: ⋯ → Sync…`;
      box.classList.toggle('mp-dark', !!outside);
      if (outside) { if (!v.paused) v.pause(); return; }
      const speed = +el('playSpeed').value;
      if (!playing) {
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - vt) > .04) v.currentTime = vt;  // also while an earlier seek runs
      } else if (speed <= MAX_RATE) {
        if (v.playbackRate !== speed) { try { v.playbackRate = speed; } catch { /* over this browser's limit */ } }
        v.muted = !(p.sound && speed === 1);
        if (Math.abs(v.currentTime - vt) > Math.max(DRIFT_S, .15 * speed) && !v.seeking) v.currentTime = vt;
        if (v.paused) v.play().catch(() => {});
      } else {  // faster than the browser plays: follow by seeking
        if (!v.paused) v.pause();
        if (!v.seeking && Math.abs(v.currentTime - vt) > .1) v.currentTime = vt;
      }
      p.draw?.(t);
    };
    p.close = () => { p.dispose?.(); video.pause(); video.removeAttribute('src'); video.load(); box.remove(); };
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
    let yaw = 0, pitch = 0, look = lookOf(p.item), frame = 0;
    p.setLook = value => { look = value; yaw = pitch = 0; p.draw(now); };
    p.resize = () => {
      const w = body.clientWidth, hh = body.clientHeight;
      if (!w || !hh) return;
      renderer.setSize(w, hh); camera.aspect = w / hh; camera.updateProjectionMatrix(); p.draw(now);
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
    canvas.onwheel = e => { e.preventDefault(); camera.fov = Math.max(25, Math.min(110, camera.fov + e.deltaY * .05)); camera.updateProjectionMatrix(); p.draw(now); };
    video.addEventListener('seeked', () => p.draw(now));
    p.dispose = () => { cancelAnimationFrame(frame); texture.dispose(); geometry.dispose(); ball.material.dispose(); renderer.dispose(); };
    p.resize();
  }

  // ---- ⋯ of a video panel, and the photo popup's origin choice
  function moreMenu(p, button) {
    const pop = el('mediaMenu'), m = p.item;
    pop.innerHTML = (m.can_sync ? `<button type="button" class="ext-item" data-act="sync">Sync…</button>
      <div class="ms-origin mute">Filmed <button type="button" class="ext-item${m.origin === 'onboard' ? ' on' : ''}" data-origin="onboard">Onboard</button><button type="button" class="ext-item${m.origin === 'ground' ? ' on' : ''}" data-origin="ground">Ground</button></div>` : '')
      + `<a class="ext-item" href="/api/attachments/${m.id}/view" target="_blank" rel="noopener">Open in a new tab</a>
      <a class="ext-item" href="/api/attachments/${m.id}/download">Download</a>`;
    const r = button.getBoundingClientRect();
    pop.style.left = `${Math.max(8, r.right - 220 + scrollX)}px`; pop.style.top = `${r.bottom + 4 + scrollY}px`;
    pop.hidden = false;
    pop.onclick = async e => {
      const b = e.target.closest('[data-act], [data-origin]');
      if (!b) return;
      pop.hidden = true;
      if (b.dataset.act === 'sync') openSync(m.id);
      else await setOrigin(m, b.dataset.origin);
    };
  }
  document.addEventListener('click', e => { const pop = el('mediaMenu'); if (pop && !pop.hidden && !e.target.closest('#mediaMenu')) pop.hidden = true; });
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
  <div class="ms-offset"><label>Offset <input type="number" id="msSyncOffset" step="0.01" aria-label="Offset in seconds"> s</label>
    <button type="button" data-hours="-1">−1 h</button><button type="button" data-hours="1">+1 h</button>
    <button type="button" id="msSyncReset">Reset to metadata</button></div>
  <p class="mute" id="msSyncStart"></p>
  <p class="dialog-error" id="msSyncError" role="alert"></p>
  <div class="row"><button type="button" class="primary" id="msSyncSave">Save</button> <button type="button" class="sec" id="msSyncCancel">Cancel</button>
    <details class="af-help"><summary class="mute">Help</summary><p>Step the video to a moment you can recognise (takeoff, a turn, a
    flash), move the play bar to the same moment, then <b>Match these moments</b>. Or type the offset. The time belongs to
    the file: every flight and log it is linked to uses it.</p></details></div></dialog>`);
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
  const flightNow = () => now ?? D.path[+el('scrub').value]?.time_s ?? 0;
  function paintSync() {
    if (!syncing) return;
    const m = syncing.item, v = el('msSyncVideo'), meta = m.meta_start_utc ? Date.parse(m.meta_start_utc) / 1000 : null;
    el('msSyncVideoAt').textContent = 'Video at ' + v.currentTime.toFixed(2) + ' s';
    el('msSyncFlightAt').textContent = rel(flightNow());
    const start = meta == null && !offset() ? null : (meta || 0) + offset();
    el('msSyncStart').textContent = start == null ? 'No time in the file: match a moment or type the start as an offset.'
      : `Starts ${Times.time(new Date(start * 1000).toISOString(), {seconds: true})} (${short(start - base)} from takeoff)`
        + (meta != null ? ` · metadata ${Times.time(m.meta_start_utc, {seconds: true})}` : '');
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
      v.src = `/api/attachments/${m.id}/view`;
      const ft = flightTime(m), t = ft == null ? 0 : Math.max(0, flightNow() - ft);
      v.addEventListener('loadedmetadata', () => { v.currentTime = Math.min(t, v.duration || t); }, {once: true});
    }
    const s = m.suggest_offset_s;
    el('msSyncSuggest').hidden = !s;
    if (s) {
      el('msSyncSuggest').innerHTML = `The file's time is ${Math.abs(s) / 3600} h off the flight: the camera may have written local time as UTC.
        <button type="button" id="msSyncShift">Shift ${s > 0 ? '+' : '−'}${Math.abs(s) / 3600} h</button>`;
      el('msSyncShift').onclick = () => setOffset(s);
    }
    paintSync();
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
    const r = await fetch(`/api/flights/${flightId}/media`);
    if (!r.ok) return;
    items = (await r.json()).media || [];
    loaded = true;
    renderMenu(); renderPanels(); renderLane(); renderPhotos();
    el('mediaPop').hidden = true;
  }
  function setup(id) {
    flightId = id;
    const own = (D.path || []).find(p => p.utc);
    base = own ? Date.parse(own.utc) / 1000 - own.time_s : NaN;
    if (!D.path?.length) return;
    reload().catch(error => console.error('media', error));
  }
  document.addEventListener('mediachanged', () => { if (flightId != null) reload().catch(() => {}); });
  function at(t = now) {
    if (t == null) return;
    now = t;
    for (const p of panels.values()) p.sync(t);
  }
  function link(url) {  // "Link to this view": the chosen videos, layout and 360° look are in the address already
    for (const k of ['video', 'vlayout', 'look', 'photos']) {
      const v = params().get(k);
      v == null ? url.searchParams.delete(k) : url.searchParams.set(k, v);
    }
  }
  return {setup, at, link, map2d: () => loaded && renderPhotos(), scene3d, openSync,
    item: id => items.find(m => m.id === id), canSync: id => !!items.find(m => m.id === id)?.can_sync};
})();
