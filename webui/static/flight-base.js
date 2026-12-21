// The flight page's shared state (D: the flight, me: the user) and small texts; loads the user and the Files tab.

const $ = id => document.getElementById(id) || window.TwoScreens?.doc()?.getElementById(id);  // also in the second window
const kv = (k, v) => v == null || v === '' ? '' : `<span class="mute">${k}</span><span>${v}</span>`;
// Touch screens (phones, tablets): gesture hints that do not mention a mouse
const TOUCH = matchMedia('(pointer: coarse)').matches;
if (TOUCH) $('chartHint').textContent = 'Drag sideways on a graph to zoom · tap to pick a time · double-tap for all';
const fmtTime = iso => Times.dateTime(iso, {seconds: true, label: true});
const fmtDur = s => s == null ? '' : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
const fmtDist = m => m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`;
const rel = t => { const d = t - D.takeoff_time_s, a = Math.abs(d); return (d < 0 ? '−' : '+') + Math.floor(a / 60) + ':' + String(Math.floor(a % 60)).padStart(2, '0') + '.' + String(Math.floor(a % 1 * 10)); };
const TYPE = {onboard_sd: 'Onboard SD log', gcs: 'GCS log', px4_ulog: 'PX4 ULog', ardupilot: 'ArduPilot log',
  mavlink_tlog: 'MAVLink tlog', betaflight: 'Betaflight log', indiflight: 'INDIFlight log', blackbox: 'Blackbox log'};
const downloadLabel = window.logLabel;  // theme.js
let me = null, projects = [], people = [];
fetch('/api/me').then(r => r.json()).then(async d => {
  me = d.user;
  $('placeModelBtn').hidden = !(me.is_admin && window.Model3d?.loaded(D?.place_model));  // the 3D view may be first
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
  [projects, people] = await Promise.all([
    fetch('/api/projects').then(r => r.json()),
    fetch('/api/people').then(r => r.json()),
  ]);
  if (!D) return;  // flight-page.js does both once the flight is there
  renderSummary();
  openAskedEdit();
});

let D, map, planLayer, marker, trail, chartGeom, playing = null;
const flightId = +location.pathname.split('/').pop();
// Files tab: list, search, category filter, Upload files and Edit, right here (attachments.js).
AttachmentFiles.manage($('additionalFiles'), 'flight', flightId, {toolbar: $('filesTools'), onload: (d, count, shown) => {
  $('filesCount').textContent = count ? `· ${shown === count ? count : `${shown} of ${count}`}` : '';
  $('tab-files').textContent = count ? `Files (${count})` : 'Files';
}});
