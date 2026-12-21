// The Sync… dialog: sets the time of a video or photo by matching a moment in it with the play bar or by typing an
// offset. Not modal, so the play bar can be moved meanwhile. Nothing changes until Save.
// Page hooks for modules: media.sync_rows and media.sync_help (HTML in the dialog and its Help), media.sync_open and
// media.sync_paint (called with the context that open() makes, when a file is opened and at every repaint).
// From flight-*.js: D, shownAt, rel().
window.MediaSyncDialog = (() => {
  const {utcSeconds, utcText} = MediaFiles;

  // What the dialog shows, also the context of the modules' hooks (see open); null: closed
  let current = null;

  const dialogHtml = () => `<dialog class="entry-dialog ms-sync" id="msSync" aria-labelledby="msSyncTitle">
  <div class="dialog-header"><h2 id="msSyncTitle">Sync</h2><button type="button" id="msSyncClose">Close</button></div>
  <p class="mute ms-file" id="msSyncFile"></p>
  <video id="msSyncVideo" muted playsinline preload="auto" controls></video>
  <div class="ms-steps">
    <button type="button" data-step="-1">−1 s</button><button type="button" data-step="-0.0333">−1 frame</button>
    <button type="button" data-step="0.0333">+1 frame</button><button type="button" data-step="1">+1 s</button>
    <span class="mono" id="msSyncVideoAt"></span></div>
  <div class="ms-match">
    <span>Flight at <b class="mono" id="msSyncFlightAt"></b> <span class="mute">(move the play bar)</span></span>
    <button type="button" id="msSyncMatch"
      title="The moment shown in the video is the moment on the play bar">Match these moments</button></div>
  <p class="ms-suggest" id="msSyncSuggest" hidden></p>
  ${Modules.html('media.sync_rows')}
  <div class="ms-offset">
    <label>Offset <input type="number" id="msSyncOffset" step="0.01" aria-label="Offset in seconds"> s</label>
    <button type="button" data-hours="-1">−1 h</button><button type="button" data-hours="1">+1 h</button>
    <button type="button" id="msSyncReset"
      title="The time from the file">Reset to metadata</button></div>
  <p class="mute" id="msSyncStart"></p>
  <p class="dialog-error" id="msSyncError" role="alert"></p>
  <div class="row"><button type="button" class="primary" id="msSyncSave">Save</button>
    <button type="button" class="sec" id="msSyncCancel">Cancel</button>
    <details class="af-help"><summary class="mute">Help</summary>
      <p>Step the video to a moment you can recognise (takeoff, a turn, a flash), move the play bar to the same moment,
      then <b>Match these moments</b>. Or type the offset. The time belongs to the file: every flight and log it is
      linked to uses it. ${Modules.html('media.sync_help')}
      Nothing changes until <b>Save</b>.</p></details></div></dialog>`;

  function getDialog() {
    if ($('msSync')) return $('msSync');
    document.body.insertAdjacentHTML('beforeend', dialogHtml());
    const dialog = $('msSync'), video = $('msSyncVideo');
    $('msSyncClose').onclick = $('msSyncCancel').onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      video.pause();
      current = null;
    });
    for (const button of dialog.querySelectorAll('[data-step]')) button.onclick = () => {
      video.pause();
      video.currentTime = Math.max(0, video.currentTime + +button.dataset.step);
    };
    for (const button of dialog.querySelectorAll('[data-hours]')) button.onclick = () => {
      setOffset(getOffset() + 3600 * +button.dataset.hours);
    };
    $('msSyncReset').onclick = () => setOffset(0, {reset: true});
    $('msSyncOffset').oninput = paint;
    video.ontimeupdate = video.onseeked = paint;
    $('msSyncMatch').onclick = () => {
      const start = MediaFiles.toUtc(playBarTime()) - video.currentTime;
      setOffset(start - metadataStart(current.file));
    };
    $('msSyncSave').onclick = save;
    return dialog;
  }

  function open(file) {
    if (!file) return;
    const dialog = getDialog(), hasVideo = MediaFiles.isPlayable(file);
    current = getContext(file);
    $('msSyncTitle').textContent = `Sync ${MediaFiles.isPhoto(file) ? 'photo' : 'video'}`;
    $('msSyncFile').textContent = file.filename;
    $('msSyncError').textContent = '';
    $('msSyncOffset').value = file.offset_s || 0;
    $('msSyncVideo').hidden = !hasVideo;
    for (const button of dialog.querySelectorAll('.ms-steps button, #msSyncMatch')) button.disabled = !hasVideo;
    if (hasVideo) loadVideo(file);
    showSuggestion(file);
    paint();
    Modules.call('media.sync_open', current);
    if (!dialog.open) dialog.show();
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
    $('msSyncVideoAt').textContent = `Video at ${$('msSyncVideo').currentTime.toFixed(2)} s`;
    $('msSyncFlightAt').textContent = rel(playBarTime());
    $('msSyncStart').textContent = startText(current.file);
    Modules.call('media.sync_paint', current);
  }
  function startText(file) {
    const metadata = utcSeconds(file.meta_start_utc);
    if (metadata == null && !getOffset()) return 'No time in the file: match a moment or type the start as an offset.';
    const start = metadataStart(file) + getOffset();
    const text = `Starts ${utcText(start)} (${rel(MediaFiles.toFlightTime(start))} from takeoff)`;
    return metadata == null ? text : `${text} · metadata ${utcText(metadata)}`;
  }

  return {open};
})();
