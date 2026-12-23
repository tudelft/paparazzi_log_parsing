const $ = id => document.getElementById(id);
const realFetch = window.fetch;
window.fetch = async (...args) => {
  const r = await realFetch(...args);
  if (r.status === 401) location.href = '/login';
  return r;
};

async function send(method, url, body) {
  const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  $('err').textContent = r.ok ? '' : ((await r.json()).error || 'failed');
  if (r.ok) loadPlaces();
}

let map, layers, placeData = {places: [], points: [], admin: false}, fitted = false;
let placesGeneration = 0, filtersPending = false;
let reviewPoints = [], pointMarkers = [], selectedPoint = 0;
let namedMarkers, visibleBoundaries;
let selectedPlace = null;  // the location just added: its boundary and name stay shown on the map
const layerById = new Map();
// No Edit mode (UI rule): administrators get Add location, Manage ▾ and the Edit button of a row (edit-dialogs.js:
// Edit location with ⋯ for the boundary and Delete). A row, a boundary or a marker opens the location page.
const isAdmin = () => !!placeData.admin;
let adding = null;  // the drawer while a new location is being drawn
const showAll = () => !!adding;  // all boundaries while drawing one
const fmtHours = s => {
  const t = Math.max(0, Math.round(s || 0));
  return `${Math.floor(t / 3600)}h ${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}m`;
};
