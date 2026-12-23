function visitPoint(index) {
  selectedPoint = Math.max(0, Math.min(index, reviewPoints.length - 1));
  $('pointSelect').value = String(selectedPoint);
  $('pointPrev').disabled = !reviewPoints.length || selectedPoint === 0;
  $('pointNext').disabled = !reviewPoints.length || selectedPoint === reviewPoints.length - 1;
  pointMarkers.forEach((marker, i) => {
    marker.closeTooltip();
    marker.setStyle({
      radius: i === selectedPoint ? 7 : 4,
      color: i === selectedPoint ? '#cf222e' : '#1f6feb',
      fillOpacity: i === selectedPoint ? .85 : .25,
      opacity: i === selectedPoint ? 1 : .4,
    });
  });
  if (map && reviewPoints.length) {
    const p = reviewPoints[selectedPoint];
    map.setView([p.lat, p.lon], Math.max(map.getZoom(), 16));
    pointMarkers[selectedPoint].openTooltip();
  }
}

function renderPoints(focus = false) {
  const previous = reviewPoints[selectedPoint];
  const only = isAdmin() && $('unnamedOnly').checked;
  reviewPoints = placeData.points.filter(p => p.unnamed_count > 0)
    .sort((a, b) => b.unnamed_count - a.unnamed_count || a.lat - b.lat || a.lon - b.lon);
  const preserved = previous ? reviewPoints.findIndex(p => p.lat === previous.lat && p.lon === previous.lon) : -1;
  selectedPoint = preserved >= 0 ? preserved : Math.min(selectedPoint, Math.max(0, reviewPoints.length - 1));
  const total = reviewPoints.reduce((n, p) => n + p.unnamed_count, 0);
  $('pointSummary').textContent = `${reviewPoints.length} unnamed dot${reviewPoints.length === 1 ? '' : 's'} (${total} takeoffs/landings)`;
  $('pointReview').hidden = !only;
  $('pointSelect').innerHTML = reviewPoints.map((p, i) =>
    `<option value="${i}">${i + 1} / ${reviewPoints.length}: ${p.lat.toFixed(3)}, ${p.lon.toFixed(3)} (${p.unnamed_count} takeoffs/landings)</option>`).join('')
    || '<option>No unnamed dots</option>';
  $('pointSelect').disabled = !reviewPoints.length;
  $('pointSelect').value = reviewPoints.length ? String(selectedPoint) : '';
  $('pointPrev').disabled = !reviewPoints.length || selectedPoint === 0;
  $('pointNext').disabled = !reviewPoints.length || selectedPoint === reviewPoints.length - 1;
  if (!map) return;
  if (window.pointLayer) window.pointLayer.remove();
  pointMarkers = (only ? reviewPoints : placeData.points).map((p, i) => {
    const selected = only && i === selectedPoint;
    const marker = L.circleMarker([p.lat, p.lon], {
      radius: selected ? 7 : 4, weight: 1, color: selected ? '#cf222e' : '#1f6feb',
      fillOpacity: only && !selected ? .25 : .6, opacity: only && !selected ? .4 : 1,
    }).bindTooltip(`${only ? p.unnamed_count : p.count} takeoffs/landings at ${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}`);
    if (only) marker.on('click', () => visitPoint(i));
    return marker;
  });
  window.pointLayer = L.layerGroup(pointMarkers).addTo(map);
  if (only && focus) visitPoint(selectedPoint);
}
