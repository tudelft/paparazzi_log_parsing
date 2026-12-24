// Plays the flight: moves the time slider in real time × the chosen speed; dragging the slider stops it.
// Sets playing (flight-base.js): {t: the flight time, last: performance.now() of the last frame, frame}, null when not.
// From flight-*.js: D, shownAt, shownTime, rel(), show(), showCaptions(), nearestIndex(), fullT(), sliderSpan(),
// isOnSlider(), Instruments, MapMarkers, Overlap, TimeSlider.
// From media-sync.js: MediaSync.
window.Replay = (() => {
  const MAX_FRAME_S = .25;  // no jump after a hidden tab

  function setButton(symbol, label) {
    $('play').textContent = symbol;
    $('play').setAttribute('aria-label', label);
  }

  function start() {
    if (!D?.path?.length) return;
    const isAtEnd = shownAt >= D.path.length - 1;
    const from = D.path[isAtEnd ? 0 : shownAt].time_s;
    playing = {t: isOnSlider(from) ? from : sliderSpan()[0], last: performance.now()};
    setButton('⏸', 'Pause');
    playing.frame = requestAnimationFrame(playFrame);
  }

  function stop() {
    if (!playing) return;
    cancelAnimationFrame(playing.frame);
    playing = null;
    Modules.call('flight.pause');
    MediaSync.at();  // the videos pause where the flight stopped
    setButton('▶', 'Play');
  }

  function toggle() {
    if (playing) stop();
    else start();
  }

  function playFrame(now) {
    if (!playing) return;
    const passed = Math.min((now - playing.last) / 1000, MAX_FRAME_S);
    playing.t += passed * +$('playSpeed').value;
    playing.last = now;
    const end = fullT()[1];
    const t = Math.min(playing.t, end);
    TimeSlider.follow(t);
    moveTo(t);
    Modules.call('flight.play', t);  // for each frame
    MediaSync.at(t);
    if (playing.t >= end) stop();
    else playing.frame = requestAnimationFrame(playFrame);
  }

  // Everything is drawn again only at another path point; in between only what moves smoothly
  function moveTo(t) {
    const i = nearestIndex(t);
    if (i !== shownAt) {
      show(i, t);
      return;
    }
    shownTime = t;
    TimeSlider.draw();
    Overlap.moveMarkers(i, t);
    MapMarkers.place(i, t);
    Instruments.show(i, t);
    showCaptions(t);
  }

  // The play bar for the flight's path
  function setupBar() {
    const hasPath = D.path.length > 0;
    TimeSlider.draw();
    $('playEnd').textContent = hasPath ? '/ ' + rel(fullT()[1]).replace(/\.\d$/, '') : '';
    $('scrub').disabled = $('play').disabled = !hasPath;
    $('scrub').oninput = () => {
      stop();
      const t = +$('scrub').value;
      show(nearestIndex(t), t);
    };
  }

  $('play').onclick = toggle;
  return {setupBar, stop, toggle};
})();
