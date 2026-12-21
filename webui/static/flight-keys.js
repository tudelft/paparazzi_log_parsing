// The keys of the player.

// The keys of a player, in this page and in its other windows (two-screens.js, media-windows.js); true when used.
const PLAYER_KEYS = `Space or K: play / pause
← →: 5 s back / on
, . : one point back / on
< > : slower / faster
Home End: start / end of the flight
M: speech sound on / off
F: fullscreen
A click on a video also plays / pauses.`;
let tabbed = false;  // the focus was moved with Tab, not by a click
const notTabbed = () => { tabbed = false; };
function playerKey(e) {
  if (e.key === 'Tab') tabbed = true;
  if (activeTab !== 'path' || !D?.path?.length || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
  const on = e.target.closest?.('input, select, textarea, [contenteditable], button, a, [role=tablist], .leaflet-container');
  const slider = on?.id === 'scrub', key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // A field keeps its keys. So does a button reached with Tab; one that was only clicked does not take the space bar.
  if (on && !slider && !(on.matches('button, a') && (key !== ' ' || !tabbed))
    && !(on.matches('[type=checkbox]') && key !== ' ')) return false;
  if (on?.closest('[role=tablist]') || e.shiftKey && !'<>'.includes(key)) return false;
  const go = t => {
    const [a, b] = fullT(); t = Math.min(Math.max(t, a), b);
    show(nearestIndex(t), t);
    if (playing) playing.t = t; else MediaSync.at(t);
  };
  const now = playing ? playing.t : slider ? +$('scrub').value : Math.max(+$('scrub').value, fullT()[0]);
  const point = by => { stopPlay(); show(Math.min(Math.max(shownAt + by, 0), D.path.length - 1)); };
  const speed = by => { const s = $('playSpeed'); s.selectedIndex = Math.min(Math.max(s.selectedIndex + by, 0), s.options.length - 1); };
  if (key === ' ' || key === 'k') { if (!e.repeat) togglePlay(); }
  else if (key === 'ArrowLeft' || key === 'ArrowRight') go(now + (key === 'ArrowLeft' ? -5 : 5));
  else if (key === ',' || key === '.') point(key === ',' ? -1 : 1);
  else if (key === '<' || key === '>') speed(key === '<' ? -1 : 1);
  else if (key === 'm' && !$('speechAudio').hidden) $('speechAudio').click();
  // the page scrolls with Home and End, unless it fills the screen
  else if ((key === 'Home' || key === 'End') && (slider || document.body.classList.contains('fs'))) go(fullT()[key === 'Home' ? 0 : 1]);
  else return false;
  e.preventDefault();
  return true;
}
document.addEventListener('pointerdown', notTabbed, true);
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]') || [...document.querySelectorAll('.menu-pop, .ext-pop')].some(m => !m.hidden)) return;
  playerKey(e);
});
$('playKeys').title = PLAYER_KEYS;
