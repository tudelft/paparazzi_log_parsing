// Two screens (flight page, next to Fullscreen): the page fills this screen and a second window takes a part of it to the
// other one. The parts are the page's own elements, moved into that window, so everything keeps working on both: play,
// seeks, zoom, hover. They go back when either side ends it.
//   charts: this screen the view with the videos under it, the other the play bar and the charts
//   drone:  this screen the view and the play bar, the other the videos and under them the charts
//   videos: this screen the view, the play bar and the charts, the other the videos
// The browser needs the permission to manage windows to place the second window itself (Chrome, Edge; asked for once);
// without it the window opens on this screen, to be dragged to the other.
window.TwoScreens = (() => {
  const PARTS = {charts: ['.playbar', '#chartBar', '#charts'], drone: ['#mediaPanels', '#chartBar', '#charts'], videos: ['#mediaPanels']};
  let win = null, layout = null, moved = [], watch = null;
  let screens = null;  // ScreenDetails, once allowed
  let fillOnClick = () => {};  // the next click in the second window makes it fullscreen
  let movedAt = -1e9;  // when windows were opened or moved: the browser may then leave fullscreen for a moment, which is no Esc
  const moving = () => !!win && performance.now() - movedAt < 2000;
  const doc = () => win?.document || null;
  // The page's styles, and day or night, in the second window
  function dress(d) {
    for (const s of document.querySelectorAll('link[rel="stylesheet"], style')) {
      const copy = d.importNode(s, true);
      if (copy.href) { copy.href = s.href; copy.onload = () => fit(); }
      d.head.append(copy);
    }
    d.documentElement.className = document.documentElement.className;
    d.title = document.title;
  }
  // The charts share the height that is left in the second window; then everything is drawn at its new size
  function fit() {
    if (!win) return;
    const charts = doc().getElementById('charts');
    if (charts) {
      const blocks = [...charts.children];
      const heads = blocks.reduce((sum, b) => sum + b.firstElementChild.offsetHeight + 20, 0);
      const room = win.innerHeight - charts.getBoundingClientRect().top - win.scrollY - 24 - heads;
      doc().body.style.setProperty('--chart-h', Math.max(110, Math.floor(room / Math.max(1, blocks.length))) + 'px');
    }
    dispatchEvent(new Event('resize'));
  }
  // The other screen's place: {left, top, width, height}; null when the browser does not tell
  async function otherScreen() {
    if (!screen.isExtended || !window.getScreenDetails) return null;
    screens = await getScreenDetails().catch(() => null);
    const s = screens?.screens.find(s => s !== screens.currentScreen);
    return s ? {here: screens.currentScreen, ...place(s)} : null;
  }
  const place = s => ({left: s.availLeft, top: s.availTop, width: s.availWidth, height: s.availHeight});
  // The two windows change screens: this page goes fullscreen on the other one, the second window to this one
  async function swap() {
    const here = screens?.currentScreen, there = screens?.screens.find(s => s !== here);
    if (!win || !there) return;
    movedAt = performance.now();
    if (doc().fullscreenElement) await doc().exitFullscreen().catch(() => {});  // a fullscreen window cannot be moved
    const moved = await document.documentElement.requestFullscreen({screen: there}).then(() => true, () => false);
    if (!moved) { $('twoNote').textContent = 'The browser did not move this window: drag both windows to the other screen.'; return false; }
    const at = place(here);
    movedAt = performance.now();
    win.moveTo(at.left, at.top); win.resizeTo(at.width, at.height);
    fillOnClick();  // it had to leave fullscreen to move
    return true;
  }
  async function start(name) {
    if (!win) {
      const other = await otherScreen();
      // this screen first: the browser then still allows the window on the other one with the same click. Not when it is
      // fullscreen already: asking again changes nothing but uses up the click, and the window is blocked.
      if (other && !document.fullscreenElement && document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen({screen: other.here}).catch(() => {});
      const at = other || {left: screenX + 80, top: screenY + 80, width: Math.round(outerWidth * .8), height: Math.round(outerHeight * .8)};
      win = window.open('', '', `popup,left=${at.left},top=${at.top},width=${at.width},height=${at.height}`);
      if (!win) return false;
      movedAt = performance.now();
      MediaWindows.closeAll();
      dress(doc());
      listen(win, !!other);
    } else putBack();
    layout = name;
    const d = doc();
    d.body.className = `second second-${name}`;
    for (const part of PARTS[name]) {
      const node = document.querySelector(`#panel-path ${part}`), mark = document.createComment(part);
      node.replaceWith(mark);
      d.body.append(node);
      moved.push([node, mark]);
    }
    if (name === 'drone') {  // the mode band above these charts too
      const band = d.createElement('div');
      band.className = 'modes'; band.id = 'modesSecond'; band.hidden = $('modes').hidden;
      d.getElementById('charts').before(band);
      FlightModes.bind(band);
    }
    const charts = d.getElementById('charts');
    if (charts) (watch = new MutationObserver(fit)).observe(charts, {childList: true});
    document.body.classList.add('two', `two-${name}`);
    Full.set(true, {browser: false});
    paint();
    MediaSync.layout();
    fit();
    return true;
  }
  function listen(w, onOther) {  // the second window's own button and keys
    const d = w.document, button = d.createElement('button');
    button.type = 'button'; button.className = 'second-full'; button.textContent = '⛶ Fullscreen';
    button.title = onOther ? 'Click anywhere in this window, or press F, to fill this screen (Esc leaves)' : 'Fullscreen on this screen (F; Esc leaves)';
    d.documentElement.append(button);
    const full = () => (d.fullscreenElement ? d.exitFullscreen() : d.documentElement.requestFullscreen?.())?.catch(() => {});
    button.onclick = full;
    // A browser gives a window fullscreen only after a click in it (or when the site is allowed to without): on the other
    // screen the first click anywhere in this window does it. Not on a list, which would close.
    let first = false;
    fillOnClick = () => {
      first = true;
      button.hidden = false; button.textContent = '⛶ Click anywhere to fill this screen';
    };
    if (onOther) fillOnClick();
    if (onOther) d.documentElement.requestFullscreen?.().catch(() => {});
    d.addEventListener('click', e => {
      if (!first || e.target.closest('select, .second-full') || d.fullscreenElement) return;
      first = false; full();
      if (e.target.closest('.mp-body')) e.stopPropagation();  // this click does not play as well
    }, true);
    d.addEventListener('fullscreenchange', () => { first = false; button.hidden = !!d.fullscreenElement; button.textContent = '⛶ Fullscreen'; });
    d.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') {  // closes an open menu, else ends two screens (in fullscreen the browser takes the key)
        const menu = d.querySelector('#mediaMenu:not([hidden]), #chartBar .menu-pop:not([hidden])');
        if (menu) menu.hidden = true; else end(true);
        return;
      }
      if ((e.key === 'f' || e.key === 'F') && !e.target.closest('input:not([type=checkbox]), select')) full(); else PlayerKeys.handle(e);
    });
    d.addEventListener('click', ShowMenu.closeOthers);
    d.addEventListener('pointerdown', PlayerKeys.onPointerDown, true);
    w.addEventListener('resize', fit);
    w.addEventListener('pagehide', () => end());
  }
  function putBack() {  // every part to its own place in the page
    watch?.disconnect(); watch = null;
    for (const [node, mark] of moved) mark.replaceWith(node);
    moved = [];
    const menu = doc().getElementById('mediaMenu');  // a video's ⋯ menu opened there
    if (menu) { menu.hidden = true; document.body.append(menu); }
    doc().getElementById('modesSecond')?.remove();
    document.body.classList.remove('two', `two-${layout}`);
  }
  // Back to one screen, which stays fullscreen (leave: also leaves that, as Esc and another tab do)
  function end(leave = false) {
    if (!win) return;
    putBack();
    const old = win;
    win = layout = null;
    old.close();
    Full.set(leave !== true);
    paint();
    MediaSync.layout();
    dispatchEvent(new Event('resize'));
  }
  // The menu: a small picture of both screens for each layout
  const box = (x, y, w, h, c, text) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1" fill="${c}"/>${text ? `<text x="${x + w / 2}" y="${y + h / 2 + 3}" text-anchor="middle" font-size="8" fill="#fff">${text}</text>` : ''}`;
  const VIEW = '#5f7d4f', VIDEO = '#1f6feb', CHART = '#8c959f', BAR = '#b7791f';
  const PICTURES = {
    charts: box(2, 2, 52, 18, VIEW, '3D') + box(2, 21, 25.5, 11, VIDEO, '▶') + box(28.5, 21, 25.5, 11, VIDEO, '▶') + box(62, 2, 52, 4, BAR) + box(62, 7, 52, 12, CHART) + box(62, 20, 52, 12, CHART),
    drone: box(2, 2, 52, 25, VIEW, '3D') + box(2, 28, 52, 4, BAR) + box(62, 2, 25.5, 15, VIDEO, '▶') + box(88.5, 2, 25.5, 15, VIDEO, '▶') + box(62, 18, 52, 14, CHART),
    videos: box(2, 2, 52, 16, VIEW, '3D') + box(2, 19, 52, 4, BAR) + box(2, 24, 52, 8, CHART) + box(62, 2, 25.5, 30, VIDEO, '▶') + box(88.5, 2, 25.5, 30, VIDEO, '▶'),
  };
  const NAMES = {charts: ['View and charts', 'Videos with the view; play bar and charts on the other screen'],
    drone: ['Drone big', 'Videos and charts on the other screen'], videos: ['Videos big', 'Only the videos on the other screen']};
  function paint() {
    // computers only; hidden when the browser says there is one screen
    $('twoWrap').hidden = !win && (!matchMedia('(pointer: fine)').matches || screen.isExtended === false);
    $('twoBtn').setAttribute('aria-pressed', String(!!win));
    $('twoMenu').innerHTML = Object.entries(NAMES).map(([key, [name, about]]) => `<button type="button" class="two-item${key === layout ? ' on' : ''}" data-two="${key}">
        <svg viewBox="0 0 116 34" width="116" height="34" aria-hidden="true"><rect width="56" height="34" rx="2" fill="#22272e"/><rect x="60" width="56" height="34" rx="2" fill="#22272e"/>${PICTURES[key]}</svg>
        <span><b>${name}</b><br><span class="mute">${about}</span></span></button>`).join('')
      + (win && screens?.screens.length > 1 ? '<button type="button" class="two-item" data-two="swap"><b>⇄ Swap the screens</b></button>' : '')
      + (win ? '<button type="button" class="two-item" data-two=""><b>Back to one screen</b></button>' : '')
      + '<p class="mute" id="twoNote" role="status"></p>';
    $('twoNote').textContent = win || window.getScreenDetails ? '' : 'This browser opens the second window here: drag it to the other screen.';
  }
  document.addEventListener('DOMContentLoaded', () => {
    $('twoMenu').onclick = async e => {
      const item = e.target.closest('[data-two]');
      if (!item) return;
      if (!item.dataset.two) { $('twoMenu').hidden = true; end(); return; }
      if (item.dataset.two === 'swap') { if (await swap()) $('twoMenu').hidden = true; return; }
      if (await start(item.dataset.two)) $('twoMenu').hidden = true;
      else { paint(); $('twoNote').textContent = 'The browser blocked the second window: allow pop-ups for this site, then choose again.'; }
    };
    paint();
    screen.addEventListener?.('change', paint);
  });
  addEventListener('nightchange', () => { if (win) doc().documentElement.className = document.documentElement.className; });
  addEventListener('pagehide', () => win?.close());
  return {doc, end, paint, moving, on: () => !!win, layout: () => layout};
})();
