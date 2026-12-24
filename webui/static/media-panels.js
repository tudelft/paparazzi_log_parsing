// The video windows of the flight page, over the map/3D view or next to it. A chosen video has a window only while it
// runs at the shown time, at most MAX_SHOWN at once, and its picture is kept in step with the replay.
// Every window is a VideoPanel; ⧉ moves its picture to a browser window of its own (media-windows.js).
// From flight-*.js: D, map, playing, Replay. From two-screens.js: TwoScreens.
window.MediaPanels = (() => {
  const MAX_SHOWN = 2;  // more videos running at the same time: the first two (onboard first)
  const WARM_S = 4;     // a video starting within this many seconds gets its (hidden) window ready
  const GAP = 8;        // between the windows and around them [px]

  // Keeping a playing video in step
  const MAX_RATE = 16;           // the highest playbackRate browsers accept; above it the video is moved by seeking
  const MAX_DRIFT_S = .3;        // further off the flight's time than this: moved there
  const NUDGE_START_S = .06;     // further off than this: plays a little faster or slower ...
  const NUDGE_STOP_S = .02;      // ... until it is this close
  const NUDGE_RATE = .08;
  const MAX_NUDGE_SPEED = 4;     // the highest play speed at which it is nudged
  const PAUSED_TOLERANCE_S = .04;
  const SEEKING_TOLERANCE_S = .1;

  const DRAG_OUT_PX = 30;    // let go this far outside the view: opens in its own window
  const CLICK_MOVE_PX = 5;   // a press that moves less is a click, not a drag

  let isStarted = false;     // Path & charts was opened: until then no video is loaded, so it does not slow the page
  const panels = new Map();  // video id -> VideoPanel
  let windowsKey = '';       // the windows drawn last, to see when a video starts or ends
  let layoutKey = '';

  const clamp = (value, max) => Math.max(0, Math.min(max, value));
  const isFixedPlace = () => TwoScreens.on() || $('mapwrap').classList.contains('media-side');  // not to be dragged

  const POP_HELP = 'Open in a window of its own, also on another screen; it stays in step. '
    + 'Or drag the video out of the view';
  const PANEL_HTML = `
    <div class="mp-head">
      <span class="mp-name"></span><span class="mp-time mute"></span>
      <button type="button" class="mp-btn mp-sound" title="Sound: on at 1× only">🔇</button>
      <button type="button" class="mp-btn mp-pop" hidden aria-label="Own window"
        title="${POP_HELP}">⧉</button>
      <button type="button" class="mp-btn mp-more" aria-haspopup="menu" aria-label="More for this video"
        title="Sync…, onboard or ground, open, brightness and contrast">⋯</button>
      <button type="button" class="mp-btn mp-close" aria-label="Hide this video"
        title="Hide (Video ▾ shows it again)">×</button>
    </div>
    <div class="mp-body"><video muted playsinline preload="auto"></video></div>`;

  class VideoPanel {
    file;
    slot = 0;         // its place in the stack of windows
    popped = false;   // its picture is in a window of its own
    soundOn = false;
    nudge = 0;        // playing a little faster (1) or slower (-1) to get back in step
    moved = null;     // {left, top, width} once the user dragged it
    view360 = null;   // media-sphere.js, once loaded

    constructor(file) {
      this.box = document.createElement('div');
      this.box.className = 'media-pip';
      this.box.innerHTML = PANEL_HTML;
      $('mediaPanels').append(this.box);
      this.video = this.find('video');
      this.body = this.find('.mp-body');  // kept: it may move to a window of its own
      MediaOffline.setSource(this.video, file);
      this.update(file);
      // Phones and tablets have no windows of their own: there the browser's picture in picture is used
      this.canHaveWindow = matchMedia('(pointer: fine)').matches;
      this.setUpDragging();
      this.setUpButtons();
      this.setUpPicture();
      new ResizeObserver(() => {
        if (this.moved && this.box.style.width) this.moved.width = this.box.style.width;
        this.resized();
      }).observe(this.box);
      if (MediaFiles.is360(file)) MediaSphere.attach(this);
    }

    find(selector) { return this.box.querySelector(selector); }
    get isVisible() { return !this.box.hidden && !this.popped; }
    get color() { return MediaFiles.colorOf(this.file); }

    update(file) {
      this.file = file;
      this.startTime = MediaFiles.flightTime(file);
      this.box.style.setProperty('--c', this.color);
      this.showPicture();
      const name = this.find('.mp-name');
      name.textContent = file.filename;
      name.title = `${file.filename}\n${MediaFiles.describe(file)}`;
      const mark = file.offset_s ? Modules.html('media.offset_mark', file) : '';  // e.g. who set it
      this.find('.mp-time').textContent = mark + MediaFiles.offsetText(file.offset_s);
    }
    resized() { this.view360?.resize(); }
    showPicture() { MediaPicture.apply(this.file, this.body); }  // its brightness and contrast

    // ---- Place in the view
    place(count) {  // picture in picture: top right, the second one under it; all within the view
      const {style} = this.box;
      if (this.moved) {
        Object.assign(style, this.moved);
        this.keepInside();
        return;
      }
      const view = $('mapwrap');
      const headHeight = (this.find('.mp-head').offsetHeight || 24) + 4;  // title bar and the border
      const room = (view.clientHeight - GAP * (count + 1)) / count;       // height for each window
      const smallest = Math.min(180, view.clientWidth * .45);
      const largest = Math.min(420, view.clientWidth * .36);
      const width = Math.max(smallest, Math.min(largest, (room - headHeight) * 16 / 9));
      const top = GAP + this.slot * (room + GAP);
      style.cssText = `--c:${this.color};width:${width}px;right:${GAP}px;top:${top}px`;
    }
    placeBySide() { this.box.style.cssText = `--c:${this.color}`; }  // the style sheet places it
    keepInside() {  // a moved or resized window stays within the view (the time slider stays free)
      const {box} = this, view = $('mapwrap');
      if (!this.isVisible || isFixedPlace()) return;
      const maxTop = Math.max(0, view.clientHeight - box.offsetHeight);
      const maxLeft = Math.max(0, view.clientWidth - box.offsetWidth);
      if (box.offsetTop > maxTop) box.style.top = `${maxTop}px`;
      if (box.offsetLeft > maxLeft) {
        box.style.right = 'auto';
        box.style.left = `${maxLeft}px`;
      }
    }

    setUpDragging() {  // by its title; let go outside the view: its own window
      const head = this.find('.mp-head'), {style} = this.box;
      head.onpointerdown = down => {
        if (down.target.closest('button') || isFixedPlace()) return;
        const view = $('mapwrap').getBoundingClientRect(), rect = this.box.getBoundingClientRect();
        const grabX = down.clientX - rect.left, grabY = down.clientY - rect.top;
        const isOutside = event => this.canHaveWindow
          && (event.clientX < view.left - DRAG_OUT_PX || event.clientX > view.right + DRAG_OUT_PX
            || event.clientY < view.top - DRAG_OUT_PX || event.clientY > view.bottom + DRAG_OUT_PX);
        const stop = () => {
          head.onpointermove = head.onpointerup = null;
          this.say('');
        };
        head.setPointerCapture(down.pointerId);
        head.onpointermove = move => {
          style.right = 'auto';
          style.left = `${clamp(move.clientX - view.left - grabX, view.width - rect.width)}px`;
          style.top = `${clamp(move.clientY - view.top - grabY, view.height - rect.height)}px`;
          this.say(isOutside(move) ? 'Let go: opens in its own window' : '');
        };
        head.onpointercancel = stop;
        head.onpointerup = up => {
          stop();
          this.moved = {left: style.left, top: style.top, width: style.width};
          if (isOutside(up)) this.popOut({x: up.screenX - grabX, y: up.screenY - grabY});
        };
      };
    }
    say(text) {  // a line over the picture; '' takes it away
      let line = this.find('.mp-say');
      if (text && !line) {
        line = document.createElement('div');
        line.className = 'mp-say';
        this.box.append(line);
      }
      if (!line) return;
      line.textContent = text;
      line.hidden = !text;
    }

    // ---- Its buttons, and a window of its own
    setUpButtons() {
      const sound = this.find('.mp-sound');
      sound.onclick = () => {
        this.soundOn = !this.soundOn;
        sound.textContent = this.soundOn ? '🔊' : '🔇';
        this.syncNow();
      };
      this.find('.mp-close').onclick = () => {  // unticks it in Video ▾
        MediaSync.choose(MediaFiles.chosenVideos().map(file => file.id).filter(id => id !== this.file.id));
      };
      this.find('.mp-more').onclick = event => {
        event.stopPropagation();
        MediaMenu.openMore(this.file, event.currentTarget);
      };
      const {video} = this, pop = this.find('.mp-pop');
      const canFloat = document.pictureInPictureEnabled && !video.disablePictureInPicture
        && !MediaFiles.is360(this.file);  // a 360° view is a canvas
      pop.hidden = !this.canHaveWindow && !canFloat;
      pop.onclick = () => {
        const opening = this.canHaveWindow ? this.popOut() : video.requestPictureInPicture();
        opening.catch(() => {});
      };
      if (!this.canHaveWindow) {
        video.addEventListener('enterpictureinpicture', () => this.setPopped(true));
        video.addEventListener('leavepictureinpicture', () => this.setPopped(false));
      }
    }
    async popOut(at) {  // the same video or 360° view moves there, so it keeps following the replay
      if (await MediaWindows.show(this, {at, back: () => this.setPopped(false)})) {
        this.setPopped(true);
        return;
      }
      this.say('The browser blocked the window: click ⧉');
      setTimeout(() => this.say(''), 5000);
    }
    setPopped(on) {
      this.popped = on;
      this.box.classList.toggle('popped', on);
      render();
      if (panels.get(this.file.id) === this) this.syncNow();
    }

    // ---- In step with the replay
    setUpPicture() {
      const {video} = this, body = this.find('.mp-body');
      let pressed = null;  // a click on the picture (not a drag, which looks around) plays or pauses the flight
      body.addEventListener('pointerdown', event => {
        pressed = event.button ? null : [event.clientX, event.clientY];
      });
      body.addEventListener('click', event => {
        if (!pressed || event.detail >= 2) return;
        const distance = Math.hypot(event.clientX - pressed[0], event.clientY - pressed[1]);
        if (distance < CLICK_MOVE_PX) Replay.toggle();
      });
      video.addEventListener('loadedmetadata', () => this.syncNow());
      video.addEventListener('seeked', () => { if (!playing) this.syncNow(); });  // land on the paused time
    }
    syncNow() {
      if (MediaSync.time != null) this.sync(MediaSync.time);
    }
    sync(time) {  // to this flight time
      const {video} = this;
      const target = this.startTime == null ? null : time - this.startTime;  // the time in the video
      const length = this.file.duration_s || video.duration || 0;
      const isRunning = target != null && target >= 0 && !(length && target > length);
      if (this.popped) MediaWindows.running(this.file.id, isRunning);
      if (!isRunning || this.box.hidden) {
        this.rest(target);
        return;
      }
      const speed = +$('playSpeed').value;
      if (!playing) this.seekTo(target, PAUSED_TOLERANCE_S);
      else if (speed > MAX_RATE) this.seekTo(target, SEEKING_TOLERANCE_S);
      else this.playAlong(target, speed);
      this.view360?.draw(time);
    }
    rest(target) {  // not running; before its start it is ready at its first frame
      const {video} = this;
      if (!video.paused) video.pause();
      if (target != null && target < 0 && video.currentTime > .05 && !video.seeking) video.currentTime = 0;
    }
    seekTo(target, tolerance) {  // one seek at a time; while paused, 'seeked' then goes on to the latest time
      const {video} = this;
      if (!video.paused) video.pause();
      if (!video.seeking && Math.abs(video.currentTime - target) > tolerance) video.currentTime = target;
    }
    playAlong(target, speed) {
      const {video} = this, behind = target - video.currentTime;
      // Not stricter in slow motion: a video's time is only as exact as its frames
      const allowed = (this.nudge ? NUDGE_STOP_S : NUDGE_START_S) * Math.max(1, speed);
      const canNudge = !video.paused && !video.seeking && speed <= MAX_NUDGE_SPEED;
      this.nudge = canNudge && Math.abs(behind) > allowed ? Math.sign(behind) : 0;
      const rate = speed * (1 + NUDGE_RATE * this.nudge);
      if (video.playbackRate !== rate) {
        try { video.playbackRate = rate; } catch { /* over this browser's limit */ }
      }
      video.muted = !(this.soundOn && speed === 1);
      const maxDrift = Math.max(MAX_DRIFT_S, .15 * speed);
      if (Math.abs(behind) > maxDrift && !video.seeking) video.currentTime = target;
      if (video.paused) video.play().catch(() => {});
    }

    close() {
      this.popped = false;
      MediaWindows.close(this.file.id);
      this.view360?.dispose();
      this.video.pause();
      MediaOffline.clearSource(this.video);
      this.video.load();
      this.box.remove();
    }
  }

  // ---- Which windows there are, and their layout
  // `show`: the chosen videos running now. `keep`: also the ones about to start, made ready and hidden so they play at
  // once, and the ones in a window of their own, which stay there, running or not.
  function windowsAt(time) {
    const popped = MediaFiles.chosenVideos().filter(file => panels.get(file.id)?.popped);
    const running = MediaFiles.runningVideos(time).filter(file => !popped.includes(file));
    const soon = MediaFiles.runningVideos(time, WARM_S)
      .filter(file => !popped.includes(file) && !running.includes(file));
    const show = running.slice(0, MAX_SHOWN);
    const keep = [...popped, ...show, ...soon.slice(0, MAX_SHOWN)];
    const ids = files => files.map(file => file.id);
    return {show, keep, key: `${ids(show).join()}|${ids(keep).sort().join()}`};
  }
  function render(time = MediaSync.time ?? D.path[0]?.time_s) {
    if (!isStarted || time == null) return;
    const {show, keep, key} = windowsAt(time);
    windowsKey = key;
    for (const [id, panel] of panels) {
      const sameKind = panel.file.kind === MediaFiles.find(id)?.kind;  // it may have become a 360° video
      if (sameKind && keep.some(file => file.id === id)) continue;
      panel.close();
      panels.delete(id);
    }
    for (const file of keep) {
      if (!panels.has(file.id)) panels.set(file.id, new VideoPanel(file));
      const panel = panels.get(file.id);
      panel.update(file);
      panel.box.hidden = !panel.popped && !show.includes(file);
    }
    layOut();
    MediaOffline.paint();
  }
  function start() {
    if (isStarted) return;
    isStarted = true;
    render();
  }
  function layOut() {
    const twoScreens = window.TwoScreens?.layout();  // in a row, under the view or on the other screen
    const visible = [...panels.values()].filter(panel => panel.isVisible);
    const bySide = visible.length > 0 && !!(twoScreens || MediaFiles.sideBySide());
    $('mapwrap').classList.toggle('media-side', bySide && (!twoScreens || twoScreens === 'charts'));
    $('mediaPanels').classList.toggle('one', visible.length === 1);
    visible.forEach((panel, slot) => {
      panel.slot = slot;
      if (bySide) panel.placeBySide();
      else panel.place(visible.length);
    });
    const key = `${twoScreens || (bySide ? 'side' : 'pip')} ${visible.length}`;
    if (key === layoutKey) return;
    layoutKey = key;
    map?.invalidateSize();  // the room for the map may have changed
  }

  function sync(time) {
    if (windowsAt(time).key !== windowsKey) render(time);  // a video starts or ends
    for (const panel of panels.values()) panel.sync(time);
  }
  function setLook(look) {
    for (const panel of panels.values()) panel.view360?.setLook(look);
  }
  function showPicture(file) { panels.get(file.id)?.showPicture(); }
  function reloadSource(file) {  // an open window goes over to the kept copy, and on loading back to its time
    const panel = panels.get(file.id);
    if (panel) MediaOffline.setSource(panel.video, file);
  }

  return {start, render, layOut, sync, setLook, showPicture, reloadSource};
})();
