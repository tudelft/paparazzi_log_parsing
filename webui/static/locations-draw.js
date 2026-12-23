function shapeOf(layer) {
  if (layer instanceof L.Circle) { const c = layer.getLatLng(); return {type: 'circle', center: [c.lat, c.lng], radius_m: layer.getRadius()}; }
  const ring = layer.getLatLngs()[0];
  return {type: 'polygon', points: ring.map(p => [p.lat, p.lng])};
}
function layerOf(sh) {
  return sh.type === 'circle' ? L.circle(sh.center, {radius: sh.radius_m}) : L.polygon(sh.points);
}
function boundaryBounds(layer) {
  return layer instanceof L.Circle ? layer.getLatLng().toBounds(2 * layer.getRadius()) : layer.getBounds();
}

let pendingLayer = null;
const editPlace = id => EditDialogs.open('location', id, {saved: loadPlaces, deleted: loadPlaces});
// a row's ⋯: Edit boundary… and the rare actions of Edit location's ⋯ (a second click closes it)
const moreOfPlace = (id, button) => EditDialogs.more('location', id, button, {saved: loadPlaces, deleted: loadPlaces});
// Add location: draw one shape on the map (the bar on the map picks its kind), then name it (New location, the same
// dialog as Edit location).
function startAdd() {
  if (!map || !isAdmin()) return;
  stopAdd();
  const type = $('drawType').value;
  const Draw = {polygon: L.Draw.Polygon, rectangle: L.Draw.Rectangle, circle: L.Draw.Circle}[type];
  adding = new Draw(map, type === 'polygon' ? {allowIntersection: false} : {});
  adding.enable();
  $('drawBar').hidden = false;
  renderNamedPlaces();
  $('map').scrollIntoView({behavior: 'smooth', block: 'nearest'});
}
function stopAdd() {
  if (!adding) return;
  const drawer = adding;
  adding = null;
  drawer.disable();
  $('drawBar').hidden = true;
  renderNamedPlaces();
}
$('drawType').onchange = () => { if (adding) startAdd(); };
