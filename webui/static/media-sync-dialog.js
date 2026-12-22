// The Sync… dialog: sets the time of a video or photo by matching a moment in it with the play bar or by typing an
// offset. Not modal, so the play bar can be moved meanwhile; its title bar moves it out of the way. Nothing changes
// until Save.
// Page hooks for modules: media.sync_rows and media.sync_help (HTML in the dialog and its ? window), media.sync_open and
// media.sync_paint (called with the context that open() makes, when a file is opened and at every repaint).
// From flight-*.js: D, shownAt, rel().
window.MediaSyncDialog = (() => {
  const {utcSeconds, utcText} = MediaFiles;

  // What the dialog shows, also the context of the modules' hooks (see open); null: closed
  let current = null;

  const dialogHtml = () => `<dialog class="entry-dialog ms-sync" id="msSync" aria-labelledby="msSyncTitle">
  <div class="ms-head" id="msSyncHead"><h2 id="msSyncTitle" tabindex="-1" autofocus>Sync</h2>
    <span class="mute ms-file" id="msSyncFile"></span>
    <span class="info-tip"><button type="button" aria-label="How syncing works" aria-describedby="msSyncHelp">?</button>
      <span class="tip" id="msSyncHelp" role="tooltip"><span><span id="msSyncHelpVideo">Step the video to a moment you can
      recognise (takeoff, a turn, a flash), move the play bar to the same moment, then <b>These are the same moment</b>.
      </span>Shift it by a number of seconds, later when positive. The time belongs to the file: every flight and log it is linked to uses it. Nothing
      changes until <b>Save</b>.</span>
      <span id="msSyncHelpModules">${Modules.html('media.sync_help')}</span></span></span>
    <button type="button" id="msSyncClose" aria-label="Close" title="Close">✕</button></div>
  ${Modules.html('media.sync_rows')}
  <p class="ms-suggest" id="msSyncSuggest" hidden></p>
  <section class="ms-match" id="msSyncByHand" aria-labelledby="msSyncByHandTitle">
    <h3 id="msSyncByHandTitle">Match a moment by hand</h3>
    <video id="msSyncVideo" muted playsinline preload="auto" controls></video>
    <div class="ms-moments">
      <div><p><b>1. Step the video</b> <span class="mono" id="msSyncVideoAt"></span></p>
        <div class="ms-steps">
          <button type="button" data-step="-1">−1 s</button>
          <button type="button" data-step="-0.0333" aria-label="One frame back">‹ frame</button>
          <button type="button" data-step="0.0333" aria-label="One frame on">frame ›</button>
          <button type="button" data-step="1">+1 s</button></div></div>
      <div><p><b>2. Move the play bar</b> <span class="mono" id="msSyncFlightAt" title="From takeoff"></span></p>
        <button type="button" id="msSyncMatch">These are the same moment</button></div></div></section>
  <section aria-labelledby="msSyncShiftTitle">
    <div class="ms-offset"><h3 id="msSyncShiftTitle">Or shift it</h3>
      <div class="ms-shift">
      <button type="button" data-shift="-3600">−1 h</button><button type="button" data-shift="-1">−1 s</button>
      <label><input type="number" id="msSyncOffset" step="0.01" aria-label="Shift in seconds"> s</label>
      <button type="button" data-shift="1">+1 s</button><button type="button" data-shift="3600">+1 h</button></div></div>
    <div class="ms-offset mute"><span id="msSyncFileTime">The file has no time of its own</span>
      <button type="button" id="msSyncReset"></button></div></section>
  <p class="dialog-error" id="msSyncError" role="alert"></p>
  <div class="ms-foot"><div><b id="msSyncStart"></b><span class="mute" id="msSyncStartNote"></span></div>
    <button type="button" class="sec" id="msSyncCancel">Cancel</button>
    <button type="button" class="primary" id="msSyncSave">Save</button></div></dialog>`;

  function getDialog() {
    if ($('msSync')) return $('msSync');
    document.body.insertAdjacentHTML('beforeend', dialogHtml());
    const dialog = $('msSync'), video = $('msSyncVideo');
    $('msSyncClose').onclick = $('msSyncCancel').onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      if (dialog.open) return;  // opened again before this event came
      video.pause();
      current = null;
    });
    for (const button of dialog.querySelectorAll('[data-step]')) button.onclick = () => {
      video.pause();
      video.currentTime = Math.max(0, video.currentTime + +button.dataset.step);
    };
    for (const button of dialog.querySelectorAll('[data-shift]')) button.onclick = () => {
      setOffset(getOffset() + +button.dataset.shift);
    };
    $('msSyncReset').onclick = () => setOffset(0, {reset: true});
    $('msSyncOffset').oninput = paint;
    video.ontimeupdate = video.onseeked = paint;
    $('msSyncMatch').onclick = () => {
      const start = MediaFiles.toUtc(playBarTime()) - video.currentTime;
      setOffset(start - metadataStart(current.file));
    };
    $('msSyncSave').onclick = save;
    setUpMoving(dialog);
    return dialog;
  }

  // ---- Its place: the top right (style sheet) until moved by the title bar, then there, also on the next flight page
  const PLACE_KEY = 'flight.syncWindowPlace';
  let place = readPlace();  // {left, top} where it was let go; null: never moved
  function readPlace() {
    try {
      const saved = JSON.parse(localStorage.getItem(PLACE_KEY));
      return Number.isFinite(saved?.left) && Number.isFinite(saved?.top) ? saved : null;
    } catch (error) {
      return null;
    }
  }
  function keepPlace() {
    try {
      localStorage.setItem(PLACE_KEY, JSON.stringify(place));
    } catch (error) {}  // no storage: kept until the page is left
  }
  const isFixedPlace = () => innerWidth <= 600;  // a phone: as wide as the screen
  function setUpMoving(dialog) {
    const head = $('msSyncHead');
    head.onpointerdown = down => {
      if (down.button || down.target.closest('button, .tip') || isFixedPlace()) return;
      const box = dialog.getBoundingClientRect();
      const grabX = down.clientX - box.left, grabY = down.clientY - box.top;
      head.setPointerCapture(down.pointerId);
      let isMoved = false;
      head.onpointermove = move => {
        isMoved = true;
        place = {left: move.clientX - grabX, top: move.clientY - grabY};
        showPlace(dialog);
      };
      head.onpointerup = head.onpointercancel = () => {
        head.onpointermove = head.onpointerup = head.onpointercancel = null;
        if (!isMoved) return;
        place = {left: dialog.offsetLeft, top: dialog.offsetTop};
        keepPlace();
      };
    };
    new ResizeObserver(() => showPlace(dialog)).observe(dialog);  // a module's row can make it higher
    addEventListener('resize', () => showPlace(dialog));
  }
  function showPlace(dialog) {  // always whole within the browser window
    if (!dialog.open) return;
    if (!place || isFixedPlace()) {
      dialog.style.inset = '';
      return;
    }
    const inside = (value, room) => Math.max(0, Math.min(value, room));
    const left = inside(place.left, document.documentElement.clientWidth - dialog.offsetWidth);
    const top = inside(place.top, innerHeight - dialog.offsetHeight);
    dialog.style.inset = `${top}px auto auto ${left}px`;
  }

  function open(file) {
    if (!file) return;
    const dialog = getDialog(), hasVideo = MediaFiles.isPlayable(file);
    current = getContext(file);
    $('msSyncTitle').textContent = `Sync ${MediaFiles.isPhoto(file) ? 'photo' : 'video'}`;
    $('msSyncFile').textContent = $('msSyncFile').title = file.filename;
    $('msSyncError').textContent = '';
    $('msSyncOffset').value = file.offset_s || 0;
    for (const id of ['msSyncVideo', 'msSyncByHand', 'msSyncHelpVideo', 'msSyncHelpModules']) $(id).hidden = !hasVideo;
    $('msSyncShiftTitle').textContent = hasVideo ? 'Or shift it' : 'Shift it';
    if (hasVideo) loadVideo(file);
    showSuggestion(file);
    paint();
    Modules.call('media.sync_open', current);
    if (!dialog.open) dialog.show();
    showPlace(dialog);
  }
  function getContext(file) {
    const context = {
      file,
      reset: false,  // back to the metadata
      isOpen: () => current === context,
      getOffset,
      useOffset,
      showError(text) { $('msSyncError').textContent = text; },
    };
    return context;
  }
  function loadVideo(file) {  // at the moment of the play bar
    const video = $('msSyncVideo'), start = MediaFiles.flightTime(file);
    const time = start == null ? 0 : Math.max(0, playBarTime() - start);
    MediaOffline.setSource(video, file);
    video.addEventListener('loadedmetadata', () => {
      video.currentTime = Math.min(time, video.duration || time);
    }, {once: true});
  }
  function showSuggestion(file) {  // whole hours off: a camera that writes local time as UTC
    const offset = file.suggest_offset_s, row = $('msSyncSuggest');
    row.hidden = !offset || !!Modules.first('media.sync_mark', file);
    if (!offset) return;
    const hours = Math.abs(offset) / 3600;
    row.innerHTML = `The file's time is ${hours} h off the flight: the camera may have written local time as UTC.
      <button type="button" id="msSyncShift">Shift ${offset > 0 ? '+' : '−'}${hours} h</button>`;
    $('msSyncShift').onclick = () => setOffset(offset);
  }
  async function save() {
    const offset = getOffset();
    try {
      await MediaSync.putSync(current.file, current.reset && !offset ? {reset: true} : {offset_s: offset});
      $('msSync').close();
      await MediaSync.changed();
    } catch (error) {
      $('msSyncError').textContent = error.message;
    }
  }

  // ---- The offset, and the time it gives
  const metadataStart = file => utcSeconds(file.meta_start_utc) || 0;  // without one the offset is the whole start
  const playBarTime = () => MediaSync.time ?? D.path[shownAt]?.time_s ?? 0;
  const getOffset = () => +$('msSyncOffset').value || 0;
  function setOffset(value, {reset = false} = {}) {
    $('msSyncOffset').value = +value.toFixed(3);
    current.reset = reset;
    paint();
  }
  function useOffset(offset) {  // and show the video at the moment of the play bar
    const {file} = current, video = $('msSyncVideo');
    const time = MediaFiles.toUtc(playBarTime()) - (metadataStart(file) + offset);
    setOffset(offset);
    if (video.hidden) return;
    video.pause();
    video.currentTime = Math.min(Math.max(0, time), video.duration || 0);
  }
  function paint() {
    if (!current) return;
    const {file} = current, metadata = utcSeconds(file.meta_start_utc);
    $('msSyncVideoAt').textContent = `${$('msSyncVideo').currentTime.toFixed(2)} s`;
    $('msSyncFlightAt').textContent = rel(playBarTime());
    $('msSyncFileTime').hidden = metadata != null;
    $('msSyncReset').textContent = `Use the file's time, ${utcText(metadata)}`;
    $('msSyncReset').hidden = metadata == null;
    paintStart(file);
    Modules.call('media.sync_paint', current);
  }
  function paintStart(file) {  // the result, next to Save
    const isPhoto = MediaFiles.isPhoto(file), isChanged = Math.abs(getOffset() - (file.offset_s || 0)) > .001;
    if (utcSeconds(file.meta_start_utc) == null && !getOffset()) {
      $('msSyncStart').textContent = 'No time yet';
      $('msSyncStartNote').textContent = isPhoto ? 'Type it as a shift' : 'Match a moment, or type the start as a shift';
      return;
    }
    const start = metadataStart(file) + getOffset();
    $('msSyncStart').textContent = `${isPhoto ? 'Photo taken' : 'Video starts'} at ${utcText(start)}`;
    $('msSyncStartNote').textContent = takeoffText(MediaFiles.toFlightTime(start))
      + (isChanged ? ' · not saved yet' : '');
  }
  function takeoffText(time) {  // "0:19.3 before takeoff"
    const text = rel(time);
    return `${text.slice(1)} ${text[0] === '−' ? 'before' : 'after'} takeoff`;
  }

  return {open};
})();
