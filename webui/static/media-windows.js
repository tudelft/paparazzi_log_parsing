// A video of the flight page in a browser window of its own, on any screen (media-panels.js: ⧉, or dragged out of the
// view). The live <video> or 360° canvas moves into the window, so the page keeps driving it.
// From flight-*.js: PlayerKeys.
window.MediaWindows = (() => {
  const MIN_WIDTH = 480;

  const windows = new Map();  // video id -> browser window
  let screens = null;         // ScreenDetails, once allowed

  const CSS = `
    html, body { margin:0; height:100%; background:#000; overflow:hidden; font:13px system-ui, sans-serif; color:#fff; }
    [hidden] { display:none !important; }
    .mp-body { position:fixed; inset:0; }
    .mp-body video, .mp-body canvas { position:absolute; inset:0; width:100%; height:100%; object-fit:contain;
      filter:var(--picture, none); }
    .mp-body video.mp-src { visibility:hidden; }
    .mp-hint { display:none; }
    .bar { position:fixed; right:8px; top:8px; display:flex; gap:4px; opacity:0; transition:opacity .2s; }
    body:hover .bar, .bar:focus-within { opacity:1; }
    .bar button { background:rgba(20,25,35,.8); color:#fff; border:0; border-radius:6px; padding:6px 10px; font:inherit;
      cursor:pointer; }
    .off { position:fixed; left:50%; bottom:12px; transform:translateX(-50%); background:rgba(20,25,35,.8);
      border-radius:6px; padding:4px 10px; }`;
  const CONTROLS_HTML = `
    <div class="off" hidden>Not filming at this moment</div>
    <div class="bar">
      <button type="button" data-do="sound" title="Sound: on at 1× only"></button>
      <button type="button" data-do="full"
        title="Fullscreen on this screen (F or double-click; Esc leaves)">⛶</button></div>`;

  // Where a window goes: at the pointer after a drag, else on the other screen when there is one. Chrome keeps new
  // windows on the page's screen unless the site may manage windows: asked for once, with two screens.
  async function findPlace(at) {
    if (at) return at;
    if (!screens && window.screen.isExtended && window.getScreenDetails) {
      screens = await getScreenDetails().catch(() => null);
    }
    const other = screens?.screens.find(screen => screen !== screens.currentScreen);
    return other ? {x: other.availLeft + 40, y: other.availTop + 40} : {x: screenX + 60, y: screenY + 90};
  }

  // Moves the picture of a VideoPanel to its own window; false when the browser blocks it. back(): the window closed.
  async function show(panel, {at = null, back}) {
    const {id, filename} = panel.file, body = panel.box.querySelector('.mp-body');
    if (windows.has(id)) {
      windows.get(id).focus();
      return true;
    }
    const width = Math.max(MIN_WIDTH, Math.round(body.getBoundingClientRect().width));
    const height = Math.round(width * 9 / 16);
    const {x, y} = await findPlace(at);
    const place = `width=${width},height=${height},left=${Math.round(x)},top=${Math.round(y)}`;
    const win = window.open('', '', `popup,${place}`);
    if (!win) return false;
    const page = win.document;
    page.title = filename;
    page.head.insertAdjacentHTML('beforeend', `<style>${CSS}</style>`);
    page.body.append(body);
    page.body.insertAdjacentHTML('beforeend', CONTROLS_HTML);
    setUpControls(page, panel);
    win.onresize = () => panel.resized();
    win.onpagehide = () => {  // closed, also by the user: the picture goes back into the page
      if (!windows.delete(id)) return;
      panel.box.append(body);
      back();
    };
    windows.set(id, win);
    panel.resized();
    return true;
  }
  function setUpControls(page, panel) {
    const sound = page.querySelector('[data-do=sound]'), panelSound = panel.box.querySelector('.mp-sound');
    sound.textContent = panelSound.textContent;
    sound.onclick = () => {
      panelSound.click();
      sound.textContent = panelSound.textContent;
    };
    const toggleFullscreen = () => {
      const done = page.fullscreenElement ? page.exitFullscreen() : page.documentElement.requestFullscreen?.();
      done?.catch(() => {});
    };
    page.querySelector('[data-do=full]').onclick = toggleFullscreen;
    page.ondblclick = event => { if (!event.target.closest('button')) toggleFullscreen(); };
    page.onkeydown = event => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key.toLowerCase() === 'f') toggleFullscreen();
      else PlayerKeys.handle(event);
    };
    page.addEventListener('pointerdown', PlayerKeys.onPointerDown, true);
  }

  function close(id) { windows.get(id)?.close(); }
  function closeAll() {
    for (const win of [...windows.values()]) win.close();
  }
  function running(id, isRunning) {  // "Not filming at this moment"
    const note = windows.get(id)?.document.querySelector('.off');
    if (note) note.hidden = isRunning;
  }
  addEventListener('pagehide', closeAll);

  return {show, close, closeAll, running};
})();
