// The Sync… dialog: sets the time of a video or photo by matching a moment in it with the play bar, by typing an
// offset, or from the motor sound (GET/POST /api/attachments/<id>/motor-sound). Not modal, so the play bar can be moved
// meanwhile. Nothing changes until Save.
// From flight.html: D, shownAt, rel().
window.MediaSyncDialog = (() => {
  const {utcSeconds, utcText} = MediaFiles;
  const POLL_MS = 2000;     // while the server compares the motor sound
  const SAME_TIME_S = .01;

  // What the dialog shows: {file, reset (back to the metadata), asked (for the motor sound)}; null: closed
  let current = null;

  const HTML = `<dialog class="entry-dialog ms-sync" id="msSync" aria-labelledby="msSyncTitle">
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
  <p class="ms-suggest ms-sound-row" id="msSyncSound" aria-live="polite" hidden>
    <span></span> <button type="button"></button></p>
  <div class="ms-offset">
    <label>Offset <input type="number" id="msSyncOffset" step="0.01" aria-label="Offset in seconds"> s</label>
    <button type="button" data-hours="-1">−1 h</button><button type="button" data-hours="1">+1 h</button>
    <button type="button" id="msSyncReset"
      title="The time from the file; the motor sound then only suggests a time">Reset to metadata</button></div>
  <p class="mute" id="msSyncStart"></p>
  <p class="dialog-error" id="msSyncError" role="alert"></p>
  <div class="row"><button type="button" class="primary" id="msSyncSave">Save</button>
    <button type="button" class="sec" id="msSyncCancel">Cancel</button>
    <details class="af-help"><summary class="mute">Help</summary>
      <p>Step the video to a moment you can recognise (takeoff, a turn, a flash), move the play bar to the same moment,
      then <b>Match these moments</b>. Or type the offset. The time belongs to the file: every flight and log it is
      linked to uses it. <b>Motor sound</b>: where the pitch or loudness of the motors fits the log; for a video from
      the ground the time the sound needs to get there is taken off. When it is uncertain, use it and check a
      recognisable moment by eye. A clear match by pitch sets the time by itself and follows the log; a time you set, or
      <b>Reset to metadata</b>, stays. Nothing changes until <b>Save</b>.</p></details></div></dialog>`;

  function getDialog() {
    if ($('msSync')) return $('msSync');
    document.body.insertAdjacentHTML('beforeend', HTML);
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
    current = {file, reset: false, asked: false};
    $('msSyncTitle').textContent = `Sync ${MediaFiles.isPhoto(file) ? 'photo' : 'video'}`;
    $('msSyncFile').textContent = file.filename;
    $('msSyncError').textContent = '';
    $('msSyncOffset').value = file.offset_s || 0;
    $('msSyncVideo').hidden = !hasVideo;
    for (const button of dialog.querySelectorAll('.ms-steps button, #msSyncMatch')) button.disabled = !hasVideo;
    if (hasVideo) loadVideo(file);
    showSuggestion(file);
    paint();
    if (file.motor_sound?.busy) requestSound('GET');
    if (!dialog.open) dialog.show();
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
    row.hidden = !offset || !!file.motor_sound?.mark;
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
  function paint() {
    if (!current) return;
    $('msSyncVideoAt').textContent = `Video at ${$('msSyncVideo').currentTime.toFixed(2)} s`;
    $('msSyncFlightAt').textContent = rel(playBarTime());
    $('msSyncStart').textContent = startText(current.file);
    paintSound();
  }
  function startText(file) {
    const metadata = utcSeconds(file.meta_start_utc);
    if (metadata == null && !getOffset()) return 'No time in the file: match a moment or type the start as an offset.';
    const start = metadataStart(file) + getOffset();
    const text = `Starts ${utcText(start)} (${rel(MediaFiles.toFlightTime(start))} from takeoff)`;
    return metadata == null ? text : `${text} · metadata ${utcText(metadata)}`;
  }

  // ---- The motor sound: what it says about the time of a video
  const NO_SOUND = {  // why it says nothing
    'no-audio': () => 'this video has no sound',
    'nothing-fits': () => 'nothing in the log fits it',
    'no-motor': file => MediaFiles.isOnboard(file) ? 'the log has no motor data' : 'the log has no motor speed',
    'no-time': () => 'set a time first; a video from the ground is compared near its own time',
    unreadable: () => 'the video could not be read',
    error: () => 'comparing it failed',
  };
  const TRY_HELP = 'Compares the sound of this video with the log now; this can take a minute';

  const soundStart = file => metadataStart(file) + file.motor_sound.offset_s;  // UTC
  // From the time this offset gives to the one that fits; null: there is no time yet
  function soundShift(file, offset) {
    return file.meta_start_utc || offset ? file.motor_sound.offset_s - (offset || 0) : null;
  }
  const errorText = file => ` (± ${Math.max(.1, file.motor_sound.error_s).toFixed(1)} s)`;
  function shiftText(seconds, digits = 1) {  // "1.3 s later", "4:06.2 earlier"
    const size = +Math.abs(seconds).toFixed(digits);
    const tenths = (size % 1).toFixed(1).slice(1);
    const text = size < 60 ? `${size.toFixed(digits)} s` : MediaFiles.lengthText(Math.floor(size)) + tenths;
    return `${text} ${seconds > 0 ? 'later' : 'earlier'}`;
  }
  function soundPlaceText(file, offset) {  // "1.3 s later", or "a start at 14:01:05.3"
    const shift = soundShift(file, offset);
    return shift == null ? `a start at ${utcText(soundStart(file))}` : shiftText(shift);
  }
  const soundFitText = (file, offset = file.offset_s) =>
    `Motor sound fits ${soundPlaceText(file, offset)}${errorText(file)}`;

  // The row is always there for a video of which the sound can be compared, or with the reason why not.
  function paintSound() {
    const {file} = current, row = $('msSyncSound');
    row.hidden = !file.motor_sound;
    if (row.hidden) return;
    const {text, button, isImportant} = soundRow(file);
    const span = row.querySelector('span'), action = row.querySelector('button');
    if (span.textContent !== `♪ ${text}`) span.textContent = `♪ ${text}`;  // not read out again at every repaint
    action.hidden = !button;
    if (button) Object.assign(action, {textContent: button.text, title: button.help, onclick: button.action});
    row.classList.toggle('ms-quiet', !isImportant);
  }
  function soundRow(file) {  // {text, button: {text, help, action}, isImportant}
    const {state, reason, busy} = file.motor_sound;
    const tryButton = text => ({text, help: TRY_HELP, action: () => requestSound('POST')});
    if (state === 'waiting') {
      if (busy) return {text: 'Comparing the motor sound…'};
      if (current.asked) return {text: 'Not compared: a file could not be reached.', button: tryButton('Try again')};
      return {text: 'Motor sound not compared yet.', button: tryButton('Try motor sound')};
    }
    if (state === 'none') {
      const why = (NO_SOUND[reason] || NO_SOUND.error)(file);
      return {text: `Motor sound: ${why}.`, button: reason === 'error' ? tryButton('Try again') : null};
    }
    return soundMatchRow(file);
  }
  function soundMatchRow(file) {  // state 'match', or an uncertain one
    const isClear = file.motor_sound.state === 'match';
    const shift = soundShift(file, getOffset());
    const isInStep = shift != null && Math.abs(shift) <= file.motor_sound.near_s;
    const isSame = isInStep && Math.abs(shift) < SAME_TIME_S;
    const help = 'Sets the offset and shows the video at the play bar\'s moment'
      + `${isClear ? '' : ': check it by eye'}; nothing changes until Save`;
    return {
      text: soundMatchText(file, {isClear, isInStep, isSame, shift}),
      button: isSame ? null : {text: 'Use this', help, action: () => applySound(file)},
      isImportant: isClear && !isInStep,
    };
  }
  function soundMatchText(file, {isClear, isInStep, isSame, shift}) {
    if (file.by_sound && isSame && isClear) return `Synced by the motor sound${errorText(file)}.`;
    if (isInStep) {
      const by = isSame ? '' : `: ${shiftText(shift, 2)}`;
      return `${isClear ? 'In step with' : 'Uncertain, but in step with'} the motor sound${by}${errorText(file)}.`;
    }
    if (isClear) return `${soundFitText(file, getOffset())}.`;
    return `Uncertain: motor sound may fit ${soundPlaceText(file, getOffset())}.`;
  }
  function applySound(file) {
    const video = $('msSyncVideo');
    const time = MediaFiles.toUtc(playBarTime()) - soundStart(file);
    setOffset(file.motor_sound.offset_s);
    if (video.hidden) return;
    video.pause();
    video.currentTime = Math.min(Math.max(0, time), video.duration || 0);
  }

  async function requestSound(method) {  // POST asks for it; GET looks how it is, repeated while the dialog is open
    const request = current, {file} = request, before = file.motor_sound;
    const isStillOpen = () => current === request;
    request.asked = true;
    $('msSyncError').textContent = '';
    if (method === 'POST') {
      file.motor_sound = {state: 'waiting', busy: true};
      paintSound();
    }
    try {
      const response = await fetch(`/api/attachments/${file.id}/motor-sound`, {method});
      const answer = await response.json();
      if (!response.ok) throw new Error(answer.error || 'Comparing the motor sound failed.');
      file.motor_sound = answer.motor_sound;
    } catch (error) {
      file.motor_sound = method === 'POST' ? before : {state: 'waiting', busy: false};
      if (!isStillOpen()) return;
      $('msSyncError').textContent = error.message;
      paintSound();
      return;
    }
    if (!isStillOpen()) return;
    paintSound();
    if (!file.motor_sound?.busy) {
      MediaMenu.render();
      return;
    }
    setTimeout(() => { if (isStillOpen()) requestSound('GET'); }, POLL_MS);
  }

  return {open, soundFitText};
})();
