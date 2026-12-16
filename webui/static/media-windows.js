// A video of the flight page in a browser window of its own, on any screen (media-sync.js: ⧉, or dragged out of the view).
// The live <video> or 360° canvas moves into the window, so the page keeps driving it: play, seeks, speed and look.
// Chrome keeps new windows on the page's screen unless the site may manage windows; asked for once, on ⧉ with two screens.
window.MediaWindows = (() => {
  const open = new Map();  // video id -> window
  const CSS = `html, body { margin:0; height:100%; background:#000; overflow:hidden; font:13px system-ui, sans-serif; color:#fff; }
    .mp-body { position:fixed; inset:0; } .mp-body video, .mp-body canvas { position:absolute; inset:0; width:100%; height:100%; object-fit:contain; }
    .mp-body video.mp-src { visibility:hidden; } .mp-hint { display:none; }
    .bar { position:fixed; right:8px; top:8px; display:flex; gap:4px; opacity:0; transition:opacity .2s; } body:hover .bar, .bar:focus-within { opacity:1; }
    .bar button { background:rgba(20,25,35,.8); color:#fff; border:0; border-radius:6px; padding:6px 10px; font:inherit; cursor:pointer; }
    .off { position:fixed; left:50%; bottom:12px; transform:translateX(-50%); background:rgba(20,25,35,.8); border-radius:6px; padding:4px 10px; } [hidden] { display:none !important; }`;
  let screens = null;  // ScreenDetails, once allowed
  // Where a window goes: at the pointer after a drag, else on the other screen when there is one
  async function place(at) {
    if (at) return at;
    if (!screens && window.screen.isExtended && window.getScreenDetails) screens = await getScreenDetails().catch(() => null);
    const other = screens?.screens.find(s => s !== screens.currentScreen);
    return other ? {x: other.availLeft + 40, y: other.availTop + 40} : {x: screenX + 60, y: screenY + 90};
  }
  // Moves p's picture to its own window; false when the browser blocks it. back(): called when the window closes.
  async function show(p, {at = null, back}) {
    const id = p.item.id, r = p.box.querySelector('.mp-body').getBoundingClientRect();
    if (open.has(id)) { open.get(id).focus(); return true; }
    const w = Math.max(480, Math.round(r.width)), spot = await place(at);
    const win = window.open('', '', `popup,width=${w},height=${Math.round(w * 9 / 16)},left=${Math.round(spot.x)},top=${Math.round(spot.y)}`);
    if (!win) return false;
    const doc = win.document, body = p.box.querySelector('.mp-body');
    doc.title = p.item.filename;
    doc.head.insertAdjacentHTML('beforeend', `<style>${CSS}</style>`);
    doc.body.append(body);
    doc.body.insertAdjacentHTML('beforeend', `<div class="off" hidden>Not filming at this moment</div>
      <div class="bar"><button type="button" data-do="sound" title="Sound: on at 1× only"></button><button type="button" data-do="full" title="Fullscreen on this screen (F or double-click; Esc leaves)">⛶</button></div>`);
    const soundButton = doc.querySelector('[data-do=sound]'), own = p.box.querySelector('.mp-sound');
    const full = () => (doc.fullscreenElement ? doc.exitFullscreen() : doc.documentElement.requestFullscreen?.())?.catch(() => {});
    soundButton.textContent = own.textContent;
    soundButton.onclick = () => { own.click(); soundButton.textContent = own.textContent; };
    doc.querySelector('[data-do=full]').onclick = full;
    doc.ondblclick = e => { if (!e.target.closest('button')) full(); };
    doc.onkeydown = e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('button')) return;
      if (e.key === 'f' || e.key === 'F') full();
      else if (e.key === ' ') { e.preventDefault(); document.getElementById('play').click(); }
    };
    win.onresize = () => p.resize?.();
    win.onpagehide = () => {  // closed, also by the user: the picture goes back into the page
      if (!open.delete(id)) return;
      p.box.append(body);
      back();
    };
    open.set(id, win);
    p.resize?.();
    return true;
  }
  function close(id) { open.get(id)?.close(); }
  function running(id, on) { const off = open.get(id)?.document.querySelector('.off'); if (off) off.hidden = on; }
  addEventListener('pagehide', () => { for (const win of open.values()) win.close(); });
  return {show, close, closeAll: () => { for (const win of [...open.values()]) win.close(); }, running};
})();
