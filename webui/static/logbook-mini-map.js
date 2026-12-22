// The map of an open flight: its path, with the first and last position. A click opens Path & charts.
// The library Leaflet (L) is loaded with the first map, so the Logbook does not wait for it.
window.LogbookMiniMap = (() => {
  const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet';
  const GAP_S = 5;  // a longer pause between two positions interrupts the line
  const COLOR = '#1f6feb';

  const paths = new Map();  // flight id -> promise of its segments, until the logbook loads again
  let maps = [];  // those on the page
  let leafletLoad = null;

  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    if (!document.querySelector('link[href$="/leaflet.css"]')) {
      document.head.insertAdjacentHTML('beforeend', `<link rel="stylesheet" href="${LEAFLET}.css">`);
    }
    leafletLoad ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = LEAFLET + '.js';
      script.onload = resolve;
      script.onerror = () => {
        leafletLoad = null;
        script.remove();
        reject(new Error('Could not load the map library.'));
      };
      document.head.appendChild(script);
    });
    return leafletLoad;
  }

  // ---- The path

  function isValid(position) {
    if (!position || !Number.isFinite(position.lat) || !Number.isFinite(position.lon)) return false;
    if (Math.abs(position.lat) > 90 || Math.abs(position.lon) > 180) return false;
    return position.lat !== 0 || position.lon !== 0;
  }

  // Lines of [lat, lon]; field: 'position' (GPS) or 'ins'
  function segmentsOf(points, field) {
    const segments = [];
    let previous = null;
    for (const point of points) {
      const position = point?.[field];
      if (!isValid(position)) {
        previous = null;
        continue;
      }
      if (!previous || point.time_s - previous.time_s > GAP_S) segments.push([]);
      segments[segments.length - 1].push([position.lat, position.lon]);
      previous = point;
    }
    return segments;
  }

  // The INS path when there is one, as on the flight page, else the GPS positions
  async function fetchPath(flightId) {
    const response = await fetch(`/api/flights/${flightId}/path`);
    if (!response.ok) throw new Error(`Could not load path (${response.status}).`);
    const path = await response.json();
    const points = path.points || path;
    if (!Array.isArray(points)) throw new Error('Invalid path response.');
    const ins = segmentsOf(points, 'ins');
    return ins.length ? ins : segmentsOf(points, 'position');
  }

  // ---- The map

  function addEnd(group, position, label) {
    L.circleMarker(position, {radius: 4, color: COLOR, fillOpacity: .9}).bindTooltip(label).addTo(group);
  }

  function drawMap(element, flightId, segments) {
    element.textContent = '';
    const first = segments[0][0];
    const last = segments[segments.length - 1].slice(-1)[0];
    const map = L.map(element, {scrollWheelZoom: false}).setView(first, 15);
    maps.push(map);
    L.tileLayer('/api/world/tile/map/{z}/{x}/{y}', {
      maxZoom: 19,
      attribution: '© OpenStreetMap contributors',
    }).addTo(map);
    const group = L.featureGroup().addTo(map);
    for (const segment of segments) {
      const line = segment.length > 1
        ? L.polyline(segment, {color: COLOR, weight: 3})
        : L.circleMarker(segment[0], {radius: 3, color: COLOR, fillOpacity: 1});
      line.addTo(group);
    }
    addEnd(group, first, 'First recorded position');
    addEnd(group, last, 'Last recorded position');
    map.fitBounds(group.getBounds().pad(0.15), {maxZoom: 19});
    map.on('click', () => { location.href = `/flight/${flightId}#path`; });  // not after dragging the map
  }

  function showNoPath(element, text) {
    element.className = 'minimap no-path mute';
    element.textContent = text;
  }

  function showFailure(element, error) {
    showNoPath(element, error.message + ' ');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Retry path';
    retry.onclick = () => {
      element.className = 'minimap';
      element.textContent = 'Loading path...';
      load(element);
    };
    element.appendChild(retry);
  }

  async function load(element) {
    const flightId = Number(element.dataset.fid);
    if (!paths.has(flightId)) paths.set(flightId, fetchPath(flightId));
    const path = paths.get(flightId);
    try {
      const [segments] = await Promise.all([path, loadLeaflet()]);
      if (!element.isConnected) return;
      if (segments.length) drawMap(element, flightId, segments);
      else showNoPath(element, 'No valid geographic positions in the stored path');
    } catch (error) {
      if (paths.get(flightId) === path) paths.delete(flightId);
      if (element.isConnected) showFailure(element, error);
    }
  }

  // After the rows are drawn again
  function drawAll() {
    maps.forEach(map => map.remove());
    maps = [];
    document.querySelectorAll('.minimap').forEach(load);
  }

  const forgetPaths = () => paths.clear();

  return {drawAll, forgetPaths};
})();
