// The transcript on Path & charts: as subtitles, as ticks above the time slider and on the time axis of the charts, and
// its audio along while the flight plays at 1×. Started by flight-transcript.js once there are lines.
// From flight-*.js: D, map, playing, shownAt, rel(), sliderAt(), show(), nearestIndex(), drawChart(), showCaptions(),
// ShowMenu, Transcript.
window.Speech = (() => {
  const SUBTITLE_MIN_S = 3;  // a subtitle shows at least this long
  const SUBTITLE_EXTRA_S = 1.5;  // and until this long after the line ends
  const TICK_MARGIN_S = 1;  // lines this long before and after the path get a tick
  const MAX_DRIFT_S = .5;  // the audio is moved when it is further off
  const player = $('transcriptPlayer');

  function setup() {
    $('subtitlesBox').hidden = $('speechMarksBox').hidden = false;
    ShowMenu.update();
    $('speechAudio').hidden = !Transcript.hasAudio();
    setSound(true);
    drawTicks();
    $('speechTicks').onclick = event => {
      const tick = event.target.closest('button');
      if (!tick) return;
      const t = Transcript.lines()[+tick.dataset.i].time_s;
      show(nearestIndex(t), t);
      if (playing) playing.t = t;
    };
    $('speechMarks').onchange = () => drawChart(shownAt);
    $('speechAudio').onclick = () => setSound(!isSoundOn());
    if (!map) return;
    showCaptions(D.path[shownAt]?.time_s);
    drawChart(shownAt);
  }

  // ---- Ticks and subtitles

  function tickHtml(line, i) {
    const speaker = line.speaker ? line.speaker + ': ' : '';
    return `<button type="button" data-i="${i}" tabindex="-1"
      style="left:${sliderAt(line.time_s).toFixed(2)}%;--h:${Transcript.hueOf(line.speaker)}"
      title="${esc(rel(line.time_s))} ${esc(speaker)}${esc(line.text)}"></button>`;
  }

  function drawTicks() {
    const first = D.path[0]?.time_s - TICK_MARGIN_S;
    const last = D.path.at(-1)?.time_s + TICK_MARGIN_S;
    const isOnSlider = line => line.time_s >= first && line.time_s <= last;
    $('speechTicks').innerHTML = Transcript.lines()
      .map((line, i) => isOnSlider(line) ? tickHtml(line, i) : '')
      .join('');
  }

  // The last line that started by time t and still shows
  function lineAt(t) {
    const endOf = line => Math.max(line.end_s + SUBTITLE_EXTRA_S, line.time_s + SUBTITLE_MIN_S);
    return Transcript.lines().findLast(line => line.time_s <= t && t <= endOf(line));
  }

  // Shows what is said at time t as a subtitle
  function showAt(t) {
    const line = $('subtitles').checked && t != null ? lineAt(t) : null;
    $('subtitle').hidden = !line;
    if (!line) return;
    const speaker = `<b style="--h:${Transcript.hueOf(line.speaker)}">${esc(line.speaker)}:</b> `;
    $('subtitle').innerHTML = (line.speaker ? speaker : '') + esc(line.text);
  }

  // The lines to mark in the charts
  const chartLines = () => $('speechMarks').checked ? Transcript.lines() : [];

  // ---- Audio

  const canPlay = () => Transcript.hasAudio() && !$('speechAudio').hidden;
  const isSoundOn = () => $('speechAudio').getAttribute('aria-pressed') === 'true';

  // The button next to the speed: 🔊/🔇, as on the videos
  function setSound(on) {
    const button = $('speechAudio');
    button.setAttribute('aria-pressed', String(on));
    button.innerHTML = `${on ? '🔊' : '🔇'} <span class="btn-text">Speech</span>`;
    button.title = `${on ? 'Mute' : 'Play'} the recorded speech `
      + '(plays at 1× only; the microphone chosen in the Transcript tab)';
    if (!on) player.pause();
  }

  function pause() {
    if (canPlay()) player.pause();
  }

  // While playing: the audio at the flight's time t, only at 1× and inside the recording
  function sync(t) {
    if (!canPlay()) return;
    const audioTime = Transcript.audioTimeAt(t);
    const isRecorded = audioTime >= 0 && (!player.duration || audioTime < player.duration);
    if (!isSoundOn() || +$('playSpeed').value !== 1 || !isRecorded) {
      if (!player.paused) player.pause();
      return;
    }
    if (Math.abs(player.currentTime - audioTime) > MAX_DRIFT_S) player.currentTime = audioTime;
    if (player.paused) player.play().catch(() => {});
  }

  return {chartLines, pause, setup, showAt, sync};
})();
