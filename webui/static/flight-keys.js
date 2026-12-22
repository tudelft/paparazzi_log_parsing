// The keys of the player on Path & charts, in this page and in its other windows (two-screens.js, media-windows.js).
// From flight-*.js: D, activeTab, playing, shownAt, show(), nearestIndex(), fullT(), Replay.
// From media-sync.js: MediaSync.
window.PlayerKeys = (() => {
  const HELP = `Space or K: play / pause
← →: 5 s back / on
, . : one point back / on
< > : slower / faster
Home End: start / end of the flight
F: fullscreen
A click on a video also plays / pauses.`;
  const STEP_S = 5;  // of the arrow keys
  const CONTROLS = 'input, select, textarea, [contenteditable], button, a, [role=tablist], .leaflet-container';
  const POPUPS = '.menu-pop, .ext-pop';
  const added = {};  // keys of modules: {key: action}
  let isTabbed = false;  // the focus was moved with Tab, not by a click

  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

  function goTo(time) {
    const t = clamp(time, ...fullT());
    show(nearestIndex(t), t);
    if (playing) playing.t = t;
    else MediaSync.at(t);
  }

  function goBy(seconds, isOnSlider) {
    const sliderTime = +$('scrub').value;
    const shownTime = isOnSlider ? sliderTime : Math.max(sliderTime, fullT()[0]);
    goTo((playing ? playing.t : shownTime) + seconds);
  }

  function stepPoint(by) {
    Replay.stop();
    show(clamp(shownAt + by, 0, D.path.length - 1));
  }

  function changeSpeed(by) {
    const speed = $('playSpeed');
    speed.selectedIndex = clamp(speed.selectedIndex + by, 0, speed.options.length - 1);
  }

  // A field keeps its keys. So does a button reached with Tab; one that was only clicked does not take the space bar.
  function controlKeepsKey(control, key) {
    if (!control || control.id === 'scrub') return false;
    if (control.matches('button, a')) return key === ' ' && isTabbed;
    if (control.matches('[type=checkbox]')) return key === ' ';
    return true;
  }

  // What a key does; undefined for a key that is not the player's
  function actionOf(key, event, isOnSlider) {
    const togglePlay = () => {
      if (!event.repeat) Replay.toggle();
    };
    const actions = {
      ' ': togglePlay,
      k: togglePlay,
      ArrowLeft: () => goBy(-STEP_S, isOnSlider),
      ArrowRight: () => goBy(STEP_S, isOnSlider),
      ',': () => stepPoint(-1),
      '.': () => stepPoint(1),
      '<': () => changeSpeed(-1),
      '>': () => changeSpeed(1),
    };
    // the page scrolls with Home and End, unless it fills the screen
    if (isOnSlider || document.body.classList.contains('fs')) {
      actions.Home = () => goTo(fullT()[0]);
      actions.End = () => goTo(fullT()[1]);
    }
    return actions[key] || added[key];
  }

  // A key of a module (page hook flight.start): `help` is its line in the list of keys
  function add(key, help, action) {
    added[key] = action;
    $('playKeys').title += '\n' + help;
  }

  // Does what the key is for; true when it was used
  function handle(event) {
    if (event.key === 'Tab') isTabbed = true;
    if (activeTab !== 'path' || !D?.path?.length || event.defaultPrevented) return false;
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    const control = event.target.closest?.(CONTROLS);
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (controlKeepsKey(control, key) || control?.closest('[role=tablist]')) return false;
    if (event.shiftKey && !'<>'.includes(key)) return false;
    const action = actionOf(key, event, control?.id === 'scrub');
    if (!action) return false;
    action();
    event.preventDefault();
    return true;
  }

  // The focus follows a click, not Tab
  function onPointerDown() {
    isTabbed = false;
  }

  const isMenuOpen = () => [...document.querySelectorAll(POPUPS)].some(popup => !popup.hidden);

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', event => {
    if (document.querySelector('dialog[open]') || isMenuOpen()) return;
    handle(event);
  });
  $('playKeys').title = HELP;
  return {add, handle, onPointerDown};
})();
