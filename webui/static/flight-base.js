// The flight page's shared state, its address and small texts, as plain names: most flight-*.js files, some media-*.js
// files and modules use them. Also loads the user and the Files tab. The first flight-*.js script.
// From flight-*.js: EditFlight, Overview (once the flight is there). From other files: Times, AttachmentFiles, Model3d,
// TwoScreens.

// The parts of modules, first: the other scripts look for tabs, options and buttons while they load
Modules.fillSlots();

// ---- State

const flightId = +location.pathname.split('/').pop();
let D;  // the flight, as /api/flights/<id>/detail gives it (flight-page.js); undefined until then
let me = null;  // the user, as /api/me gives it
let projects = [];
let people = [];
let map;  // the Leaflet map, and on it the marker of the aircraft (flight-map.js)
let marker;
let view3d = null;  // the 3D view, null while the map is shown (flight-3d-scene.js)
let playing = null;  // the replay while it runs (flight-replay.js)

// The element, also when it is in the second window
const $ = id => document.getElementById(id) || window.TwoScreens?.doc()?.getElementById(id);

// ---- The address keeps the view: ?view=map, ?ghost=1, ...

const getParam = name => new URLSearchParams(location.search).get(name);

// Without a value (null or an empty text) the parameter is removed
function setParam(name, value) {
  const url = new URL(location.href);
  if (value == null || value === '') url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  history.replaceState(history.state, '', url);
}

// ---- Texts

const LOG_TYPE_NAMES = {
  onboard_sd: 'Onboard SD log',
  gcs: 'GCS log',
  px4_ulog: 'PX4 ULog',
  ardupilot: 'ArduPilot log',
  mavlink_tlog: 'MAVLink tlog',
  betaflight: 'Betaflight log',
  indiflight: 'INDIFlight log',
  blackbox: 'Blackbox log',
};
const twoDigits = number => String(number).padStart(2, '0');

// A row of a .kv list; nothing without a value
const kv = (label, html) => html == null || html === '' ? ''
  : `<span class="mute">${label}</span><span>${html}</span>`;

const fmtTime = iso => Times.dateTime(iso, {seconds: true, label: true});

function fmtDur(seconds) {
  if (seconds == null) return '';
  return `${Math.floor(seconds / 60)}m ${twoDigits(Math.round(seconds % 60))}s`;
}

function fmtDist(metres) {
  if (metres == null) return '';
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(metres >= 10000 ? 1 : 2)} km`;
}

// A log time (seconds) from the takeoff: +1:05.3
function rel(time) {
  const fromTakeoff = time - D.takeoff_time_s;
  const seconds = Math.abs(fromTakeoff);
  const sign = fromTakeoff < 0 ? '−' : '+';
  return `${sign}${Math.floor(seconds / 60)}:${twoDigits(Math.floor(seconds % 60))}.${Math.floor(seconds % 1 * 10)}`;
}

// ---- Touch screens (phones, tablets): gesture hints that do not mention a mouse

const IS_TOUCH = matchMedia('(pointer: coarse)').matches;

// A chart, the map and the 3D view zoom with this key and the wheel; the wheel alone scrolls the page
// (flight-wheel-zoom.js for the last two). Pinching on a touchpad gives the browser Ctrl + wheel as well.
const ZOOM_KEY = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';
const isZoomWheel = event => event.ctrlKey || event.metaKey;
$('chartHint').textContent = IS_TOUCH
  ? 'Drag sideways on a graph to zoom · tap to pick a time · double-tap for all'
  : `Drag or ${ZOOM_KEY} + scroll on a graph to zoom, on its numbers to zoom vertically`;

// ---- The user

async function loadUser() {
  const response = await fetch('/api/me');
  me = (await response.json()).user;
  $('placeModelBtn').hidden = !(me.is_admin && window.Model3d?.loaded(D?.place_model));  // the 3D view may be first
  $('who').textContent = me.display_name + (me.is_admin ? ' (admin)' : '');
  [projects, people] = await Promise.all(['/api/projects', '/api/people'].map(async url => (await fetch(url)).json()));
  if (!D) return;  // flight-page.js does both once the flight is there
  Overview.render();
  EditFlight.openAsked();
}
loadUser();

// ---- Files tab: list, search, category filter, Upload files and Edit (attachments.js)

function showFileCount(files, count, shownCount) {
  const shownText = shownCount === count ? count : `${shownCount} of ${count}`;
  $('filesCount').textContent = count ? `· ${shownText}` : '';
  $('tab-files').textContent = count ? `Files (${count})` : 'Files';
}
AttachmentFiles.manage($('additionalFiles'), 'flight', flightId, {toolbar: $('filesTools'), onload: showFileCount});
