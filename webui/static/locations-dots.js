// The dots on the map: positions where flights took off or landed, grouped by the server to about 100 m.
// Only unnamed dots (administrators) goes through those outside every named place, to draw and name new places.
// From locations-state.js: LocationsState, $. From locations-map.js: LocationsMap. Leaflet: L.
window.LocationsDots = (() => {
  const state = LocationsState;

  const BLUE = '#1f6feb';
  const RED = '#cf222e';
  const PLAIN_DOT = {radius: 4, weight: 1, color: BLUE, fillOpacity: .6, opacity: 1};
  const PALE_DOT = {radius: 4, color: BLUE, fillOpacity: .25, opacity: .4};
  const SELECTED_DOT = {radius: 7, color: RED, fillOpacity: .85, opacity: 1};
  const REVIEW_ZOOM = 16;

  let unnamed = [];  // the dots outside every named place, most used first
  let selected = 0;  // index in unnamed
  let markers = [];  // of the dots on the map; those of unnamed, in the same order, with Only unnamed dots
  let layer = null;

  const isReviewing = () => state.isAdmin() && $('unnamedOnly').checked;

  // ---- The unnamed dots

  function findUnnamed() {
    const previous = unnamed[selected];
    unnamed = state.data.points.filter(point => point.unnamed_count > 0)
      .sort((a, b) => b.unnamed_count - a.unnamed_count || a.lat - b.lat || a.lon - b.lon);
    const samePlace = previous
      ? unnamed.findIndex(point => point.lat === previous.lat && point.lon === previous.lon)
      : -1;
    selected = samePlace >= 0 ? samePlace : Math.min(selected, Math.max(0, unnamed.length - 1));
  }

  const positionText = ({lat, lon}) => `${lat.toFixed(3)}, ${lon.toFixed(3)}`;

  function optionHtml(point, index) {
    const text = `${index + 1} / ${unnamed.length}: ${positionText(point)} (${point.unnamed_count} takeoffs/landings)`;
    return `<option value="${index}">${text}</option>`;
  }

  function paintSelected() {
    $('pointSelect').value = unnamed.length ? String(selected) : '';
    $('pointPrev').disabled = !unnamed.length || selected === 0;
    $('pointNext').disabled = !unnamed.length || selected === unnamed.length - 1;
  }

  function paintReview() {
    const total = unnamed.reduce((sum, point) => sum + point.unnamed_count, 0);
    const dots = `${unnamed.length} unnamed dot${unnamed.length === 1 ? '' : 's'}`;
    $('pointSummary').textContent = `${dots} (${total} takeoffs/landings)`;
    $('pointReview').hidden = !isReviewing();
    $('pointSelect').innerHTML = unnamed.map(optionHtml).join('') || '<option>No unnamed dots</option>';
    $('pointSelect').disabled = !unnamed.length;
    paintSelected();
  }

  // Selects an unnamed dot and moves the map to it
  function visit(index) {
    selected = Math.max(0, Math.min(index, unnamed.length - 1));
    paintSelected();
    markers.forEach((marker, i) => {
      marker.closeTooltip();
      marker.setStyle(i === selected ? SELECTED_DOT : PALE_DOT);
    });
    const {map} = LocationsMap;
    if (!map || !unnamed.length) return;
    const {lat, lon} = unnamed[selected];
    map.setView([lat, lon], Math.max(map.getZoom(), REVIEW_ZOOM));
    markers[selected].openTooltip();
  }

  // The one before (-1) or after (1)
  const step = by => visit(selected + by);

  // ---- On the map

  function markerOf(point, index) {
    const count = isReviewing() ? point.unnamed_count : point.count;
    const marker = L.circleMarker([point.lat, point.lon], PLAIN_DOT)
      .bindTooltip(`${count} takeoffs/landings at ${positionText(point)}`);
    if (isReviewing()) marker.on('click', () => visit(index));
    return marker;
  }

  function render() {
    findUnnamed();
    paintReview();
    if (!LocationsMap.map) return;
    layer?.remove();
    markers = (isReviewing() ? unnamed : state.data.points).map(markerOf);
    layer = L.layerGroup(markers).addTo(LocationsMap.map);
    if (isReviewing()) visit(selected);
  }

  $('unnamedOnly').onchange = render;

  return {render, step, visit};
})();
