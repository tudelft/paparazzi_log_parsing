// The map of an opened entry.
const pathCache = new Map(), miniMaps = [];
// Leaflet is loaded the first time a row with a mini-map is expanded, so the logbook does not wait for it.
let leafletLoad = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  if (!document.querySelector('link[href$="/leaflet.css"]'))
    document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">');
  return leafletLoad = leafletLoad || new Promise((ok, fail) => {
    const tag = document.createElement('script');
    tag.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    tag.onload = ok;
    tag.onerror = () => { leafletLoad = null; tag.remove(); fail(new Error('Could not load the map library.')); };
    document.head.appendChild(tag);
  });
}
// A long comment shows its first 2 lines, with Show all / Show less.
function initNotes() {
  for (const note of document.querySelectorAll('.detail-info .note.clamp')) {
    if (note.nextElementSibling?.classList.contains('note-more') || note.scrollHeight <= note.clientHeight + 2) continue;
    const more = document.createElement('button');
    more.type = 'button'; more.className = 'note-more'; more.textContent = 'Show all ▾';
    more.onclick = () => { const open = note.classList.toggle('clamp'); more.textContent = open ? 'Show all ▾' : 'Show less ▴'; };
    note.after(more);
  }
}
function initMiniMaps() {
  initNotes();
  miniMaps.splice(0).forEach(m => m.remove());
  document.querySelectorAll('.minimap').forEach(loadMiniMap);
}
function loadMiniMap(el) {
  const id = +el.dataset.fid;
  if (!pathCache.has(id)) pathCache.set(id, fetch(`/api/flights/${id}/path`).then(async r => {
    if (!r.ok) throw new Error(`Could not load path (${r.status}).`);
    const p = await r.json();
    const points = p.points || p;
    if (!Array.isArray(points)) throw new Error('Invalid path response.');
    // GPS positions; without any, the INS estimate (OptiTrack, or a local track placed at its track origin)
    const segmentsOf = key => {
      const segments = [];
      let segment = null, previous = null;
      for (const point of points) {
        const position = point?.[key];
        if (!position || !Number.isFinite(position.lat) || !Number.isFinite(position.lon)
            || Math.abs(position.lat) > 90 || Math.abs(position.lon) > 180
            || (position.lat === 0 && position.lon === 0)) {
          segment = null;
          previous = null;
          continue;
        }
        if (!segment || point.time_s - previous.time_s > 5) {
          segment = [];
          segments.push(segment);
        }
        segment.push([position.lat, position.lon]);
        previous = point;
      }
      return segments;
    };
    const ins = segmentsOf('ins');  // the INS path when there is one, as on the flight page
    return ins.length ? ins : segmentsOf('position');
  }));
  const pending = pathCache.get(id);
  Promise.all([pending, loadLeaflet()]).then(([segments]) => {
    if (!el.isConnected) return;
    if (!segments.length) { el.textContent = 'No valid geographic positions in the stored path'; el.className = 'minimap no-path mute'; return; }
    el.textContent = '';
    const first = segments[0][0], last = segments[segments.length - 1].slice(-1)[0];
    const m = L.map(el, {scrollWheelZoom: false}).setView(first, 15);
    miniMaps.push(m);
    L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {maxZoom: 19, attribution: '© OpenStreetMap contributors'}).addTo(m);
    const group = L.featureGroup().addTo(m);
    for (const segment of segments) {
      if (segment.length > 1) L.polyline(segment, {color: '#1f6feb', weight: 3}).addTo(group);
      else L.circleMarker(segment[0], {radius: 3, color: '#1f6feb', fillOpacity: 1}).addTo(group);
    }
    L.circleMarker(first, {radius: 4, color: '#1f6feb', fillOpacity: .9})
      .bindTooltip('First recorded position').addTo(group);
    L.circleMarker(last, {radius: 4, color: '#1f6feb', fillOpacity: .9})
      .bindTooltip('Last recorded position').addTo(group);
    m.fitBounds(group.getBounds().pad(0.15), {maxZoom: 19});
    m.on('click', () => { location.href = `/flight/${id}#path`; });  // a click (not a drag) opens Path & charts
  }).catch(error => {
    if (pathCache.get(id) === pending) pathCache.delete(id);
    if (!el.isConnected) return;
    el.className = 'minimap no-path mute';
    el.textContent = error.message + ' ';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Retry path';
    retry.onclick = () => {
      el.className = 'minimap';
      el.textContent = 'Loading path...';
      loadMiniMap(el);
    };
    el.appendChild(retry);
  });
}
